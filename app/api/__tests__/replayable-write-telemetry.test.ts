import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearRateLimitState } from "@/src/lib/rate-limit";

// Pins the telemetry the offline-replayable write routes emit, so dashboards
// and alerts keyed on these event and metric names keep working.

const { calls, replayRows, mockRequireRedmineClient, mockSyncSingleIssue } = vi.hoisted(() => {
  const replayRows = new Map<string, Record<string, unknown>>();
  return {
    calls: [] as string[],
    replayRows,
    mockRequireRedmineClient: vi.fn(),
    mockSyncSingleIssue: vi.fn(),
  };
});

vi.mock("@/src/lib/telemetry", () => ({
  trackInfo: (event: string) => calls.push(`info ${event}`),
  trackSuccess: (o: { event: string; metricName?: string; durationMetricName?: string }) =>
    calls.push(`success ${o.event} ${o.metricName} ${o.durationMetricName}`),
  trackFailure: (o: { event: string; metricName?: string; durationMetricName?: string; metricTags?: Record<string, string> }) =>
    calls.push(`failure ${o.event} ${o.metricName} ${o.durationMetricName} ${JSON.stringify(o.metricTags ?? null)}`),
}));

vi.mock("@/src/lib/auth", () => ({
  requireRedmineClient: mockRequireRedmineClient,
  requireCurrentUser: vi.fn(),
}));

vi.mock("@/src/lib/sync", () => ({ syncSingleIssue: mockSyncSingleIssue }));

vi.mock("@/src/lib/db", () => {
  const id = (row: Record<string, unknown>) => JSON.stringify(
    ["userId", "redmineBaseUrl", "redmineIssueId", "action", "idempotencyKey"].map((field) => row[field]),
  );
  return {
    prisma: {
      offlineReplayKey: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          if (replayRows.has(id(data))) throw Object.assign(new Error("duplicate"), { code: "P2002" });
          replayRows.set(id(data), { status: "pending", resultJson: null, ...data });
        },
        findUnique: async ({ where }: { where: { scope: Record<string, unknown> } }) => replayRows.get(id(where.scope)) ?? null,
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          const row = replayRows.get(id(where));
          if (row) replayRows.set(id(where), { ...row, ...data });
          return { count: row ? 1 : 0 };
        },
        deleteMany: async ({ where }: { where: Record<string, unknown> }) => ({ count: replayRows.delete(id(where)) ? 1 : 0 }),
      },
    },
  };
});

const routes = {
  comment: { load: () => import("@/app/api/issues/[id]/comment/route"), body: { comment: "Queued" } },
  timelog: { load: () => import("@/app/api/issues/[id]/timelog/route"), body: { hours: 1, activityId: 9 } },
} as const;

async function post(action: keyof typeof routes, key?: string) {
  const { POST } = await routes[action].load();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers["Idempotency-Key"] = key;
  return POST(new Request("http://localhost", {
    method: "POST",
    headers,
    body: JSON.stringify(routes[action].body),
  }), { params: Promise.resolve({ id: "123" }) });
}

function useClient(write: () => Promise<unknown>) {
  mockRequireRedmineClient.mockResolvedValue({
    user: { id: "u1" },
    cred: { baseUrl: "https://redmine.example.com" },
    client: { addComment: write, addTimeEntry: write },
  });
}

const names = {
  comment: { event: "issue.comment.post", metric: "issue_comment_post", refresh: "issue.comment.refresh.failed" },
  timelog: { event: "issue.timelog.add", metric: "issue_timelog_add", refresh: "issue.timelog.refresh.failed" },
} as const;

describe.each(["comment", "timelog"] as const)("%s route telemetry", (action) => {
  const { event, metric, refresh } = names[action];

  beforeEach(() => {
    calls.length = 0;
    replayRows.clear();
    clearRateLimitState();
    vi.clearAllMocks();
    mockSyncSingleIssue.mockResolvedValue(null);
  });

  it("records a write, then a replay of it", async () => {
    useClient(async () => ({ time_entry: { id: 7 } }));
    await post(action, "k1");
    await post(action, "k1");
    expect(calls).toEqual([
      `info ${event}.requested`,
      `success ${event}.succeeded ${metric}_succeeded ${metric}_duration`,
      `info ${event}.requested`,
      `info ${event}.replayed`,
    ]);
  });

  it("records a refresh failure without failing the write", async () => {
    useClient(async () => ({ time_entry: { id: 7 } }));
    mockSyncSingleIssue.mockRejectedValueOnce(new Error("refresh"));
    await post(action);
    expect(calls).toEqual([
      `info ${event}.requested`,
      `failure ${refresh} undefined undefined null`,
      `success ${event}.succeeded ${metric}_succeeded ${metric}_duration`,
    ]);
  });

  it("records an unconfirmed replay after an uncertain write", async () => {
    useClient(async () => {
      throw new TypeError("fetch failed", { cause: { code: "ETIMEDOUT" } });
    });
    await post(action, "k2");
    await post(action, "k2");
    expect(calls).toEqual([
      `info ${event}.requested`,
      `failure ${event}.failed ${metric}_failed ${metric}_duration {"status_class":"5xx"}`,
      `info ${event}.requested`,
      `failure ${event}.unconfirmed ${metric}_unconfirmed ${metric}_duration {"reason":"unconfirmed"}`,
    ]);
  });

  it("records the limiter's rejection", async () => {
    useClient(async () => ({ time_entry: { id: 7 } }));
    for (let i = 0; i < 20; i++) await post(action);
    calls.length = 0;
    await post(action);
    expect(calls).toEqual([
      `info ${event}.requested`,
      `failure ${event}.rate_limited ${metric}_rate_limited ${metric}_duration {"reason":"rate_limited"}`,
    ]);
  });

  it("records a validation failure as a 4xx", async () => {
    const { POST } = await routes[action].load();
    await POST(new Request("http://localhost", { method: "POST", body: "{}" }), { params: Promise.resolve({ id: "123" }) });
    expect(calls).toEqual([`failure ${event}.failed ${metric}_failed ${metric}_duration {"status_class":"4xx"}`]);
  });
});
