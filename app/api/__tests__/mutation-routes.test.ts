import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearRateLimitState } from "@/src/lib/rate-limit";

const mockRequireRedmineClient = vi.fn();
const mockRequireCurrentUser = vi.fn();
const mockSyncSingleIssue = vi.fn();
const mockRunSyncJob = vi.fn();
const { mockFindUser, mockFindIssue, mockWrite, mockClientCall, mockCredentialFindUnique } = vi.hoisted(() => ({
  mockFindUser: vi.fn(),
  mockFindIssue: vi.fn(),
  mockWrite: vi.fn(),
  mockClientCall: vi.fn(),
  mockCredentialFindUnique: vi.fn(),
}));

vi.mock("@/src/lib/auth", () => ({
  requireRedmineClient: mockRequireRedmineClient,
  requireRedmineClientForUser: mockRequireRedmineClient,
  requireCurrentUser: mockRequireCurrentUser,
  getAuthenticatedUserId: vi.fn().mockResolvedValue("u1"),
}));

vi.mock("@/src/lib/db", () => ({
  prisma: {
    user: { findUnique: mockFindUser, findFirst: mockFindUser },
    issue: {
      findFirst: mockFindIssue,
      findUnique: mockFindIssue,
      aggregate: vi.fn().mockResolvedValue({ _max: { localIssueNumber: 0 } }),
      create: mockWrite,
      update: mockWrite,
      delete: mockWrite,
    },
    issueAttachment: { findMany: vi.fn().mockResolvedValue([]) },
    issueRelation: {
      findFirst: vi.fn().mockResolvedValue({ id: "relation-1" }),
      findMany: vi.fn().mockResolvedValue([]),
      delete: mockWrite,
    },
    timeEntry: {
      findFirst: vi.fn().mockResolvedValue({ issue: { redmineIssueId: 123 } }),
      create: mockWrite,
      deleteMany: mockWrite,
    },
    userRedmineCredential: { findUnique: mockCredentialFindUnique },
  },
}));

vi.mock("@/src/lib/sync", () => ({
  syncSingleIssue: mockSyncSingleIssue,
  runSyncJob: mockRunSyncJob,
}));

