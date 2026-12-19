import type { Message, Reply, StreamFn } from "../types.ts";
import { events } from "./sse.ts";

export function wire(messages: Message[]): { system: string; messages: unknown[] } {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const out: { role: string; content: unknown[] }[] = [];
  const push = (role: string, block: unknown): void => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(block);
    else out.push({ role, content: [block] });
  };
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "tool")
      push("user", { type: "tool_result", tool_use_id: m.toolCallId, content: m.content });
    else if (m.role === "user") push("user", { type: "text", text: m.content });
    else {
      if (m.content) push("assistant", { type: "text", text: m.content });
      for (const c of m.toolCalls ?? [])
        push("assistant", { type: "tool_use", id: c.id, name: c.name, input: c.arguments });
    }
  }
  return { system, messages: out };
}

/** Messages API with tool_use blocks, streamed. */
export const streamAnthropic: StreamFn = async (profile, key, messages, tools, o = {}) => {
  const url = `${(profile.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "")}/v1/messages`;
  const w = wire(messages);
  const res = await (o.fetchImpl ?? fetch)(url, {
    method: "POST",
    signal: o.signal,
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      ...profile.headers,
    },
    body: JSON.stringify({
      model: profile.model,
      max_tokens: 4096,
      system: w.system,
      messages: w.messages,
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
      stream: true,
    }),
  });
  if (!res.ok)
    throw new Error(`the model server returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
  let text = "";
  const blocks = new Map<number, { id: string; name: string; json: string }>();
  for await (const ev of events(res)) {
    const i = Number(ev.index ?? 0);
    if (
      ev.type === "content_block_start" &&
      (ev.content_block as Record<string, unknown>).type === "tool_use"
    ) {
      const b = ev.content_block as Record<string, unknown>;
      blocks.set(i, { id: String(b.id), name: String(b.name), json: "" });
    } else if (ev.type === "content_block_delta") {
      const d = ev.delta as Record<string, unknown>;
      if (d.type === "text_delta") {
        text += String(d.text);
        o.onText?.(String(d.text));
      } else if (d.type === "input_json_delta") {
        const b = blocks.get(i);
        if (b) b.json += String(d.partial_json);
      }
    } else if (ev.type === "error")
      throw new Error(`the model server reported an error: ${JSON.stringify(ev.error)}`);
  }
  return {
    text,
    toolCalls: [...blocks.values()].map((b) => ({
      id: b.id,
      name: b.name,
      arguments: b.json ? (JSON.parse(b.json) as Record<string, unknown>) : {},
    })),
  } satisfies Reply;
};
