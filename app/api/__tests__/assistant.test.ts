import { beforeEach, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn(), findMany: vi.fn(), create: vi.fn(), deleteMany: vi.fn(), count: vi.fn() }));
const telemetry = vi.hoisted(() => ({ trackSuccess: vi.fn(), trackFailure: vi.fn() }));
const transaction = vi.hoisted(() => vi.fn());
const issue = vi.hoisted(() => ({ findFirst: vi.fn(), findMany: vi.fn() }));
const execute = vi.hoisted(() => vi.fn());
const chat = vi.hoisted(() => vi.fn());
vi.mock("@/src/lib/db", () => ({ prisma: { issue, aiChatMessage: db, $transaction: transaction } }));
vi.mock("@/src/lib/auth", () => ({
  requireCurrentUser: async () => ({ id: "me", role: "USER" }),
  requireRedmineClientForUser: async () => ({ client: { baseUrl: "https://example.test" } })
}));
vi.mock("@/src/lib/rbac", () => ({ hasPermission: async () => false }));
vi.mock("@/src/lib/llm-provider", () => ({ getLLMProviderManager: () => ({ chat, getProvider: () => "cliproxyapi" }) }));
vi.mock("@/src/lib/ai-tools", async (original) => ({ ...await original<typeof import("@/src/lib/ai-tools")>(), executeTool: execute }));
vi.mock("@/src/lib/telemetry", async (original) => ({ ...await original<typeof import("@/src/lib/telemetry")>(), ...telemetry }));
import { clearRateLimitState } from "@/src/lib/rate-limit";
import { POST as decide } from "../chat/execute-tools/route";
import { GET, POST, DELETE } from "../chat/route";

