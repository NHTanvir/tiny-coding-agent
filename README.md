# tiny-coding-agent: a minimal terminal coding agent for Ollama, OpenRouter, OpenAI and Claude

```
npx tiny-coding-agent                          # a plain REPL (bin: tca)
npx tiny-coding-agent -p "add a --version flag" --allow edit,run --json     # one-shot, JSONL events
```

`~/.config/tiny-coding-agent/config.json`:

```json
{ "default": "local",
  "profiles": {
    "local":  { "api": "openai", "baseUrl": "http://localhost:11434/v1", "model": "<ollama-model>" },
    "router": { "api": "openai", "baseUrl": "https://openrouter.ai/api/v1", "apiKeyEnv": "OPENROUTER_API_KEY", "model": "<model-id>" },
    "claude": { "api": "anthropic", "apiKeyEnv": "ANTHROPIC_API_KEY", "model": "<model-id>", "contextWindow": 200000 } },
  "runAllowlist": ["git status", "npm test"] }
```

- **Any endpoint.** Two wire protocols cover nearly everything: OpenAI-compatible Chat Completions (Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, Groq, Kimi) and Anthropic Messages, both streamed with tool calls. A profile is `baseUrl` + `apiKeyEnv` + `model`; the key is read from the environment and never stored.
- **A real scrollback.** A line-based prompt with no alternate screen: your terminal's scrolling, copying and pasting just work. `/model`, `/diff`, `/undo`, `/clear`, `/exit`.
- **Safe edits.** `edit_file` replaces text that must match exactly once, shows a unified diff, and asks `[y]es / [n]o / [a]lways` for edits and commands. Paths are contained to the workspace (symlinks that leave it are refused). `/undo` restores the saved original.
- **Script friendly.** `-p` is read-only unless you pass `--allow edit,run` or `--yolo`; `--json` prints JSONL events (`tool_call`, `diff`, `tool_result`, `text`, `final`); `--max-steps N` stops with exit code 3. Editors can drive it over stdin/stdout.
- **Plain files.** Sessions are JSONL under `$XDG_STATE_HOME/tiny-coding-agent/sessions/` (`--resume [id]`); `AGENTS.md` (or `CLAUDE.md`) is added to the system prompt; tool output is capped head and tail; at 80% of the context window older turns are summarised in one call.
- Zero runtime dependencies. No TUI, no LSP or MCP, no database, no sub-agents.

Tools: `read_file`, `list_files`, `search` (ripgrep when present), `edit_file` (an empty `old` creates a new file), `run`, `git_diff`.

Exit codes: 0 done, 1 error, 2 usage or config, 3 stopped at `--max-steps`.

## Limits

- Not run against a live model yet; the stream parsers and tools are covered only by what was written for them.
- `run` goes through your shell (`sh -c` or `cmd /c`) after approval; the command text is whatever the model produced, so read it before you answer yes.
- `/undo` restores only edits made through `edit_file`, not what a `run` command changed.

MIT licensed.
