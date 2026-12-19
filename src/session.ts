import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Message } from "./types.ts";

export const stateDir = (): string =>
  process.env.TCA_STATE ??
  join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "tiny-coding-agent");

/** A session is a JSONL file of messages you can grep. */
export class Session {
  constructor(
    public id: string,
    public dir: string = stateDir(),
  ) {
    mkdirSync(join(this.dir, "sessions"), { recursive: true });
  }

  static create(dir?: string): Session {
    return new Session(
      new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14) + Math.random().toString(36).slice(2, 5),
      dir,
    );
  }

  static latest(dir: string = stateDir()): string | null {
    const d = join(dir, "sessions");
    const files = existsSync(d)
      ? readdirSync(d)
          .filter((f) => f.endsWith(".jsonl"))
          .sort()
      : [];
    return files.length ? (files[files.length - 1] as string).replace(/\.jsonl$/, "") : null;
  }

  get file(): string {
    return join(this.dir, "sessions", `${this.id}.jsonl`);
  }

  append(m: Message): void {
    appendFileSync(this.file, `${JSON.stringify(m)}\n`);
  }

  load(): Message[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Message);
  }

  rewrite(messages: Message[]): void {
    writeFileSync(this.file, messages.map((m) => `${JSON.stringify(m)}\n`).join(""));
  }
}

interface UndoEntry {
  path: string;
  existed: boolean;
  saved: string | null;
}

/** The original of every file before an edit, so /undo can put it back. */
export class UndoStore {
  private manifest: string;
  private dir: string;

  constructor(session: Session) {
    this.dir = join(session.dir, "undo", session.id);
    mkdirSync(this.dir, { recursive: true });
    this.manifest = join(this.dir, "manifest.jsonl");
  }

  private entries(): UndoEntry[] {
    return existsSync(this.manifest)
      ? readFileSync(this.manifest, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as UndoEntry)
      : [];
  }

  save(path: string, previous: string | null): void {
    const n = this.entries().length;
    const saved = previous === null ? null : join(this.dir, `${n}.orig`);
    if (saved && previous !== null) writeFileSync(saved, previous);
    appendFileSync(
      this.manifest,
      `${JSON.stringify({ path, existed: previous !== null, saved } satisfies UndoEntry)}\n`,
    );
  }

  /** Restore the most recent edit. Returns what was done, or null when there is nothing to undo. */
  undo(): string | null {
    const all = this.entries();
    const last = all.pop();
    if (!last) return null;
    if (last.existed && last.saved) writeFileSync(last.path, readFileSync(last.saved, "utf8"));
    else if (!last.existed && existsSync(last.path)) writeFileSync(last.path, "");
    writeFileSync(this.manifest, all.map((e) => `${JSON.stringify(e)}\n`).join(""));
    return last.existed ? `restored ${last.path}` : `emptied ${last.path} (it did not exist before the edit)`;
  }
}
