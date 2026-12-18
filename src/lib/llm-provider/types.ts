import type { ToolDefinition } from "@/src/lib/ai-tools";

export type LLMProvider = "ollama" | "openai" | "anthropic" | "openrouter" | "aperture" | "cliproxyapi";

export interface LLMModel {
  id: string;
  name: string;
  provider: LLMProvider;
  description?: string;
}

type FunctionCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type LLMChatMessage =
  | { role: "system" | "user" | "assistant"; content: string; tool_calls?: FunctionCall[] }
  | { role: "tool"; content: string; tool_call_id: string };

/** A tool call parsed from an LLM response. */
export interface LLMToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LLMResponse {
  content: string;
  model: string;
  provider: LLMProvider;
  done: boolean;
  /** Tool calls requested by the model (when function calling is active). */
  toolCalls?: LLMToolCall[];
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  metrics?: {
    totalDuration?: number;
    loadDuration?: number;
    promptEvalCount?: number;
    promptEvalDuration?: number;
    evalCount?: number;
    evalDuration?: number;
  };
}

export interface LLMStatus {
  available: boolean;
  provider: LLMProvider;
  models: LLMModel[];
  primaryModel: string;
  usingFallback: boolean;
  error?: string;
}

/** Shared chat options every provider's chat function accepts (not every field is used by every provider). */
export interface LLMChatOptions {
  stream?: boolean;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  allowFallback?: boolean;
  temperature?: number;
  maxTokens?: number;
  tools?: ToolDefinition[];
}
