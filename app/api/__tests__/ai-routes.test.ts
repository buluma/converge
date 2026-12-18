import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireCurrentUser = vi.fn();
const mockRequireRedmineClientForUser = vi.fn();
const mockPrisma: Record<string, Record<string, ReturnType<typeof vi.fn>>> = {
  issue: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  user: { findUnique: vi.fn() },
  webLog: { create: vi.fn() },
  aiSummary: { findFirst: vi.fn(), upsert: vi.fn(), create: vi.fn(), update: vi.fn() },
  aiChatMessage: { findFirst: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn(), create: vi.fn() },
  syncJob: { count: vi.fn() },
  mbuLog: { count: vi.fn() },
};
const mockGetLLMProviderManager = vi.fn();
const mockEnv = {
  enableAiFeatures: true,
  aiSummarizeEnabled: true,
  aiCategorizeEnabled: true,
  aiSearchEnabled: true,
};

vi.mock("@/src/lib/auth", () => ({
  requireCurrentUser: mockRequireCurrentUser,
  requireRedmineClientForUser: mockRequireRedmineClientForUser,
}));

vi.mock("@/src/lib/db", () => ({
  prisma: { ...mockPrisma, $transaction: (write: (tx: unknown) => unknown) => write(mockPrisma) },
}));

vi.mock("@/src/lib/llm-provider", () => ({
  getLLMProviderManager: mockGetLLMProviderManager,
}));

vi.mock("@/src/lib/env", () => ({
  env: mockEnv,
}));

vi.mock("@/src/lib/attachment-ai", () => ({
  extractAttachmentSnippetsForAi: vi.fn().mockResolvedValue(new Map()),
}));

vi.mock("@/src/lib/ai-tools", () => ({
  toolDefinitions: [],
  requiresConfirmation: vi.fn(),
  executeTool: vi.fn(),
  summarizeToolCall: vi.fn(),
}));

vi.mock("@/src/lib/http", () => ({
  jsonError: (message: string, status: number) =>
    new Response(JSON.stringify({ error: message }), { status }),
}));

const syncedIssue = {
  id: "issue_1",
  redmineIssueId: 123,
  subject: "Test Issue",
  description: "Test description",
  projectName: "Test Project",
  tracker: "Bug",
  priority: "Normal",
  statusId: 1,
  statusName: "New",
  assignedToName: "John Doe",
  dueDate: null,
  doneRatio: 0,
  lastActivityAt: new Date(),
  updatedOnRemote: new Date(),
  journals: [],
  timeEntries: [],
  attachments: [],
};

function mockLLMReply(provider: string, model = "gpt-test-model") {
  mockGetLLMProviderManager.mockReturnValue({
    getProvider: () => provider,
    chat: vi.fn().mockResolvedValue({ content: "{}", model, provider, done: true, metrics: {} }),
  });
}

