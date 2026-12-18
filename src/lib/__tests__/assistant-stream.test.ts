import { expect, it, vi } from "vitest";
import { cliProxyAPIStreamResponse } from "../llm-provider/cliproxyapi";

it("streams split UTF-8 frames, reconstructs interleaved tools and records usage", async () => {
  const event = (delta: unknown) => "data: " + JSON.stringify({ choices: [{ delta }] }) + "\r\n\r\n";
  const bytes = new TextEncoder().encode(event({ content: "✓" }) + event({ tool_calls: [
    { index: 0, id: "a", function: { name: "get_issue", arguments: '{"issue_' } },
    { index: 1, id: "b", function: { name: "list_statuses", arguments: "{}" } }
  ] }) + event({ tool_calls: [{ index: 0, function: { arguments: 'id":42}' } }] }) +
    'data: {"choices":[],"usage":{"total_tokens":12}}\n\ndata: [DONE]\n\n');
  const onDelta = vi.fn();
  const response = new Response(new ReadableStream({ start(c) {
    for (const byte of bytes) c.enqueue(Uint8Array.of(byte));
    c.close();
  }}));
  const reply = await cliProxyAPIStreamResponse(response, "terra", onDelta);
  expect(onDelta).toHaveBeenCalledWith("✓");
  expect(reply.toolCalls).toEqual([{ id: "a", name: "get_issue", arguments: { issue_id: 42 } }, { id: "b", name: "list_statuses", arguments: {} }]);
  expect(reply.usage?.totalTokens).toBe(12);
});

it("never treats a truncated stream as a complete proposal", async () => {
  await expect(cliProxyAPIStreamResponse(new Response('data: {"choices":[]}\n'), "terra")).rejects.toThrow();
});

it("refuses malformed stream data instead of silently dropping frames", async () => {
  await expect(cliProxyAPIStreamResponse(new Response("data: broken\n\ndata: [DONE]\n"), "terra")).rejects.toThrow();
});
