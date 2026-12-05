import { beforeEach, describe, expect, it, vi } from "vitest";
import { RedmineError } from "@/src/lib/redmine";
import { clearRateLimitState } from "@/src/lib/rate-limit";

const mockRequireRedmineClient = vi.fn();
const mockRequireCurrentUser = vi.fn();
const mockSyncSingleIssue = vi.fn();
const mockRunSyncJob = vi.fn();
const { mockCredentialFindUnique } = vi.hoisted(() => ({ mockCredentialFindUnique: vi.fn() }));

// In-memory stand-in for the OfflineReplayKey table, with its primary key.
const { replayRows, offlineReplayKey } = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  const replayRows = new Map<string, Row>();
  const id = (row: Row) => JSON.stringify(
    ["userId", "redmineBaseUrl", "redmineIssueId", "action", "idempotencyKey"].map((field) => row[field]),
  );
  const offlineReplayKey = {
    create: async ({ data }: { data: Row }) => {
      if (replayRows.has(id(data))) throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      replayRows.set(id(data), { status: "pending", resultJson: null, ...data });
      return replayRows.get(id(data));
    },
    findUnique: async ({ where }: { where: { scope: Row } }) => replayRows.get(id(where.scope)) ?? null,
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const row = replayRows.get(id(where));
      if (!row || (where.status && row.status !== where.status)) return { count: 0 };
      replayRows.set(id(where), { ...row, ...data });
      return { count: 1 };
    },
    deleteMany: async ({ where }: { where: Row }) => {
      const row = replayRows.get(id(where));
      if (!row || (where.status && row.status !== where.status)) return { count: 0 };
      replayRows.delete(id(where));
      return { count: 1 };
    },
  };
  return { replayRows, offlineReplayKey };
});

vi.mock("@/src/lib/auth", () => ({
  requireRedmineClient: mockRequireRedmineClient,
  requireCurrentUser: mockRequireCurrentUser,
}));

