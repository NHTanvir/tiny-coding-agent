import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { unifiedDiff } from "../src/diff.ts";
import { approve, contain, Outside } from "../src/guard.ts";
import { streamAnthropic } from "../src/providers/anthropic.ts";
import { streamOpenAI } from "../src/providers/openai.ts";
import { Session, UndoStore } from "../src/session.ts";
import { runTool } from "../src/tools.ts";

const sse = (events: unknown[]): typeof fetch =>
  (async () =>
    new Response(`${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`, {
      status: 200,
    })) as typeof fetch;
const ws = (): { root: string; out: string; state: string } => {
  const base = mkdtempSync(join(tmpdir(), "tca-"));
  const root = join(base, "ws");
  mkdirSync(root);
  writeFileSync(join(base, "outside.txt"), "secret");
  return { root, out: join(base, "outside.txt"), state: join(base, "state") };
};
const ctx = (w: ReturnType<typeof ws>, allow: ("edit" | "run")[] = []) => ({
  root: w.root,
  policy: { allow: new Set(allow), yolo: false, runAllowlist: ["git status"] },
  undo: new UndoStore(new Session("t", w.state)),
  cap: 100,
  emit: () => undefined,
});

describe("guard", () => {
  it("rejects paths outside the workspace, including through a symlink", () => {
    const w = ws();
    symlinkSync(w.out, join(w.root, "link.txt"));
    expect(() => contain(w.root, "../outside.txt")).toThrow(Outside);
    expect(() => contain(w.root, "link.txt")).toThrow(Outside);
    expect(contain(w.root, "new/dir/file.txt")).toContain("ws");
  });
  it("commands need approval unless allowlisted", async () => {
    const p = { allow: new Set<"edit" | "run">(), yolo: false, runAllowlist: ["git status"] };
    expect(await approve(p, "run", "x", undefined, "rm -rf x")).toBe(false);
    expect(await approve(p, "run", "x", undefined, "git status -s")).toBe(true);
  });
});

describe("tools", () => {
  it("edit_file needs exactly one match, a denied edit leaves the file alone, and undo restores it", async () => {
    const w = ws();
    writeFileSync(join(w.root, "a.txt"), "one two one");
    const c = ctx(w);
    expect(
      await runTool({ id: "1", name: "edit_file", arguments: { path: "a.txt", old: "one", new: "1" } }, c),
    ).toContain("matches 2 times");
    expect(
      await runTool({ id: "1", name: "edit_file", arguments: { path: "a.txt", old: "two", new: "2" } }, c),
    ).toContain("not approved");
    expect(readFileSync(join(w.root, "a.txt"), "utf8")).toBe("one two one");
    const ok = ctx(w, ["edit"]);
    expect(
      await runTool({ id: "1", name: "edit_file", arguments: { path: "a.txt", old: "two", new: "2" } }, ok),
    ).toContain("edited");
    expect(readFileSync(join(w.root, "a.txt"), "utf8")).toBe("one 2 one");
    expect(ok.undo.undo()).toContain("restored");
    expect(readFileSync(join(w.root, "a.txt"), "utf8")).toBe("one two one");
  });
  it("caps long tool output head and tail", async () => {
    const w = ws();
    writeFileSync(join(w.root, "big.txt"), "x".repeat(1000));
    const out = await runTool({ id: "1", name: "read_file", arguments: { path: "big.txt" } }, ctx(w));
    expect(out).toContain("characters omitted");
    expect(out.length).toBeLessThan(250);
  });
  it("makes a unified diff", () => {
    expect(unifiedDiff("a\nb\nc", "a\nB\nc", "f.txt")).toContain("-b\n+B");
  });
});

describe("providers", () => {
  const profile = { api: "openai" as const, baseUrl: "http://x/v1", model: "m" };
  it("assembles OpenAI tool calls across chunks", async () => {
    const f = sse([
      { choices: [{ delta: { content: "hi " } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: "c1", function: { name: "read_file", arguments: '{"pa' } }],
            },
          },
        ],
      },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a"}' } }] } }] },
    ]);
    const r = await streamOpenAI(profile, "", [], [], { fetchImpl: f });
    expect(r.text).toBe("hi ");
    expect(r.toolCalls).toEqual([{ id: "c1", name: "read_file", arguments: { path: "a" } }]);
  });
  it("parses Anthropic tool_use blocks", async () => {
    const f = sse([
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t", name: "run" } },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"command":"ls"}' },
      },
    ]);
    const r = await streamAnthropic({ api: "anthropic", model: "m" }, "k", [], [], { fetchImpl: f });
    expect(r.toolCalls[0]).toEqual({ id: "t", name: "run", arguments: { command: "ls" } });
  });
});
