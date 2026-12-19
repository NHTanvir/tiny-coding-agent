import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { capOutput } from "./context.ts";
import { unifiedDiff } from "./diff.ts";
import { approve, contain, type Policy } from "./guard.ts";
import type { UndoStore } from "./session.ts";
import type { ToolCall, ToolDef } from "./types.ts";

const SKIP = new Set([".git", "node_modules", ".venv", "__pycache__", "dist", ".next", "target"]);

export const DEFS: ToolDef[] = [
  {
    name: "read_file",
    description: "Read a text file. Optional start and limit are line numbers (1-based) and a line count.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, start: { type: "integer" }, limit: { type: "integer" } },
      required: ["path"],
    },
  },
  {
    name: "list_files",
    description: "List files under a folder (default: the project root), up to 3 levels deep.",
    parameters: { type: "object", properties: { path: { type: "string" } } },
  },
  {
    name: "search",
    description: "Search file contents with a regular expression. Returns file:line: text.",
    parameters: {
      type: "object",
      properties: { pattern: { type: "string" }, path: { type: "string" } },
      required: ["pattern"],
    },
  },
  {
    name: "edit_file",
    description:
      "Replace `old` with `new` in a file. `old` must match exactly once. With an empty `old` and a file that does not exist, creates the file with `new`.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, old: { type: "string" }, new: { type: "string" } },
      required: ["path", "old", "new"],
    },
  },
  {
    name: "run",
    description: "Run a shell command in the project folder and return its output.",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
  },
  {
    name: "git_diff",
    description: "Show the uncommitted changes (git diff).",
    parameters: { type: "object", properties: {} },
  },
];

export interface ToolContext {
  root: string;
  policy: Policy;
  undo: UndoStore;
  cap: number;
  emit: (event: Record<string, unknown>) => void;
  timeoutMs?: number;
}

function walk(dir: string, depth: number, out: string[], root: string): void {
  if (depth > 3 || out.length >= 300) return;
  for (const name of readdirSync(dir).sort()) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    out.push(relative(root, p) + (st.isDirectory() ? "/" : ""));
    if (st.isDirectory()) walk(p, depth + 1, out, root);
  }
}

function searchJs(root: string, start: string, rx: RegExp, out: string[]): void {
  for (const name of readdirSync(start).sort()) {
    if (SKIP.has(name) || out.length >= 100) continue;
    const p = join(start, name);
    const st = statSync(p);
    if (st.isDirectory()) searchJs(root, p, rx, out);
    else if (st.size < 512_000) {
      const text = readFileSync(p, "utf8");
      if (text.includes("\u0000")) continue;
      text.split("\n").forEach((l, i) => {
        if (rx.test(l) && out.length < 100)
          out.push(`${relative(root, p)}:${i + 1}: ${l.trim().slice(0, 200)}`);
      });
    }
  }
}

const str = (c: ToolCall, k: string): string =>
  typeof c.arguments[k] === "string" ? (c.arguments[k] as string) : "";

export async function runTool(c: ToolCall, x: ToolContext): Promise<string> {
  try {
    const out = await dispatch(c, x);
    return capOutput(out, x.cap);
  } catch (error) {
    return `error: ${(error as Error).message}`;
  }
}

async function dispatch(c: ToolCall, x: ToolContext): Promise<string> {
  switch (c.name) {
    case "read_file": {
      const p = contain(x.root, str(c, "path"));
      if (!existsSync(p) || statSync(p).isDirectory()) throw new Error(`${str(c, "path")} is not a file`);
      const lines = readFileSync(p, "utf8").split("\n");
      const start = Math.max(1, Number(c.arguments.start ?? 1));
      const limit = Number(c.arguments.limit ?? lines.length);
      return lines.slice(start - 1, start - 1 + limit).join("\n");
    }
    case "list_files": {
      const p = contain(x.root, str(c, "path") || ".");
      const out: string[] = [];
      walk(p, 1, out, x.root);
      return out.join("\n") || "(empty)";
    }
    case "search": {
      const p = contain(x.root, str(c, "path") || ".");
      const rg = spawnSync(
        "rg",
        ["-n", "--no-heading", "--max-count", "50", "-e", str(c, "pattern"), "--", p],
        { encoding: "utf8", cwd: x.root },
      );
      if (!rg.error && rg.status !== 2)
        return rg.stdout.split("\n").slice(0, 100).join("\n") || "(no matches)";
      const out: string[] = [];
      searchJs(x.root, p, new RegExp(str(c, "pattern")), out);
      return out.join("\n") || "(no matches)";
    }
    case "edit_file": {
      const p = contain(x.root, str(c, "path"));
      const old = str(c, "old");
      const next = str(c, "new");
      const exists = existsSync(p);
      let before: string | null = null;
      let after: string;
      if (!exists) {
        if (old !== "") throw new Error(`${str(c, "path")} does not exist; to create it, pass an empty old`);
        after = next;
      } else {
        before = readFileSync(p, "utf8");
        const n = old === "" ? 0 : before.split(old).length - 1;
        if (n === 0)
          throw new Error("old text not found: it must match the file exactly, including whitespace");
        if (n > 1)
          throw new Error(`old text matches ${n} times; include more surrounding lines so it matches once`);
        after = before.replace(old, () => next);
      }
      const diff = unifiedDiff(before ?? "", after, str(c, "path"));
      x.emit({ type: "diff", path: str(c, "path"), diff });
      if (!(await approve(x.policy, "edit", `edit ${str(c, "path")}`, diff)))
        return "the edit was not approved; the file is unchanged";
      x.undo.save(p, before);
      mkdirSync(dirname(p), { recursive: true });
      const tmp = `${p}.tca-${process.pid}.tmp`;
      writeFileSync(tmp, after);
      renameSync(tmp, p);
      return `edited ${str(c, "path")}`;
    }
    case "run": {
      const cmd = str(c, "command");
      if (!cmd) throw new Error("command is required");
      if (!(await approve(x.policy, "run", `run: ${cmd}`, cmd, cmd)))
        return "the command was not approved and did not run";
      const [file, args] =
        process.platform === "win32" ? ["cmd", ["/d", "/s", "/c", cmd]] : ["sh", ["-c", cmd]];
      const r = spawnSync(file as string, args as string[], {
        cwd: x.root,
        encoding: "utf8",
        timeout: x.timeoutMs ?? 120_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
      return `exit ${timedOut ? "timeout" : r.status}\n${r.stdout ?? ""}${r.stderr ?? ""}`;
    }
    case "git_diff": {
      const r = spawnSync("git", ["diff"], { cwd: x.root, encoding: "utf8" });
      return r.status === 0 ? r.stdout || "(no changes)" : `error: ${r.stderr}`;
    }
    default:
      throw new Error(`unknown tool ${c.name}`);
  }
}
