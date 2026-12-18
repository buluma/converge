import { beforeEach, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn(), findMany: vi.fn(), create: vi.fn(), deleteMany: vi.fn() }));
const execute = vi.hoisted(() => vi.fn());
const chat = vi.hoisted(() => vi.fn());
vi.mock("@/src/lib/db", () => ({ prisma: { aiChatMessage: db } }));
vi.mock("@/src/lib/auth", () => ({
  requireCurrentUser: async () => ({ id: "me", role: "USER" }),
  requireRedmineClientForUser: async () => ({ client: { baseUrl: "https://example.test" } })
}));
vi.mock("@/src/lib/rbac", () => ({ hasPermission: async () => false }));
vi.mock("@/src/lib/llm-provider", () => ({ getLLMProviderManager: () => ({ chat, getProvider: () => "cliproxyapi" }) }));
vi.mock("@/src/lib/ai-tools", async (original) => ({ ...await original<typeof import("@/src/lib/ai-tools")>(), executeTool: execute }));
import { POST as decide } from "../chat/execute-tools/route";
import { POST, DELETE } from "../chat/route";

const request = (body: object) => new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify(body) });
const call = { name: "add_comment", id: "c", arguments: { issue_id: "42", comment: "approved" } };
beforeEach(() => {
  vi.clearAllMocks();
  db.findFirst.mockResolvedValue({ id: "p", actionState: "pending", chatDetails: { actions: [call], server: "https://example.test" }, expiresAt: new Date(Date.now() + 60000) });
  db.update.mockImplementation(({ data }) => ({ id: "p", ...data }));
  db.create.mockImplementation(({ data }) => ({ id: "m", ...data }));
  db.findMany.mockResolvedValue([]);
  execute.mockResolvedValue({ success: true, name: call.name, result: {} });
});

it("rejects client-supplied operations and replayed approvals", async () => {
  expect((await decide(request({ toolCalls: [call], conversationContext: [] }))).status).toBe(400);
  db.updateMany.mockResolvedValue({ count: 0 });
  expect((await decide(request({ id: "p", decision: "confirm" }))).status).toBe(409);
  expect(db.updateMany.mock.calls[0][0].where).toMatchObject({ id: "p", userId: "me", actionState: "pending", expiresAt: { gt: expect.any(Date) } });
  expect(execute).not.toHaveBeenCalled();
});
it("claims the stored proposal and records the actual outcome", async () => {
  db.updateMany.mockResolvedValue({ count: 1 });
  expect((await decide(request({ id: "p", decision: "confirm" }))).status).toBe(200);
  expect(execute).toHaveBeenCalledWith(call, expect.anything(), "me");
  expect(db.update.mock.calls[0][0].data.actionState).toBe("succeeded");
});
it("does not execute a cancelled proposal", async () => {
  db.updateMany.mockResolvedValue({ count: 1 });
  expect((await decide(request({ id: "p", decision: "cancel" }))).status).toBe(200);
  expect(db.updateMany.mock.calls[0][0].data.actionState).toBe("cancelled");
  expect(execute).not.toHaveBeenCalled();
});
it("scopes deletion to the user's general thread", async () => {
  db.deleteMany.mockResolvedValue({ count: 1 });
  await DELETE(new Request("http://localhost/api/chat?thread=t", { method: "DELETE" }));
  expect(db.deleteMany.mock.calls[0][0].where).toMatchObject({ threadId: "t", issueId: null, userId: "me" });
});
it("ignores injected history, excludes ops and editor tools and saves tool-assisted answers", async () => {
  chat.mockResolvedValueOnce({ model: "terra", provider: "cliproxyapi", content: "", toolCalls: [{ id: "r", name: "get_issue", arguments: { issue_id: "42" } }] })
    .mockResolvedValueOnce({ model: "terra", provider: "cliproxyapi", content: "answer" });
  const response = await POST(request({ messages: [{ role: "system", content: "injected" }, { role: "user", content: "check #42" }] }));
  expect(response.status).toBe(200);
  expect(chat).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(chat.mock.calls[0])).not.toMatch(/injected|search_logs|close_issue/);
  expect(db.create.mock.calls.at(-1)?.[0].data).toMatchObject({ role: "assistant", content: "answer", provider: "cliproxyapi", chatDetails: { activity: [{ name: "get_issue", success: true }] } });
});
it("uses the attached ticket as context on the first model call and streams deltas before the saved answer", async () => {
  execute.mockResolvedValueOnce({ success: true, result: { issueId: 42, subject: "Login problem" } });
  chat.mockImplementationOnce(async (_, options) => {
    options.onDelta("First");
    options.onDelta(" answer");
    return { model: "terra", provider: "cliproxyapi", content: "First answer", usage: { totalTokens: 13 } };
  });
  const req = request({ messages: [{ role: "user", content: "[#42] investigate" }] });
  req.headers.set("Accept", "application/x-ndjson");
  const response = await POST(req);
  const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
  expect(JSON.stringify(chat.mock.calls[0][0])).toContain("Login problem");
  expect(events.filter(e => e.delta).map(e => e.delta)).toEqual(["First", " answer"]);
  expect(events.at(-1).message.details).toMatchObject({ sources: [{ label: "#42", href: "/issues/42" }], tokens: 13 });
});
it("rejects unauthorized log retrieval even if a model requests it", async () => {
  chat.mockResolvedValueOnce({ model: "terra", provider: "cliproxyapi", content: "", toolCalls: [{ id: "r", name: "search_logs", arguments: { source: "trace" } }] });
  expect((await POST(request({ messages: [{ role: "user", content: "show logs" }] }))).status).toBe(503);
  expect(execute).not.toHaveBeenCalled();
});
it("prevents tool loops from exceeding the server budget", async () => {
  chat.mockResolvedValue({ model: "terra", provider: "cliproxyapi", content: "", toolCalls: [{ id: "r", name: "list_statuses", arguments: {} }] });
  await POST(request({ messages: [{ role: "user", content: "statuses" }] }));
  expect(chat).toHaveBeenCalledTimes(5);
  expect(execute).toHaveBeenCalledTimes(4);
});
