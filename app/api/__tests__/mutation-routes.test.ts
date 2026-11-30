import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearRateLimitState } from "@/src/lib/rate-limit";

const mockRequireRedmineClient = vi.fn();
const mockRequireCurrentUser = vi.fn();
const mockSyncSingleIssue = vi.fn();
const mockRunSyncJob = vi.fn();
const { mockCredentialFindUnique } = vi.hoisted(() => ({ mockCredentialFindUnique: vi.fn() }));

vi.mock("@/src/lib/auth", () => ({
  requireRedmineClient: mockRequireRedmineClient,
  requireCurrentUser: mockRequireCurrentUser,
}));

vi.mock("@/src/lib/db", () => ({
  prisma: { userRedmineCredential: { findUnique: mockCredentialFindUnique } },
}));

vi.mock("@/src/lib/sync", () => ({
  syncSingleIssue: mockSyncSingleIssue,
  runSyncJob: mockRunSyncJob,
}));

describe("API mutation routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearRateLimitState();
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
    expect(client.addComment).toHaveBeenCalledWith(123, "Looks good");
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
    ["other-user", "https://redmine.example.com"],
    ["u1", "https://other-redmine.example.com"],
  ])("blocks a queued comment scoped to %s at %s before writing", async (accountId, baseUrl) => {
    mockRequireCurrentUser.mockResolvedValue({ id: "u1" });
    mockCredentialFindUnique.mockResolvedValue({ baseUrl: "https://redmine.example.com", isActive: true });
    const { POST } = await import("@/app/api/issues/[id]/comment/route");
    const result = await POST(new Request("http://localhost", {
      method: "POST",
      headers: {
        "Idempotency-Key": "queued-key",
        "x-converge-offline-account-id": accountId,
        "x-converge-offline-redmine-base-url": baseUrl,
      },
      body: JSON.stringify({ comment: "Queued" }),
    }), { params: Promise.resolve({ id: "123" }) });

    expect(result.status).toBe(409);
    expect(result.headers.get("x-converge-offline-scope-mismatch")).toBe("true");
    expect(mockRequireRedmineClient).not.toHaveBeenCalled();
  });

  it.each([
    ["comment", "ECONNREFUSED", true],
    ["timelog", "ENOTFOUND", true],
    ["comment", "ETIMEDOUT", false],
    ["timelog", "503", false],
    ["comment", "post-write bookkeeping", false],
  ] as const)("classifies a queued %s failure at %s without reissuing the Redmine write", async (route, failure, neverReached) => {
    const baseUrl = "https://redmine.example.com";
    const { RedmineClient } = await import("@/src/lib/redmine");
    const client = new RedmineClient(baseUrl, "redmine-key");
    mockRequireCurrentUser.mockResolvedValue({ id: "u1" });
    mockCredentialFindUnique.mockResolvedValue({ baseUrl, isActive: true });
    mockRequireRedmineClient.mockResolvedValue({ user: { id: "u1" }, cred: { baseUrl }, client });

    const network = vi.fn();
    if (failure === "503") {
      network.mockResolvedValue(new Response(null, { status: 503 }));
    } else if (failure === "post-write bookkeeping") {
      network.mockResolvedValue(new Response(null, { status: 204 }));
      mockSyncSingleIssue.mockRejectedValueOnce(Object.assign(new Error("sync failed"), { code: "ENOTFOUND" }));
    } else {
      network.mockRejectedValue(new TypeError("fetch failed", { cause: { code: failure } }));
    }
    vi.stubGlobal("fetch", network);
    try {
      const { POST } = route === "comment"
        ? await import("@/app/api/issues/[id]/comment/route")
        : await import("@/app/api/issues/[id]/timelog/route");
      const result = await POST(new Request("http://localhost", {
        method: "POST",
        headers: {
          "Idempotency-Key": "queued-key",
          "x-converge-offline-account-id": "u1",
          "x-converge-offline-redmine-base-url": baseUrl,
        },
        body: JSON.stringify({ comment: "Queued", hours: 2, activityId: 31 }),
      }), { params: Promise.resolve({ id: "123" }) });

      expect(result.status).toBe(502);
      expect(result.headers.get("x-converge-offline-never-reached")).toBe(neverReached ? "true" : null);
      expect(network).toHaveBeenCalledTimes(1);
      expect(new Headers(network.mock.calls[0][1].headers).get("Idempotency-Key")).toBe("queued-key");
    } finally {
      vi.unstubAllGlobals();
    }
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