const request = (body: object) => new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify(body) });
const call = { name: "add_comment", id: "c", arguments: { issue_id: "42", comment: "approved" } };
beforeEach(() => {
  vi.clearAllMocks();
  clearRateLimitState();
  db.count.mockResolvedValue(0);
  transaction.mockImplementation(write => write({ aiChatMessage: db }));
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

it("does not recreate a conversation deleted during generation", async () => {
  chat.mockImplementationOnce(async () => {
    db.findFirst.mockResolvedValue(null);
    return { model: "terra", provider: "cliproxyapi", content: "late" };
  });
  const response = await POST(request({ messages: [{ role: "user", content: "delete me" }] }));
  expect(response.status).toBe(409);
  expect(db.create).toHaveBeenCalledTimes(1);
});

it("keeps each result valid, linked and budgeted even with a large first lookup", async () => {
  const tools = ["11", "12"].map(id => ({ id, name: "get_issue", arguments: { issue_id: id } }));
  chat.mockResolvedValueOnce({ model: "terra", provider: "cliproxyapi", toolCalls: tools, content: "" })
    .mockResolvedValueOnce({ model: "terra", provider: "cliproxyapi", content: "done" });
  execute.mockResolvedValueOnce({ success: true, result: { issueId: 11, subject: "first", description: "x".repeat(9000) } })
    .mockResolvedValueOnce({ success: true, result: { issueId: 12, subject: "second" } });
  await POST(request({ messages: [{ role: "user", content: "compare" }] }));
  const messages = chat.mock.calls[1][0];
  expect(messages.filter((m: {role: string}) => m.role === "user")).toEqual([{role: "user", content: "compare"}]);
  expect(messages.at(-3).tool_calls.map((t: {id: string}) => t.id)).toEqual(["11", "12"]);
  expect(messages.at(-2)).toMatchObject({role: "tool", tool_call_id: "11"});
  expect(JSON.parse(messages.at(-2).content)).toMatchObject({ truncated: true, result: { issueId: 11 } });
  expect(messages.at(-1)).toMatchObject({role: "tool", tool_call_id: "12"});
  expect(JSON.parse(messages.at(-1).content).result.subject).toBe("second");
  expect(messages.at(-2).content.length + messages.at(-1).content.length).toBeLessThanOrEqual(7000);
});

it("identifies each result of a partially failed batch", async () => {
  const actions = [42, 43].map(id => ({ ...call, id: String(id), ticket: { label: "#" + id }, arguments: { ...call.arguments, issue_id: String(id) } }));
  db.findFirst.mockResolvedValue({ id: "p", actionState: "pending", chatDetails: { actions, server: "https://example.test" }, expiresAt: new Date(Date.now()+60000) });
  db.updateMany.mockResolvedValue({ count: 1 });
  execute.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
  const { message } = await (await decide(request({ id: "p", decision: "confirm" }))).json();
  expect(message.actionState).toBe("partial");
  expect(message.details.activity).toMatchObject([
    { id: "42", ticket: "#42", success: true }, { id: "43", ticket: "#43", success: false }
  ]);
});

it("shows an interrupted execution as unknown without reclaiming it", async () => {
  db.findMany.mockResolvedValue([{ id: "p", actionState: "executing", expiresAt: new Date(Date.now()-1000) }]);
  const response = await GET(new Request("http://localhost/api/chat?thread=t"));
  expect((await response.json()).messages[0].actionState).toBe("unknown");
  expect(execute).not.toHaveBeenCalled();
});

it("distinguishes expired approvals from an uncertain write", async () => {
  db.findFirst.mockResolvedValue({ id: "p", actionState: "pending", expiresAt: new Date(0) });
  const response = await decide(request({ id: "p", decision: "confirm" }));
  expect(response.status).toBe(409);
  expect((await response.json()).message.actionState).toBe("expired");
  expect(execute).not.toHaveBeenCalled();
});

it("includes the exact ticket ahead of six newer prefix matches", async () => {
  issue.findFirst.mockResolvedValue({ redmineIssueId: 123, subject: "Exact" });
  issue.findMany.mockResolvedValue(Array.from({ length: 6 }, (_, i) => ({ redmineIssueId: 1230 + i })));
  const response = await GET(new Request("http://localhost/api/chat?tickets=123"));
  const { tickets } = await response.json();
  expect(issue.findFirst.mock.calls[0][0].where).toEqual({ userId: "me", redmineIssueId: 123 });
  expect(tickets).toHaveLength(6);
  expect(tickets[0].redmineIssueId).toBe(123);
});

it("rechecks the parent after a commit-time serialization conflict without rerunning inference", async () => {
  chat.mockResolvedValueOnce({ model: "terra", provider: "cliproxyapi", content: "reply" });
  transaction.mockRejectedValueOnce({ cause: { kind: "TransactionWriteConflict" } });
  const response = await POST(request({ messages: [{ role: "user", content: "question" }] }));
  expect(response.status).toBe(200);
  expect(transaction).toHaveBeenCalledTimes(2);
  expect(chat).toHaveBeenCalledTimes(1);
  expect(db.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ id: "m", userId: "me", issueId: null }),
  }));
});

const row = (id: string, role: string, content: string, extra: object = {}) =>
  ({ id, role, content, createdAt: new Date(), chatDetails: null, expiresAt: null, actionState: null, provider: null, ...extra });

it("returns a failed lookup to the model instead of failing the whole chat", async () => {
  chat.mockResolvedValueOnce({ model: "terra", provider: "cliproxyapi", content: "", toolCalls: [{ id: "t", name: "get_time_summary", arguments: { start: "last monday" } }] })
    .mockResolvedValueOnce({ model: "terra", provider: "cliproxyapi", content: "Use YYYY-MM-DD dates." });
  const response = await POST(request({ messages: [{ role: "user", content: "hours last week" }] }));
  expect(response.status).toBe(200);
  expect(chat.mock.calls[1][0].at(-1)).toMatchObject({ role: "tool", tool_call_id: "t", content: expect.stringContaining("Lookup failed") });
  expect(db.create.mock.calls.at(-1)?.[0].data.chatDetails.activity).toEqual([{ name: "get_time_summary", success: false }]);
});

it("refuses to delete a conversation while a confirmed change is still running", async () => {
  db.count.mockResolvedValue(1);
  const response = await DELETE(new Request("http://localhost/api/chat?thread=t", { method: "DELETE" }));
  expect(response.status).toBe(409);
  expect(db.count.mock.calls[0][0].where).toMatchObject({ threadId: "t", userId: "me", actionState: "executing", expiresAt: { gt: expect.any(Date) } });
  expect(db.deleteMany).not.toHaveBeenCalled();
});

