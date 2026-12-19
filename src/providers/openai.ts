import type { Message, Reply, StreamFn, ToolCall } from "../types.ts";
import { events } from "./sse.ts";

export function wire(messages: Message[]): unknown[] {
  return messages.map((m) => {
    if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
    if (m.role === "assistant" && m.toolCalls?.length)
      return {
        role: "assistant",
        content: m.content || null,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: JSON.stringify(c.arguments) },
        })),
      };
    return { role: m.role, content: m.content };
  });
}

/** Chat Completions with tools and a streamed answer. Tool-call fragments are put back together by index. */
export const streamOpenAI: StreamFn = async (profile, key, messages, tools, o = {}) => {
  const url = `${(profile.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "")}/chat/completions`;
  const res = await (o.fetchImpl ?? fetch)(url, {
    method: "POST",
    signal: o.signal,
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...profile.headers,
    },
    body: JSON.stringify({
      model: profile.model,
      messages: wire(messages),
      tools: tools.map((t) => ({ type: "function", function: t })),
      stream: true,
    }),
  });
  if (!res.ok)
    throw new Error(`the model server returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
  let text = "";
  const calls = new Map<number, { id: string; name: string; args: string }>();
  for await (const ev of events(res)) {
    const delta = (
      ((ev.choices as Record<string, unknown>[] | undefined)?.[0] ?? {}) as Record<string, unknown>
    ).delta as Record<string, unknown> | undefined;
    if (!delta) continue;
    if (typeof delta.content === "string" && delta.content) {
      text += delta.content;
      o.onText?.(delta.content);
    }
    for (const c of (delta.tool_calls as Record<string, unknown>[] | undefined) ?? []) {
      const i = Number(c.index ?? 0);
      const cur = calls.get(i) ?? { id: "", name: "", args: "" };
      if (c.id) cur.id = String(c.id);
      const fn = (c.function ?? {}) as Record<string, unknown>;
      if (fn.name) cur.name += String(fn.name);
      if (fn.arguments) cur.args += String(fn.arguments);
      calls.set(i, cur);
    }
  }
  const toolCalls: ToolCall[] = [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([i, c]) => {
      let args: Record<string, unknown> = {};
      try {
        args = c.args ? (JSON.parse(c.args) as Record<string, unknown>) : {};
      } catch {
        args = { _raw: c.args };
      }
      return { id: c.id || `call_${i}`, name: c.name, arguments: args };
    });
  return { text, toolCalls } satisfies Reply;
};