describe("API mutation routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearRateLimitState();
    mockFindUser.mockResolvedValue({ role: "USER" });
    mockRequireCurrentUser.mockResolvedValue({ id: "u1" });
    mockCredentialFindUnique.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const mutationCases = [
    ["create local issue", "POST", () => import("@/app/api/issues/local/route"), { subject: "New issue", allowedStatusesJson: [] }],
    ["update local issue", "PATCH", () => import("@/app/api/issues/local/[id]/route"), { subject: "Updated" }],
    ["delete local issue", "DELETE", () => import("@/app/api/issues/local/[id]/route")],
    ["log local time", "POST", () => import("@/app/api/issues/local/[id]/time/route"), { hours: 1 }],
    ["create Redmine issue", "POST", () => import("@/app/api/issues/route"), { subject: "New issue", projectId: 1 }],
    ["edit Redmine issue", "PUT", () => import("@/app/api/issues/[id]/edit/route"), { subject: "Updated" }],
    ["upload attachment", "POST", () => import("@/app/api/issues/[id]/attachments/route")],
    ["create relation", "POST", () => import("@/app/api/issues/[id]/relations/route"), { issueToId: 456, relationType: "relates" }],
    ["delete relation", "DELETE", () => import("@/app/api/issues/[id]/relations/[relationId]/route")],
    ["update time entry", "PATCH", () => import("@/app/api/time-entries/[id]/route"), { hours: 2 }],
    ["delete time entry", "DELETE", () => import("@/app/api/time-entries/[id]/route")],
    ["bulk update status", "POST", () => import("@/app/api/issues/bulk-status/route"), { issueIds: [123], statusId: 2 }],
    ["bulk edit issues", "POST", () => import("@/app/api/issues/bulk-update/route"), { issueIds: [123], priorityId: 2 }],
    ["refresh issue", "POST", () => import("@/app/api/issues/[id]/refresh/route")],
    ["manual sync", "POST", () => import("@/app/api/sync/manual-pull/route")],
  ] as const;

  const replayCases = [
    ["change status", "POST", () => import("@/app/api/issues/[id]/status/route"), { statusId: 2 }],
    ["assign issue", "POST", () => import("@/app/api/issues/[id]/assign/route"), { userId: 2 }],
    ["add comment", "POST", () => import("@/app/api/issues/[id]/comment/route"), { comment: "Queued comment" }],
    ["log Redmine time", "POST", () => import("@/app/api/issues/[id]/timelog/route"), { hours: 1, activityId: 9 }],
  ] as const;

  const scopeHeaders = {
    "x-converge-offline-account-id": "u1",
    "x-converge-offline-redmine-base-url": "https://redmine.example.com",
  };

  const cases = [
    ...mutationCases,
    ...replayCases,
    ...replayCases.map(([name, method, load, body]) => [`replay: ${name}`, method, load, body, scopeHeaders] as const),
  ].map(([name, method, load, body, headers]) => ({ name, method, load, body, headers }));

  const correlationRange = { start: "2026-06-20", end: "2026-06-20" };
  const apiKey = { "x-api-key": "test-key" };
  const otherCases = [
    { name: "create issue from Slack", method: "POST", load: () => import("@/app/api/slack/create-issue/route"), body: { messageText: "New issue" } },
    { name: "add GitHub link", method: "POST", load: () => import("@/app/api/issues/[id]/github-links/route"), body: { repositoryFullName: "org/repo", issueNumber: 42 } },
    { name: "delete GitHub link", method: "DELETE", load: () => import("@/app/api/issues/[id]/github-links/[linkId]/route") },
    { name: "apply correlated time", method: "POST", load: () => import("@/app/api/correlation/apply/route"), body: correlationRange },
    { name: "apply correlated time with an API key", method: "POST", load: () => import("@/app/api/external/correlation/route"), body: correlationRange, headers: apiKey },
    { name: "create a local ticket with an API key", method: "POST", load: () => import("@/app/api/external/tickets/route"), body: { subject: "New issue" }, headers: apiKey },
    { name: "update a local ticket with an API key", method: "PATCH", load: () => import("@/app/api/external/tickets/[id]/route"), body: { subject: "Updated" }, headers: apiKey },
    { name: "update a Redmine ticket with an API key", method: "PATCH", load: () => import("@/app/api/external/tickets/[id]/route"), body: { subject: "Updated" }, headers: apiKey },
    { name: "sync with an API key", method: "POST", load: () => import("@/app/api/external/sync/route"), headers: apiKey },
    { name: "run recurring ticket mutations", method: "POST", load: () => import("@/app/api/external/recurring-tickets/route"), headers: apiKey },
  ];

  async function invoke({ name, method, load, body, headers }: (typeof cases | typeof otherCases)[number]) {
    const route = await load();
    const handler = route[method as keyof typeof route] as (
      request: Request,
      context: { params: Promise<{ id: string; relationId: string; linkId: string }> },
    ) => Promise<Response>;

    const requestHeaders = new Headers(headers);
    if (body) requestHeaders.set("Content-Type", "application/json");

    const request = new Request("http://localhost", {
      method,
      headers: requestHeaders,
      body: body && JSON.stringify(body),
    });
    if (name === "upload attachment") {
      const form = new FormData();
      form.append("file", new File(["attachment"], "example.txt"));
      vi.spyOn(request, "formData").mockResolvedValue(form);
    }

    return handler(request, { params: Promise.resolve({ id: "123", relationId: "456", linkId: "link-1" }) });
  }

  function setupMutation(role: "VIEWER" | "USER" | "EDITOR" | "ADMIN", ownerId = "u1") {
    const user = { id: "u1", role };
    vi.stubEnv("EXTERNAL_API_KEYS", "test-key");
    mockFindUser.mockResolvedValue(user);
    mockRequireCurrentUser.mockResolvedValue(user);
    mockFindIssue.mockResolvedValue({ id: "local-issue", source: "local", userId: ownerId });
    mockCredentialFindUnique.mockResolvedValue({ baseUrl: "https://redmine.example.com", isActive: true });
    mockSyncSingleIssue.mockResolvedValue({ id: "local-issue", allowedStatusesJson: null, childrenJson: null });
    mockRunSyncJob.mockResolvedValue({ jobId: "j1" });
    mockWrite.mockResolvedValue({ id: "local-record" });
    mockRequireRedmineClient.mockResolvedValue({
      user,
      cred: { baseUrl: "https://redmine.example.com" },
      client: {
        createIssue: mockClientCall.mockResolvedValue({ id: 123, time_entry: { id: 999 }, token: "upload-token" }),
        updateIssue: mockClientCall,
        updateIssueStatus: mockClientCall,
        addComment: mockClientCall,
        addTimeEntry: mockClientCall,
        uploadFile: mockClientCall,
        addIssueAttachment: mockClientCall,
        createIssueRelation: mockClientCall,
        deleteIssueRelation: mockClientCall,
        updateTimeEntry: mockClientCall,
        deleteTimeEntry: mockClientCall,
        getIssue: vi.fn().mockResolvedValue({ issue: { allowed_statuses: [{ id: 2 }] } }),
      },
    });
  }

  it.each(cases)("denies a Viewer attempting to $name", async (testCase) => {
    setupMutation("VIEWER");

    const response = await invoke(testCase);

    expect(response.status).toBe(403);
    expect(mockFindIssue).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
    expect(mockRequireRedmineClient).not.toHaveBeenCalled();
    expect(mockClientCall).not.toHaveBeenCalled();
    expect(mockSyncSingleIssue).not.toHaveBeenCalled();
    expect(mockRunSyncJob).not.toHaveBeenCalled();
  });

  it.each(otherCases)("denies Viewer writes when attempting to $name", async (testCase) => {
    setupMutation("VIEWER");
    if (testCase.name === "update a Redmine ticket with an API key") {
      mockFindIssue.mockResolvedValue({ userId: "u1", source: "redmine", redmineIssueId: 123 });
    }

    const response = await invoke(testCase);

    expect(response.status).toBe(403);
    expect(mockWrite).not.toHaveBeenCalled();
    expect(mockRequireRedmineClient).not.toHaveBeenCalled();
    expect(mockClientCall).not.toHaveBeenCalled();
    expect(mockRunSyncJob).not.toHaveBeenCalled();
  });

  it.each(cases)("allows a User to $name", async (testCase) => {
    setupMutation("USER");

    const response = await invoke(testCase);

    const expectedStatus = ["create local issue", "log local time"].includes(testCase.name) ? 201 : 200;
    expect(response.status, await response.text()).toBe(expectedStatus);
  });

  it.each(["USER", "ADMIN"] as const)("denies a permitted %s who does not own the local issue", async (role) => {
    setupMutation(role, "another-user");

    for (const testCase of cases.filter(({ name }) =>
      ["update local issue", "delete local issue", "log local time"].includes(name)
    )) {
      expect((await invoke(testCase)).status).toBe(403);
    }
    expect(mockFindIssue).toHaveBeenCalledTimes(3);
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it("returns allowed statuses for an issue", async () => {
    const client = {
      getIssue: vi.fn().mockResolvedValue({
        issue: {
          allowed_statuses: [
            { id: 1, name: "New" },
            { id: 2, name: "In Progress" },
          ],
        },
      }),
    };

    mockRequireRedmineClient.mockResolvedValue({
      user: { id: "u1" },
      cred: { baseUrl: "https://redmine.example.com" },
      client,
    });

    const { GET } = await import("@/app/api/issues/[id]/status/route");
    const response = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ id: "123" }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.allowedStatusIds).toEqual([1, 2]);
  });

  it("rejects disallowed status transition", async () => {
    const client = {
      getIssue: vi.fn().mockResolvedValue({
        issue: {
          allowed_statuses: [{ id: 2, name: "In Progress" }],
        },
      }),
      updateIssueStatus: vi.fn(),
    };

    mockRequireRedmineClient.mockResolvedValue({
      user: { id: "u1" },
      cred: { baseUrl: "https://redmine.example.com" },
      client,
    });

    const { POST } = await import("@/app/api/issues/[id]/status/route");
    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ statusId: 5 }),
      }),
      { params: Promise.resolve({ id: "123" }) },
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toMatch(/not allowed/i);
  });

  it("bulk updates statuses and reports partial failures", async () => {
    const client = {
      getIssue: vi
        .fn()
        .mockResolvedValueOnce({ issue: { allowed_statuses: [{ id: 2 }] } })
        .mockResolvedValueOnce({ issue: { allowed_statuses: [{ id: 1 }] } }),
      updateIssueStatus: vi.fn().mockResolvedValue(undefined),
    };

    mockRequireRedmineClient.mockResolvedValue({
      user: { id: "u1" },
      cred: { baseUrl: "https://redmine.example.com" },
      client,
    });
    mockSyncSingleIssue.mockResolvedValue({ id: "i1" });

    const { POST } = await import("@/app/api/issues/bulk-status/route");
    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issueIds: [101, 102], statusId: 2 }),
      }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.updatedCount).toBe(1);
    expect(body.failedCount).toBe(1);
    expect(client.updateIssueStatus).toHaveBeenCalledWith(101, 2, undefined);
    expect(mockSyncSingleIssue).toHaveBeenCalledWith("u1", client, 101);
  });

  it("posts comment and syncs issue", async () => {
    const client = {
      addComment: vi.fn().mockResolvedValue(undefined),
    };

    mockRequireRedmineClient.mockResolvedValue({
      user: { id: "u1" },
      cred: { baseUrl: "https://redmine.example.com" },
      client,
    });
    mockSyncSingleIssue.mockResolvedValue({ id: "i1" });

    const { POST } = await import("@/app/api/issues/[id]/comment/route");
    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comment: "Looks good" }),
      }),
      { params: Promise.resolve({ id: "123" }) },
    );

    expect(response.status).toBe(200);
    expect(client.addComment).toHaveBeenCalledWith(123, "Looks good", undefined);
    expect(mockSyncSingleIssue).toHaveBeenCalled();
  });

  it("defers a queued comment when the current account has no Redmine credential", async () => {
    mockRequireCurrentUser.mockResolvedValue({ id: "u1" });
    mockCredentialFindUnique.mockResolvedValue(null);

    const { POST } = await import("@/app/api/issues/[id]/comment/route");
    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-converge-offline-account-id": "u1",
          "x-converge-offline-redmine-base-url": "https://redmine.example.com",
        },
        body: JSON.stringify({ comment: "From offline queue" }),
      }),
      { params: Promise.resolve({ id: "123" }) },
    );

    expect(response.status).toBe(409);
    expect(response.headers.get("x-converge-offline-scope-mismatch")).toBe("true");
    expect(mockRequireRedmineClient).not.toHaveBeenCalled();
  });

  it("adds timelog and triggers issue resync", async () => {
    const client = {
      addTimeEntry: vi.fn().mockResolvedValue({ time_entry: { id: 999 } }),
    };

    mockRequireRedmineClient.mockResolvedValue({
      user: { id: "u1" },
      cred: { baseUrl: "https://redmine.example.com" },
      client,
    });
    mockSyncSingleIssue.mockResolvedValue({ id: "local-issue-1" });

    const { POST } = await import("@/app/api/issues/[id]/timelog/route");
    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hours: 1.5,
          activityId: 9,
          comment: "Worked on API",
          spentOn: "2026-02-25",
        }),
      }),
      { params: Promise.resolve({ id: "123" }) },
    );

    expect(response.status).toBe(200);
    expect(client.addTimeEntry).toHaveBeenCalled();
    expect(mockSyncSingleIssue).toHaveBeenCalledWith("u1", client, 123);
  });

  it.each([
    ["comment", { comment: "Queued comment" }],
    ["timelog", { hours: 1, activityId: 9 }],
  ] as const)("acknowledges an accepted %s when the refresh fails", async (action, payload) => {
    const addComment = vi.fn().mockResolvedValue(undefined);
    const addTimeEntry = vi.fn().mockResolvedValue({ time_entry: { id: 999 } });
    mockRequireRedmineClient.mockResolvedValue({
      user: { id: "u1" },
      cred: { baseUrl: "https://redmine.example.com" },
      client: { addComment, addTimeEntry },
    });
    mockSyncSingleIssue.mockRejectedValueOnce(new Error("Refresh failed"));
    const { POST } = action === "comment"
      ? await import("@/app/api/issues/[id]/comment/route")
      : await import("@/app/api/issues/[id]/timelog/route");

    const response = await POST(new Request("http://localhost", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "stable-key" },
      body: JSON.stringify(payload),
    }), { params: Promise.resolve({ id: "123" }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(action === "comment"
      ? { ok: true, issue: null }
      : { ok: true, timeEntryId: 999 });
    if (action === "comment") {
      expect(addComment).toHaveBeenCalledExactlyOnceWith(123, "Queued comment", "stable-key");
    } else {
      expect(addTimeEntry).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ issueId: 123 }), "stable-key");
    }
  });

  it.each([
    ["ECONNREFUSED", 502, "true"],
    ["ENOTFOUND", 502, "true"],
    ["ETIMEDOUT", 504, null],
    ["429", 429, null],
    ["500", 500, null],
  ] as const)("tries an append only once and classifies Redmine failure %s", async (code, status, unsent) => {
    const { RedmineClient } = await import("@/src/lib/redmine");
    const client = new RedmineClient("https://redmine.example.com", "test-key");
    mockRequireRedmineClient.mockResolvedValue({
      user: { id: "u1" },
      cred: { baseUrl: client.baseUrl },
      client,
    });
    const fetchMock = vi.fn(async () => {
      if (/^\d+$/.test(code)) return new Response(null, { status: Number(code) });
      throw new TypeError("fetch failed", { cause: { code } });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { POST } = await import("@/app/api/issues/[id]/comment/route");
      const response = await POST(new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "stable-key" },
        body: JSON.stringify({ comment: "Queued comment" }),
      }), { params: Promise.resolve({ id: "123" }) });

      expect(response.status).toBe(status);
      expect(response.headers.get("x-converge-offline-replay-unsent")).toBe(unsent);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith("https://redmine.example.com/issues/123.json",
        expect.objectContaining({ headers: expect.objectContaining({ "Idempotency-Key": "stable-key" }) }));
      expect(mockSyncSingleIssue).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["different-account", "https://redmine.example.com"],
    ["u1", "https://different.example.com"],
  ])("rejects a queued comment for scope %s at %s", async (accountId, redmineBaseUrl) => {
    mockRequireCurrentUser.mockResolvedValue({ id: "u1" });
    mockCredentialFindUnique.mockResolvedValue({ baseUrl: "https://redmine.example.com", isActive: true });
    const { POST } = await import("@/app/api/issues/[id]/comment/route");
    const response = await POST(new Request("http://localhost", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-converge-offline-account-id": accountId,
        "x-converge-offline-redmine-base-url": redmineBaseUrl,
      },
      body: JSON.stringify({ comment: "Queued comment" }),
    }), { params: Promise.resolve({ id: "123" }) });

    expect(response.status).toBe(409);
    expect(response.headers.get("x-converge-offline-scope-mismatch")).toBe("true");
    expect(mockRequireRedmineClient).not.toHaveBeenCalled();
  });

  it("rate limits manual pull after three requests per minute", async () => {
    mockRequireCurrentUser.mockResolvedValue({ id: "u1" });
    mockRunSyncJob.mockResolvedValue({ jobId: "j1" });

    const { POST } = await import("@/app/api/sync/manual-pull/route");

    const first = await POST();
    const second = await POST();
    const third = await POST();
    const fourth = await POST();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(200);
    expect(fourth.status).toBe(429);
  });
});