describe("AI summarize route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("POST /api/ai/summarize", () => {
    it("returns 403 when AI summarization is disabled", async () => {
      mockEnv.aiSummarizeEnabled = false;
      const { POST } = await import("@/app/api/ai/summarize/route");
      const request = new Request("http://localhost/api/ai/summarize", {
        method: "POST",
        body: JSON.stringify({ issueId: "123" }),
      });
      const response = await POST(request);
      expect(response.status).toBe(403);
    });

    it("returns 401 when user is unauthorized", async () => {
      mockEnv.aiSummarizeEnabled = true;
      mockRequireCurrentUser.mockRejectedValue(new Error("Unauthorized"));

      const { POST } = await import("@/app/api/ai/summarize/route");
      const request = new Request("http://localhost/api/ai/summarize", {
        method: "POST",
        body: JSON.stringify({ issueId: "123" }),
      });
      const response = await POST(request);
      expect(response.status).toBe(401);
    });

    it("returns 400 when issueId is missing", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });

      const { POST } = await import("@/app/api/ai/summarize/route");
      const request = new Request("http://localhost/api/ai/summarize", {
        method: "POST",
        body: JSON.stringify({}),
      });
      const response = await POST(request);
      expect(response.status).toBe(400);
    });

    it("returns 404 when issue not found", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
      mockPrisma.issue.findFirst.mockResolvedValue(null);

      const { POST } = await import("@/app/api/ai/summarize/route");
      const request = new Request("http://localhost/api/ai/summarize", {
        method: "POST",
        body: JSON.stringify({ issueId: "nonexistent" }),
      });
      const response = await POST(request);
      expect(response.status).toBe(404);
    });
  });

  describe("POST /api/ai/summarize provider persistence", () => {
    beforeEach(() => {
      mockEnv.aiSummarizeEnabled = true;
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
      mockRequireRedmineClientForUser.mockRejectedValue(new Error("No Redmine connection"));
      mockPrisma.issue.findFirst.mockResolvedValue(syncedIssue);
    });

    it("stores the provider that answered on a new summary", async () => {
      mockLLMReply("cliproxyapi");
      mockPrisma.aiSummary.findFirst.mockResolvedValue(null);

      const { POST } = await import("@/app/api/ai/summarize/route");
      const response = await POST(new Request("http://localhost/api/ai/summarize", {
        method: "POST",
        body: JSON.stringify({ issueId: "issue_1" }),
      }));

      expect(response.status).toBe(200);
      expect(mockPrisma.aiSummary.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ model: "gpt-test-model", provider: "cliproxyapi" }),
      });
    });

    it("replaces the provider when an existing summary is regenerated", async () => {
      mockLLMReply("ollama", "llama-test-model");
      mockPrisma.aiSummary.findFirst.mockResolvedValue({ id: "summary_1" });

      const { POST } = await import("@/app/api/ai/summarize/route");
      const response = await POST(new Request("http://localhost/api/ai/summarize", {
        method: "POST",
        body: JSON.stringify({ issueId: "issue_1" }),
      }));

      expect(response.status).toBe(200);
      expect(mockPrisma.aiSummary.update).toHaveBeenCalledWith({
        where: { id: "summary_1" },
        data: expect.objectContaining({ model: "llama-test-model", provider: "ollama" }),
      });
    });

    it("reports the stored provider when serving a cached summary", async () => {
      mockGetLLMProviderManager.mockReturnValue({
        chat: vi.fn().mockRejectedValue(new Error("provider down")),
      });
      mockPrisma.aiSummary.findFirst.mockResolvedValue({
        summary: "{}",
        model: "gpt-test-model",
        provider: "cliproxyapi",
        updatedAt: new Date(),
      });

      const { POST } = await import("@/app/api/ai/summarize/route");
      const response = await POST(new Request("http://localhost/api/ai/summarize", {
        method: "POST",
        body: JSON.stringify({ issueId: "issue_1" }),
      }));

      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.cached).toBe(true);
      expect(body.provider).toBe("cliproxyapi");
    });
  });

  describe("GET /api/ai/summarize", () => {
    it("returns 400 when issueId param is missing", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });

      const { GET } = await import("@/app/api/ai/summarize/route");
      const request = new Request("http://localhost/api/ai/summarize");
      const response = await GET(request);
      expect(response.status).toBe(400);
    });

    it("returns null summary when no summary exists", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
      mockPrisma.issue.findFirst.mockResolvedValue({ id: "issue_1" });
      mockPrisma.aiSummary.findFirst.mockResolvedValue(null);

      const { GET } = await import("@/app/api/ai/summarize/route");
      const request = new Request("http://localhost/api/ai/summarize?issueId=123");
      const response = await GET(request);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.summary).toBeNull();
    });
  });
});

describe("AI summarize-stale route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stores the provider on each bulk summary", async () => {
    mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
    mockRequireRedmineClientForUser.mockResolvedValue({ client: {} });
    mockPrisma.issue.findMany.mockResolvedValue([syncedIssue]);
    mockLLMReply("cliproxyapi");

    const { POST } = await import("@/app/api/ai/summarize-stale/route");
    const response = await POST(new Request("http://localhost/api/ai/summarize-stale", {
      method: "POST",
      body: JSON.stringify({}),
    }));

    expect(response.status).toBe(200);
    expect(mockPrisma.aiSummary.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ model: "gpt-test-model", provider: "cliproxyapi" }),
    });
  });
});