it("regenerates the latest answer from the saved question without saving it twice", async () => {
  db.findMany.mockResolvedValue([row("a", "assistant", "first answer"), row("q", "user", "question")]);
  chat.mockResolvedValueOnce({ model: "terra", provider: "cliproxyapi", content: "second answer" });
  const response = await POST(request({ thread: "t", regenerate: true, messages: [{ role: "user", content: "question" }] }));
  expect(response.status).toBe(200);
  expect(db.create).toHaveBeenCalledTimes(1);
  expect(db.create.mock.calls[0][0].data).toMatchObject({ role: "assistant", content: "second answer" });
  expect(db.deleteMany.mock.calls[0][0].where).toMatchObject({ id: "a", threadId: "t", actionState: null });
  const sent = chat.mock.calls[0][0];
  expect(sent.filter((m: { content: string }) => m.content.includes("question"))).toHaveLength(1);
  expect(JSON.stringify(sent)).not.toContain("first answer");
});

it("reuses a saved question whose answer never arrived", async () => {
  db.findMany.mockResolvedValue([row("q", "user", "question")]);
  chat.mockResolvedValueOnce({ model: "terra", provider: "cliproxyapi", content: "answer" });
  expect((await POST(request({ thread: "t", messages: [{ role: "user", content: "question" }] }))).status).toBe(200);
  expect(db.create).toHaveBeenCalledTimes(1);
  expect(db.create.mock.calls[0][0].data.role).toBe("assistant");
  expect(chat.mock.calls[0][0].filter((m: { role: string }) => m.role === "user")).toHaveLength(1);
});

it("refuses to regenerate anything but the latest plain answer", async () => {
  db.findMany.mockResolvedValue([row("a", "assistant", "proposal", { actionState: "succeeded" }), row("q", "user", "question")]);
  const response = await POST(request({ thread: "t", regenerate: true, messages: [{ role: "user", content: "question" }] }));
  expect(response.status).toBe(409);
  expect(chat).not.toHaveBeenCalled();
  expect(db.create).not.toHaveBeenCalled();
});

it("reports provider failures with their real cause", async () => {
  chat.mockRejectedValueOnce(new Error("upstream 502"));
  expect((await POST(request({ messages: [{ role: "user", content: "hi" }] }))).status).toBe(503);
  expect(telemetry.trackFailure).toHaveBeenCalledWith(expect.objectContaining({
    event: "chat.llm_completion.failed", error: expect.objectContaining({ message: "upstream 502" }),
  }));
});

it("reports unexpected chat failures with their real cause", async () => {
  db.findMany.mockRejectedValueOnce(new Error("database down"));
  expect((await GET(new Request("http://localhost/api/chat?thread=t"))).status).toBe(500);
  expect(telemetry.trackFailure).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ message: "database down" }) }));
});

it("records telemetry for confirmed changes and their failures", async () => {
  db.updateMany.mockResolvedValue({ count: 1 });
  expect((await decide(request({ id: "p", decision: "confirm" }))).status).toBe(200);
  expect(telemetry.trackSuccess).toHaveBeenCalledWith(expect.objectContaining({
    event: "chat.actions.decide.succeeded", metricTags: { decision: "confirm", outcome: "succeeded" }, durationMs: expect.any(Number),
  }));
  db.update.mockRejectedValueOnce(new Error("record gone"));
  expect((await decide(request({ id: "p", decision: "confirm" }))).status).toBe(500);
  expect(telemetry.trackFailure).toHaveBeenCalledWith(expect.objectContaining({
    event: "chat.actions.decide.failed", error: expect.objectContaining({ message: "record gone" }),
  }));
});

it("rate-limits approval decisions", async () => {
  for (let i = 0; i < 20; i++) expect((await decide(request({ id: "p" }))).status).toBe(400);
  expect((await decide(request({ id: "p" }))).status).toBe(429);
});

it("rejects a malformed conversation ID", async () => {
  expect((await POST(request({ thread: 5, messages: [{ role: "user", content: "hi" }] }))).status).toBe(404);
  expect(chat).not.toHaveBeenCalled();
});
