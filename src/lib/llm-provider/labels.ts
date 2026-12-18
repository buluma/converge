import type { LLMProvider } from "@/src/lib/llm-provider/types";

// Kept free of server imports so client components can label stored AiSummary/AiChatMessage providers.
const PROVIDER_LABELS: Record<LLMProvider, string> = {
  ollama: "Ollama",
  openai: "OpenAI",
  anthropic: "Anthropic",
  openrouter: "OpenRouter",
  aperture: "Aperture",
  cliproxyapi: "CLIProxyAPI",
};

/** Display name for a stored provider; null when the row predates provider tracking. */
export function formatProviderLabel(provider: string | null | undefined): string | null {
  if (!provider) return null;
  return PROVIDER_LABELS[provider as LLMProvider] ?? provider;
}
