import { capOutput, compact } from "./context.ts";
import type { Policy } from "./guard.ts";
import type { UndoStore } from "./session.ts";
import { DEFS, runTool } from "./tools.ts";
import type { Message, Profile, StreamFn } from "./types.ts";

export interface LoopOptions {
  profile: Profile;
  key: string;
  messages: Message[];
  stream: StreamFn;
  root: string;
  policy: Policy;
  undo: UndoStore;
  maxSteps: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  cap?: number;
  onText?: (t: string) => void;
  onEvent?: (e: Record<string, unknown>) => void;
  onMessage?: (m: Message) => void;
  timeoutMs?: number;
}

export interface LoopResult {
  status: "done" | "max-steps" | "stopped";
  text: string;
  steps: number;
}

/** model -> tool calls -> approvals -> results -> repeat, until the model answers without a tool call or the step limit is reached. */
export async function runLoop(o: LoopOptions): Promise<LoopResult> {
  const emit = o.onEvent ?? (() => undefined);
  const cap = o.cap ?? 8000;
  for (let step = 1; step <= o.maxSteps; step++) {
    if (o.signal?.aborted) return { status: "stopped", text: "", steps: step - 1 };
    if (await compact(o.messages, o.profile, o.key, o.stream, { fetchImpl: o.fetchImpl, signal: o.signal }))
      emit({ type: "compacted" });
    const reply = await o.stream(o.profile, o.key, o.messages, DEFS, {
      signal: o.signal,
      fetchImpl: o.fetchImpl,
      onText: o.onText,
    });
    const assistant: Message = {
      role: "assistant",
      content: reply.text,
      ...(reply.toolCalls.length ? { toolCalls: reply.toolCalls } : {}),
    };
    o.messages.push(assistant);
    o.onMessage?.(assistant);
    if (reply.text) emit({ type: "text", text: reply.text });
    if (reply.toolCalls.length === 0) return { status: "done", text: reply.text, steps: step };
    for (const call of reply.toolCalls) {
      emit({ type: "tool_call", name: call.name, arguments: call.arguments });
      const out = await runTool(call, {
        root: o.root,
        policy: o.policy,
        undo: o.undo,
        cap,
        emit,
        timeoutMs: o.timeoutMs,
      });
      emit({
        type: "tool_result",
        name: call.name,
        ok: !out.startsWith("error:"),
        output: capOutput(out, 400),
      });
      const tool: Message = { role: "tool", toolCallId: call.id, content: out };
      o.messages.push(tool);
      o.onMessage?.(tool);
    }
  }
  return { status: "max-steps", text: "", steps: o.maxSteps };
}
