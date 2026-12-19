export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface Reply {
  text: string;
  toolCalls: ToolCall[];
}

export interface Profile {
  api: "openai" | "anthropic";
  baseUrl?: string;
  apiKeyEnv?: string;
  model: string;
  contextWindow?: number;
  headers?: Record<string, string>;
}

export type StreamFn = (
  profile: Profile,
  key: string,
  messages: Message[],
  tools: ToolDef[],
  o?: { signal?: AbortSignal; fetchImpl?: typeof fetch; onText?: (t: string) => void },
) => Promise<Reply>;