describe("AI categorize route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("POST /api/ai/categorize", () => {
    it("returns 403 when AI categorization is disabled", async () => {
      mockEnv.aiCategorizeEnabled = false;
      const { POST } = await import("@/app/api/ai/categorize/route");
      const request = new Request("http://localhost/api/ai/categorize", {
        method: "POST",
        body: JSON.stringify({ issueId: "123" }),
      });
      const response = await POST(request);
      expect(response.status).toBe(403);
    });

    it("returns 400 when issueId is missing", async () => {
      mockEnv.aiCategorizeEnabled = true;
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });

      const { POST } = await import("@/app/api/ai/categorize/route");
      const request = new Request("http://localhost/api/ai/categorize", {
        method: "POST",
        body: JSON.stringify({}),
      });
      const response = await POST(request);
      expect(response.status).toBe(400);
    });

    it("returns 404 when issue not found", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
      mockPrisma.issue.findFirst.mockResolvedValue(null);

      const { POST } = await import("@/app/api/ai/categorize/route");
      const request = new Request("http://localhost/api/ai/categorize", {
        method: "POST",
        body: JSON.stringify({ issueId: "nonexistent" }),
      });
      const response = await POST(request);
      expect(response.status).toBe(404);
    });

    it("returns raw response when LLM response cannot be parsed as JSON", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
      mockPrisma.issue.findFirst.mockResolvedValue({
        id: "issue_1",
        redmineIssueId: 123,
        subject: "Test Issue",
        description: "Test description",
        projectName: "Test Project",
        tracker: "Bug",
        priority: "Normal",
        statusId: 1,
        statusName: "New",
        assignedToName: "John Doe",
        dueDate: null,
        doneRatio: 0,
        lastActivityAt: new Date(),
        updatedOnRemote: new Date(),
      });
      mockGetLLMProviderManager.mockReturnValue({
        chat: vi.fn().mockResolvedValue({
          content: "This is not valid JSON",
          model: "test-model",
          provider: "test",
          metrics: {},
        }),
      });

      const { POST } = await import("@/app/api/ai/categorize/route");
      const request = new Request("http://localhost/api/ai/categorize", {
        method: "POST",
        body: JSON.stringify({ issueId: "issue_1" }),
      });
      const response = await POST(request);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.rawResponse).toBe(true);
    });
  });
});

