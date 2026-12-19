import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Message, Profile, StreamFn } from "./types.ts";

const BASE = `You are a coding agent working in the user's project folder through tools. Read before you edit. Make small, exact edits with edit_file (the old text must match exactly once). Run the tests with the run tool when there are any. Keep answers short. Stop when the task is done.`;

/** The base prompt plus the repo's own rules from AGENTS.md (or CLAUDE.md). */
export function buildSystem(root: string): string {
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const f = join(root, name);
    if (existsSync(f))
      return `${BASE}\n\nProject rules from ${name}:\n${readFileSync(f, "utf8").slice(0, 8000)}`;
  }
  return BASE;
}

export function capOutput(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const head = Math.floor(cap * 0.65);
  const tail = Math.floor(cap * 0.3);
  return `${text.slice(0, head)}\n[... ${text.length - head - tail} characters omitted ...]\n${text.slice(-tail)}`;
}

export const estimate = (messages: Message[]): number =>
  Math.ceil(
    messages.reduce((n, m) => n + m.content.length + JSON.stringify(m.toolCalls ?? []).length, 0) / 4,
  );

/** At 80% of the window, one model call summarises the older turns; the system prompt and the last few messages stay. */
export async function compact(
  messages: Message[],
  profile: Profile,
  key: string,
  stream: StreamFn,
  o: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<boolean> {
  const window = profile.contextWindow ?? 32768;
  if (estimate(messages) < window * 0.8 || messages.length < 8) return false;
  let cut = messages.length - 6;
  while (cut > 1 && messages[cut]?.role !== "user") cut--;
  if (cut <= 1) return false;
  const old = messages.slice(1, cut);
  const transcript = old
    .map(
      (m) =>
        `${m.role}: ${m.content.slice(0, 600)}${m.toolCalls?.length ? ` [calls: ${m.toolCalls.map((c) => c.name).join(", ")}]` : ""}`,
    )
    .join("\n");
  const r = await stream(
    profile,
    key,
    [
      {
        role: "system",
        content:
          "Summarise the work so far for yourself: the goal, files read or changed, what worked, what is left. Under 250 words.",
      },
      { role: "user", content: transcript },
    ],
    [],
    o,
  );
  messages.splice(1, cut - 1, {
    role: "user",
    content: `[Summary of the earlier conversation]\n${r.text.trim()}`,
  });
  return true;
}
