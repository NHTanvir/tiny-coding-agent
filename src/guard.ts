import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

export class Outside extends Error {}

/** The real path of something that may not exist yet: the nearest existing parent is resolved, so a symlink cannot hide an escape. */
function realish(p: string): string {
  let cur = resolve(p);
  const tail: string[] = [];
  while (!existsSync(cur)) {
    tail.unshift(cur.slice(dirname(cur).length));
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return resolve(realpathSync(cur) + tail.join(""));
}

export function inside(root: string, candidate: string): boolean {
  const rel = relative(realpathSync(root), realish(candidate));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** An absolute path inside the workspace, or an error. Symlinks that leave the workspace are refused. */
export function contain(root: string, p: string): string {
  const abs = resolve(root, p);
  if (!inside(root, abs)) throw new Outside(`${p} is outside the workspace`);
  return abs;
}

export type Kind = "edit" | "run";
export type Answer = "yes" | "no" | "always";

export interface Policy {
  allow: Set<Kind>;
  yolo: boolean;
  runAllowlist: string[];
  ask?: (kind: Kind, summary: string, detail?: string) => Promise<Answer>;
}

/** Edits and commands need an explicit yes, a flag, or (for commands) an allowlist match. Without a prompt, the answer is no. */
export async function approve(
  p: Policy,
  kind: Kind,
  summary: string,
  detail?: string,
  command?: string,
): Promise<boolean> {
  if (p.yolo || p.allow.has(kind)) return true;
  if (kind === "run" && command && p.runAllowlist.some((a) => command === a || command.startsWith(`${a} `)))
    return true;
  if (!p.ask) return false;
  const a = await p.ask(kind, summary, detail);
  if (a === "always") p.allow.add(kind);
  return a !== "no";
}
