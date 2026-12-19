import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { apiKey, type ConfigError, loadConfig } from "./config.ts";
import { buildSystem } from "./context.ts";
import type { Kind, Policy } from "./guard.ts";
import { runLoop } from "./loop.ts";
import { streamAnthropic } from "./providers/anthropic.ts";
import { streamOpenAI } from "./providers/openai.ts";
import { repl } from "./repl.ts";
import { Session, UndoStore } from "./session.ts";
import type { Message, StreamFn } from "./types.ts";

export interface Io {
  out(text: string): void;
  err(text: string): void;
  cwd: string;
  isTTY: boolean;
}

const OPTIONS = {
  print: { type: "string", short: "p" },
  json: { type: "boolean" },
  profile: { type: "string" },
  allow: { type: "string" },
  yolo: { type: "boolean" },
  "max-steps": { type: "string" },
  resume: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

export const help = (): string =>
  [
    "Usage: tca [-p TASK] [--json] [--profile NAME] [--allow edit,run] [--yolo] [--max-steps N] [--resume [ID]]",
    "",
    "  (no -p)        a plain REPL in this terminal: /model, /diff, /undo, /clear, /exit",
    '  -p "task"      run once and exit; read-only unless you pass --allow edit,run (or --yolo)',
    "  --json         JSONL events on stdout: tool_call, diff, tool_result, text, final",
    "",
    "Exit codes: 0 done, 1 error, 2 usage or config, 3 stopped at --max-steps",
  ].join("\n");

export const providerFor = (api: string): StreamFn => (api === "anthropic" ? streamAnthropic : streamOpenAI);

export async function main(argv: string[], io: Io, fetchImpl?: typeof fetch): Promise<number> {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    io.err(`error: ${(error as Error).message}`);
    return 2;
  }
  const { values: v } = parsed;
  if (v.help) {
    io.out(help());
    return 0;
  }
  const allow = new Set<Kind>();
  for (const k of (v.allow ?? "").split(",").filter(Boolean)) {
    if (k !== "edit" && k !== "run") {
      io.err(`error: --allow takes edit and/or run, got "${k}"`);
      return 2;
    }
    allow.add(k);
  }
  const maxSteps = v["max-steps"] ? Number(v["max-steps"]) : 25;
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    io.err("error: --max-steps must be a positive integer");
    return 2;
  }
  let cfg: ReturnType<typeof loadConfig>;
  try {
    cfg = loadConfig();
  } catch (error) {
    io.err(`error: ${(error as ConfigError).message}`);
    return 2;
  }
  let name = v.profile ?? cfg.default;
  if (!cfg.profiles[name]) {
    io.err(`error: no profile "${name}". Known: ${Object.keys(cfg.profiles).join(", ")}`);
    return 2;
  }
  const root = realpathSync(io.cwd);
  const session = v.resume !== undefined ? new Session(v.resume || Session.latest() || "") : Session.create();
  if (v.resume !== undefined && !session.id) {
    io.err("error: there is no session to resume");
    return 2;
  }
  const undoStore = new UndoStore(session);
  const messages: Message[] =
    v.resume !== undefined ? session.load() : [{ role: "system", content: buildSystem(root) }];
  if (v.resume === undefined) session.append(messages[0] as Message);
  const policy: Policy = { allow, yolo: v.yolo ?? false, runAllowlist: cfg.runAllowlist };
  const profile = (): ReturnType<typeof loadConfig>["profiles"][string] =>
    cfg.profiles[name] as ReturnType<typeof loadConfig>["profiles"][string];
  let key: string;
  try {
    key = apiKey(profile());
  } catch (error) {
    io.err(`error: ${(error as Error).message}`);
    return 2;
  }
  const base = {
    messages,
    root,
    policy,
    undo: undoStore,
    maxSteps,
    fetchImpl,
    onMessage: (m: Message) => session.append(m),
  };
  if (v.print === undefined) {
    if (!io.isTTY) {
      io.err('error: the REPL needs a terminal; use -p "task" for scripts');
      return 2;
    }
    return repl({
      ...base,
      profile: profile(),
      key,
      stream: providerFor(profile().api),
      session,
      undoStore,
      profileName: name,
      switchProfile: (n) => {
        if (!cfg.profiles[n]) return `no profile "${n}"`;
        name = n;
        return null;
      },
    });
  }
  messages.push({ role: "user", content: v.print });
  session.append({ role: "user", content: v.print });
  const emit = (e: Record<string, unknown>): void => {
    if (v.json) io.out(JSON.stringify(e));
    else if (e.type === "tool_call")
      io.err(`[${String(e.name)}] ${JSON.stringify(e.arguments).slice(0, 120)}`);
    else if (e.type === "diff") io.err(String(e.diff));
  };
  try {
    const res = await runLoop({
      ...base,
      profile: profile(),
      key,
      stream: providerFor(profile().api),
      onEvent: emit,
      onText: v.json ? undefined : (t) => io.out(t.replace(/\n$/, "")),
    });
    if (v.json)
      io.out(
        JSON.stringify({
          type: "final",
          status: res.status,
          text: res.text,
          steps: res.steps,
          session: session.id,
        }),
      );
    return res.status === "max-steps" ? 3 : 0;
  } catch (error) {
    if (v.json) io.out(JSON.stringify({ type: "error", message: (error as Error).message }));
    else io.err(`error: ${(error as Error).message}`);
    return 1;
  }
}
