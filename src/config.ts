import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Profile } from "./types.ts";

export interface Config {
  default: string;
  profiles: Record<string, Profile>;
  runAllowlist: string[];
}

export class ConfigError extends Error {}

export const configPath = (): string =>
  process.env.TCA_CONFIG ??
  join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "tiny-coding-agent", "config.json");

const PROFILE_KEYS = new Set(["api", "baseUrl", "apiKeyEnv", "model", "contextWindow", "headers"]);

export function parseConfig(raw: unknown, where = "config.json"): Config {
  if (typeof raw !== "object" || raw === null) throw new ConfigError(`${where} must be a JSON object`);
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o))
    if (!["default", "profiles", "runAllowlist"].includes(k))
      throw new ConfigError(`${where}: unknown key "${k}"`);
  const profiles = (o.profiles ?? {}) as Record<string, Record<string, unknown>>;
  for (const [name, p] of Object.entries(profiles)) {
    for (const k of Object.keys(p))
      if (!PROFILE_KEYS.has(k)) throw new ConfigError(`${where}: profile "${name}" has unknown key "${k}"`);
    if (p.api !== "openai" && p.api !== "anthropic")
      throw new ConfigError(`${where}: profile "${name}" needs api "openai" or "anthropic"`);
    if (typeof p.model !== "string" || !p.model)
      throw new ConfigError(`${where}: profile "${name}" needs a model`);
    if ("apiKey" in p) throw new ConfigError(`${where}: keys are never stored here; use apiKeyEnv`);
  }
  const def = typeof o.default === "string" ? o.default : Object.keys(profiles)[0];
  if (!def || !profiles[def]) throw new ConfigError(`${where}: the default profile "${def}" is not defined`);
  return {
    default: def,
    profiles: profiles as unknown as Record<string, Profile>,
    runAllowlist: Array.isArray(o.runAllowlist) ? o.runAllowlist.map(String) : [],
  };
}

export function loadConfig(file = configPath()): Config {
  if (!existsSync(file))
    throw new ConfigError(
      `${file} not found. Create it with a profile; the README has an example for Ollama, OpenRouter and Claude.`,
    );
  try {
    return parseConfig(JSON.parse(readFileSync(file, "utf8")), file);
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`${file} is not valid JSON (${(error as Error).message})`);
  }
}

/** The key is read from the environment when needed. Local servers may have none. */
export function apiKey(p: Profile, env: NodeJS.ProcessEnv = process.env): string {
  if (p.apiKeyEnv) {
    const v = env[p.apiKeyEnv];
    if (!v) throw new ConfigError(`${p.apiKeyEnv} is not set`);
    return v;
  }
  if (p.api === "anthropic") throw new ConfigError("an anthropic profile needs apiKeyEnv");
  return "";
}