vi.mock("@/src/lib/db", () => ({
  prisma: {
    issue: { findFirst: vi.fn().mockResolvedValue({ id: "local-issue" }) },
    userRedmineCredential: { findUnique: mockCredentialFindUnique },
    offlineReplayKey,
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
    replayRows.clear();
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

  describe.each([
    ["status", () => import("@/app/api/issues/[id]/status/route"), { statusId: 2 }],
    ["assign", () => import("@/app/api/issues/[id]/assign/route"), { userId: 2 }],
  ] as const)("%s write failures", (_action, load, body) => {
    it.each([
      ["refused", new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }), 502, "true"],
      ["DNS failure", new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }), 502, "true"],
      ["timeout", new TypeError("fetch failed", { cause: { code: "ETIMEDOUT" } }), 504, null],
      ["connect timeout", new TypeError("fetch failed", { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }), 504, null],
      ["abort", new DOMException("Aborted", "AbortError"), 504, null],
      ["Redmine rejection", new RedmineError(422, ""), 422, null],
    ] as const)("classifies a %s", async (_name, error, status, unsent) => {
      const write = vi.fn().mockRejectedValue(error);
      mockRequireRedmineClient.mockResolvedValue({
        user: { id: "u1" },
        cred: { baseUrl: "https://redmine.example.com" },
        client: {
          getIssue: vi.fn().mockResolvedValue({ issue: {} }),
          updateIssueStatus: write,
          updateIssue: write,
        },
      });

      const { POST } = await load();
      const response = await POST(new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify(body),
      }), { params: Promise.resolve({ id: "123" }) });

      expect(write).toHaveBeenCalledOnce();
      expect(response.status).toBe(status);
      expect(response.headers.get("x-converge-offline-replay-unsent")).toBe(unsent);
    });
  });

  it("reports a refused reassignment after the status has already changed", async () => {
    const updateIssueStatus = vi.fn().mockResolvedValue(undefined);
    const updateIssue = vi.fn().mockRejectedValue(new TypeError("fetch failed", {
      cause: { code: "ECONNREFUSED" },
    }));
    mockRequireRedmineClient.mockResolvedValue({
      user: { id: "u1" },
      cred: { baseUrl: "https://redmine.example.com" },
      client: {
        getIssue: vi.fn().mockResolvedValue({ issue: { author: { id: 2 } } }),
        getCurrentUser: vi.fn().mockResolvedValue({ id: 1 }),
        updateIssueStatus,
        updateIssue,
      },
    });

    const { POST } = await import("@/app/api/issues/[id]/status/route");
    const response = await POST(new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify({ statusId: 5 }),
    }), { params: Promise.resolve({ id: "123" }) });

    expect(updateIssueStatus).toHaveBeenCalledWith(123, 5, undefined);
    expect(updateIssue).toHaveBeenCalledWith(123, { assignedToId: 2 });
    expect(response.status).toBe(502);
    expect(response.headers.get("x-converge-offline-replay-unsent")).toBeNull();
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

  describe("offline replay keys", () => {
    const baseUrl = "https://redmine.example.com";

    async function post(
      action: "comment" | "timelog",
      { key = "stable-key", issue = "123", confirmed = false }: { key?: string; issue?: string; confirmed?: boolean } = {},
    ) {
      const { POST } = action === "comment"
        ? await import("@/app/api/issues/[id]/comment/route")
        : await import("@/app/api/issues/[id]/timelog/route");
      const headers: Record<string, string> = { "Content-Type": "application/json", "Idempotency-Key": key };
      if (confirmed) headers["x-converge-offline-replay-confirmed"] = "true";
      return POST(new Request("http://localhost", {
        method: "POST",
        headers,
        body: JSON.stringify(action === "comment" ? { comment: "Queued comment" } : { hours: 1, activityId: 9 }),
      }), { params: Promise.resolve({ id: issue }) });
    }

    function useClient(failures: unknown[] = [], credBaseUrl = baseUrl) {
      const write = vi.fn(async () => {
        const failure = failures.shift();
        if (failure) throw failure;
        return { time_entry: { id: 999 } };
      });
      mockRequireRedmineClient.mockResolvedValue({
        user: { id: "u1" },
        cred: { baseUrl: credBaseUrl },
        client: { addComment: write, addTimeEntry: write },
      });
      return write;
    }

    it.each(["comment", "timelog"] as const)(
      "returns the first result for a repeated %s without writing to Redmine again",
      async (action) => {
        const write = useClient();
        mockSyncSingleIssue.mockResolvedValue({ id: "i1" });

        const first = await post(action);
        const repeat = await post(action);
        const confirmedRepeat = await post(action, { confirmed: true });

        expect(first.status).toBe(200);
        expect(repeat.status).toBe(200);
        expect(await repeat.json()).toEqual(action === "comment"
          ? { ok: true, issue: null }
          : { ok: true, timeEntryId: 999 });
        expect(confirmedRepeat.status).toBe(200);
        expect(write).toHaveBeenCalledTimes(1);

        // The key is scoped to the issue, so the same key elsewhere is a new write.
        expect((await post(action, { issue: "124" })).status).toBe(200);
        expect(write).toHaveBeenCalledTimes(2);
      },
    );

    it.each([
      ["ECONNREFUSED", new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }), 502],
      ["ENOTFOUND", new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }), 502],
      ["a Redmine rejection", null, 422],
    ] as const)("releases the key after %s so a retry writes", async (_name, error, status) => {
      const { RedmineError } = await import("@/src/lib/redmine");
      const write = useClient([error ?? new RedmineError(422, "{}", ["Comment is invalid"])]);

      expect((await post("comment")).status).toBe(status);
      expect(replayRows.size).toBe(0);
      expect((await post("comment")).status).toBe(200);
      expect(write).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["ETIMEDOUT", new TypeError("fetch failed", { cause: { code: "ETIMEDOUT" } })],
      ["a Redmine 429", null],
      ["a Redmine 500", null],
    ] as const)("holds an uncertain write after %s until the user confirms a retry", async (name, error) => {
      const { RedmineError } = await import("@/src/lib/redmine");
      const write = useClient([error ?? new RedmineError(name.endsWith("429") ? 429 : 500, "")]);

      expect((await post("timelog")).status).not.toBe(200);
      const automatic = await post("timelog");
      expect(automatic.status).toBe(409);
      expect(automatic.headers.get("x-converge-offline-replay-unsent")).toBeNull();
      expect(write).toHaveBeenCalledTimes(1);

      expect((await post("timelog", { confirmed: true })).status).toBe(200);
      expect(write).toHaveBeenCalledTimes(2);
      expect((await post("timelog")).status).toBe(200);
      expect(write).toHaveBeenCalledTimes(2);
    });

    it("marks the limiter's own 429 as unsent and reserves nothing", async () => {
      const write = useClient();
      for (let i = 0; i < 20; i++) await post("comment", { key: `key-${i}` });

      const limited = await post("comment", { key: "limited" });
      expect(limited.status).toBe(429);
      expect(limited.headers.get("x-converge-offline-replay-unsent")).toBe("true");
      expect(replayRows.size).toBe(20);
      expect(write).toHaveBeenCalledTimes(20);
    });

    it.each(["comment", "timelog"] as const)(
      "finds the stored %s after the account is reconnected with a differently written server URL",
      async (action) => {
        const first = useClient();
        expect((await post(action)).status).toBe(200);

        // The scope check already treats these as the same server, so the replay key must too.
        const reconnected = useClient([], "https://Redmine.Example.com/");
        const repeat = await post(action);

        expect(repeat.status).toBe(200);
        expect(await repeat.json()).toEqual(action === "comment"
          ? { ok: true, issue: null }
          : { ok: true, timeEntryId: 999 });
        expect(first).toHaveBeenCalledTimes(1);
        expect(reconnected).not.toHaveBeenCalled();
      },
    );

    it("rejects an oversized key before writing", async () => {
      const write = useClient();
      const response = await post("comment", { key: "x".repeat(129) });
      expect(response.status).toBe(400);
      expect(write).not.toHaveBeenCalled();
      expect(replayRows.size).toBe(0);
    });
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
