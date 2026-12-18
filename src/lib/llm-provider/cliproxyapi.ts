import { env } from "@/src/lib/env";
import type { LLMChatMessage, LLMChatOptions, LLMModel, LLMResponse, LLMStatus } from "@/src/lib/llm-provider/types";

export async function checkCLIProxyAPIHealth(): Promise<LLMStatus> {
  const baseUrl = env.cliproxyapiBaseUrl;
  if (!baseUrl) {
    return { available: false, provider: "cliproxyapi", models: [], primaryModel: "", usingFallback: false, error: "CLIProxyAPI not configured" };
  }

  try {
    // Test connection with a simple request
    const response = await fetch(`${baseUrl}/v1/models`, {
      headers: env.cliproxyapiApiKey !== "none" ? { Authorization: `Bearer ${env.cliproxyapiApiKey}` } : {}
    });

    if (!response.ok) {
      return { available: false, provider: "cliproxyapi", models: [], primaryModel: env.cliproxyapiChatModel, usingFallback: false, error: `CLIProxyAPI error: ${response.status}` };
    }

    const data = await response.json();
    const models: LLMModel[] = (data.data || [])
      .slice(0, 20)
      .map((m: { id: string; name?: string }) => ({
        id: m.id,
        name: m.name || m.id,
        provider: "cliproxyapi" as const,
        description: "CLIProxyAPI model"
      }));

    return {
      available: true,
      provider: "cliproxyapi",
      models,
      primaryModel: env.cliproxyapiChatModel,
      usingFallback: false
    };
  } catch (error) {
    return { available: false, provider: "cliproxyapi", models: [], primaryModel: env.cliproxyapiChatModel, usingFallback: false, error: error instanceof Error ? error.message : "Failed to connect to CLIProxyAPI" };
  }
}

// CLIProxyAPI - Private LLM Gateway
export async function cliProxyAPIChat(messages: LLMChatMessage[], options: LLMChatOptions): Promise<LLMResponse> {
  const baseUrl = env.cliproxyapiBaseUrl;
  const model = env.cliproxyapiChatModel;
  const apiKey = env.cliproxyapiApiKey !== "none" ? env.cliproxyapiApiKey : undefined;

  const body: Record<string, unknown> = {
    model,
    messages,
    stream: options.stream ?? false,
    temperature: options.temperature ?? 0.7,
    max_tokens: options.maxTokens ?? 4096,
  };
  if (options.stream) body.stream_options = { include_usage: true };
  if (options.tools?.length) {
    body.tools = options.tools;
    body.tool_choice = "auto";
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "HTTP-Referer": "https://converge.local",
    "X-Title": "Converge",
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  const response = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`CLIProxyAPI API error: ${response.status} - ${error}`);
  }

  if (options.stream ?? false) {
    return cliProxyAPIStreamResponse(response, model, options.onDelta);
  }

  const data = await response.json();
  const choice = data.choices?.[0];
  const toolCalls = choice?.message?.tool_calls?.map(
    (tc: { id: string; function: { name: string; arguments: string } }) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: typeof tc.function.arguments === 'string' ? JSON.parse(tc.function.arguments) : tc.function.arguments,
    })
  );

  return {
    content: choice?.message?.content || "",
    model: data.model || model,
    provider: "cliproxyapi",
    done: true,
    toolCalls: toolCalls?.length ? toolCalls : undefined,
    usage: {
      totalTokens: data.usage?.total_tokens,
      promptTokens: data.usage?.prompt_tokens,
      completionTokens: data.usage?.completion_tokens,
    },
  };
}

export async function cliProxyAPIStreamResponse(response: Response, model: string, onDelta?: (text: string) => void): Promise<LLMResponse> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No response body reader");
  const decoder = new TextDecoder();
  const calls = new Map<number, { id: string; name: string; args: string }>();
  let buffer = "";
  let content = "";
  let usage: LLMResponse["usage"];
  let complete = false;
  try {
    while (!complete) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = done ? "" : lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") { complete = true; break; }
        const frame = JSON.parse(data);
        if (frame.error) throw new Error("Chat stream failed");
        model = frame.model || model;
        const delta = frame.choices?.[0]?.delta;
        if (delta?.content) {
          content += delta.content;
          onDelta?.(delta.content);
        }
        for (const part of delta?.tool_calls ?? []) {
          const call = calls.get(part.index) ?? { id: "", name: "", args: "" };
          call.id ||= part.id;
          call.name += part.function?.name ?? "";
          call.args += part.function?.arguments ?? "";
          calls.set(part.index, call);
        }
        if (frame.usage) {
          usage = { promptTokens: frame.usage.prompt_tokens, completionTokens: frame.usage.completion_tokens,
            totalTokens: frame.usage.total_tokens ?? frame.usage.prompt_tokens + frame.usage.completion_tokens };
        }
      }
      if (done) break;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  if (!complete) throw new Error("Incomplete chat stream");
  const toolCalls = Array.from(calls.values(), ({ id, name, args }) => {
    if (!id || !name) throw new Error("Incomplete tool call");
    return { id, name, arguments: JSON.parse(args) };
  });
  return { content, model, provider: "cliproxyapi", done: true, usage, toolCalls: toolCalls.length ? toolCalls : undefined };
}