describe("AI chat route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("POST /api/ai/chat", () => {
    it("returns 403 when AI features are disabled", async () => {
      mockEnv.enableAiFeatures = false;
      const { POST } = await import("@/app/api/ai/chat/route");
      const request = new Request("http://localhost/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({ redmineIssueId: 123, messages: [] }),
      });
      const response = await POST(request);
      expect(response.status).toBe(403);
    });

    it("returns 401 when user is unauthorized", async () => {
      mockEnv.enableAiFeatures = true;
      mockRequireCurrentUser.mockRejectedValue(new Error("Unauthorized"));

      const { POST } = await import("@/app/api/ai/chat/route");
      const request = new Request("http://localhost/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({ redmineIssueId: 123, messages: [] }),
      });
      const response = await POST(request);
      expect(response.status).toBe(401);
    });

    it("returns 400 when redmineIssueId is invalid", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });

      const { POST } = await import("@/app/api/ai/chat/route");
      const request = new Request("http://localhost/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({ redmineIssueId: "invalid", messages: [{ role: "user", content: "Hi" }] }),
      });
      const response = await POST(request);
      expect(response.status).toBe(400);
    });

    it("returns 400 when messages array is empty", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });

      const { POST } = await import("@/app/api/ai/chat/route");
      const request = new Request("http://localhost/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({ redmineIssueId: 123, messages: [] }),
      });
      const response = await POST(request);
      expect(response.status).toBe(400);
    });

    it("returns 404 when issue not found", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
      mockPrisma.issue.findFirst.mockResolvedValue(null);

      const { POST } = await import("@/app/api/ai/chat/route");
      const request = new Request("http://localhost/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({ redmineIssueId: 123, messages: [{ role: "user", content: "Hi" }] }),
      });
      const response = await POST(request);
      expect(response.status).toBe(404);
    });
  });

  describe("POST /api/ai/chat provider persistence", () => {
    it("stores the provider on the assistant reply only", async () => {
      mockEnv.enableAiFeatures = true;
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
      mockRequireRedmineClientForUser.mockRejectedValue(new Error("No Redmine connection"));
      mockPrisma.issue.findFirst.mockResolvedValue(syncedIssue);
      mockPrisma.user.findUnique.mockResolvedValue({ id: "user_1" });
      mockLLMReply("cliproxyapi");

      const { POST } = await import("@/app/api/ai/chat/route");
      const response = await POST(new Request("http://localhost/api/ai/chat", {
        method: "POST",
        body: JSON.stringify({ redmineIssueId: 123, messages: [{ role: "user", content: "Hi" }] }),
      }));

      expect(response.status).toBe(200);
      expect(mockPrisma.aiChatMessage.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ role: "assistant", model: "gpt-test-model", provider: "cliproxyapi" }),
      });
      expect(mockPrisma.aiChatMessage.create).toHaveBeenCalledWith({
        data: expect.not.objectContaining({ provider: expect.anything() }),
      });
    });
  });

  describe("GET /api/ai/chat", () => {
    it("returns 400 when redmineIssueId param is missing", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });

      const { GET } = await import("@/app/api/ai/chat/route");
      const request = new Request("http://localhost/api/ai/chat");
      const response = await GET(request);
      expect(response.status).toBe(400);
    });

    it("returns 404 when issue not found", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
      mockPrisma.issue.findFirst.mockResolvedValue(null);

      const { GET } = await import("@/app/api/ai/chat/route");
      const request = new Request("http://localhost/api/ai/chat?redmineIssueId=123");
      const response = await GET(request);
      expect(response.status).toBe(404);
    });
  });

  describe("DELETE /api/ai/chat", () => {
    it("returns 400 when redmineIssueId param is missing", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });

      const { DELETE } = await import("@/app/api/ai/chat/route");
      const request = new Request("http://localhost/api/ai/chat", { method: "DELETE" });
      const response = await DELETE(request);
      expect(response.status).toBe(400);
    });

    it("returns 404 when issue not found", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
      mockPrisma.issue.findFirst.mockResolvedValue(null);

      const { DELETE } = await import("@/app/api/ai/chat/route");
      const request = new Request("http://localhost/api/ai/chat?redmineIssueId=123", {
        method: "DELETE",
      });
      const response = await DELETE(request);
      expect(response.status).toBe(404);
    });

    it("clears chat history successfully", async () => {
      mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
      mockPrisma.issue.findFirst.mockResolvedValue({ id: "issue_1" });
      mockPrisma.aiChatMessage.deleteMany.mockResolvedValue({ count: 5 });

      const { DELETE } = await import("@/app/api/ai/chat/route");
      const request = new Request("http://localhost/api/ai/chat?redmineIssueId=123", {
        method: "DELETE",
      });
      const response = await DELETE(request);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.ok).toBe(true);
    });
  });
});

describe("general chat route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stores the provider on the assistant reply", async () => {
    mockRequireCurrentUser.mockResolvedValue({ id: "user_1" });
    mockPrisma.aiChatMessage.findFirst.mockResolvedValue({ id: "message" });
    mockPrisma.aiChatMessage.create.mockImplementation(async ({ data }) => ({ id: "message", ...data }));
    mockLLMReply("cliproxyapi");

    const { POST } = await import("@/app/api/chat/route");
    const response = await POST(new Request("http://localhost/api/chat", {
      method: "POST",
      body: JSON.stringify({ messages: [{ role: "user", content: "Hi" }] }),
    }));

    expect(response.status).toBe(200);
    expect(mockPrisma.aiChatMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ role: "assistant", model: "gpt-test-model", provider: "cliproxyapi" }),
    });
  });
});
