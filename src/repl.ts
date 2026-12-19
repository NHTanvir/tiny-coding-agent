import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import type { Answer, Kind, Policy } from "./guard.ts";
import { type LoopOptions, runLoop } from "./loop.ts";
import type { Session, UndoStore } from "./session.ts";
import type { Message } from "./types.ts";

export interface ReplOptions extends Omit<LoopOptions, "signal" | "onText" | "onEvent"> {
  session: Session;
  undoStore: UndoStore;
  profileName: string;
  switchProfile(name: string): string | null;
}

/** A plain line-based prompt: no alternate screen, so your terminal's scrollback, copy and paste keep working. */
export async function repl(o: ReplOptions): Promise<number> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const policy: Policy = o.policy;
  policy.ask = async (kind: Kind, summary: string, detail?: string): Promise<Answer> => {
    if (detail && kind === "edit") process.stdout.write(`${detail}\n`);
    const a = (await rl.question(`${summary}? [y]es / [n]o / [a]lways: `)).trim().toLowerCase();
    return a === "a" || a === "always" ? "always" : a === "y" || a === "yes" ? "yes" : "no";
  };
  console.log(`tiny-coding-agent (${o.profileName}). /model NAME, /diff, /undo, /clear, /exit`);
  let abort: AbortController | null = null;
  rl.on("SIGINT", () => {
    if (abort) abort.abort();
    else {
      rl.close();
      process.exit(130);
    }
  });
  for (;;) {
    let line: string;
    try {
      line = (await rl.question("> ")).trim();
    } catch {
      return 0;
    }
    if (!line) continue;
    if (line === "/exit" || line === "/quit") break;
    if (line === "/diff") {
      const r = spawnSync("git", ["diff"], { cwd: o.root, encoding: "utf8" });
      console.log(r.stdout || r.stderr || "(no changes)");
      continue;
    }
    if (line === "/undo") {
      console.log(o.undoStore.undo() ?? "nothing to undo");
      continue;
    }
    if (line === "/clear") {
      o.messages.splice(1);
      console.log("conversation cleared");
      continue;
    }
    if (line.startsWith("/model")) {
      const err = o.switchProfile(line.slice(6).trim());
      console.log(err ?? "switched");
      continue;
    }
    const user: Message = { role: "user", content: line };
    o.messages.push(user);
    o.session.append(user);
    abort = new AbortController();
    try {
      const res = await runLoop({
        ...o,
        signal: abort.signal,
        onText: (t) => process.stdout.write(t),
        onEvent: (e) => {
          if (e.type === "tool_call")
            process.stderr.write(`\n[${String(e.name)}] ${JSON.stringify(e.arguments).slice(0, 120)}\n`);
        },
        onMessage: (m) => o.session.append(m),
      });
      process.stdout.write(res.status === "max-steps" ? `\n(stopped after ${o.maxSteps} steps)\n` : "\n");
    } catch (error) {
      console.error(`\nerror: ${(error as Error).message}`);
    }
    abort = null;
  }
  rl.close();
  return 0;
}
