import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCaptureException, mockMetricsCount, mockSyncJobFindUnique, mockSyncJobUpdate, getIssueStatusesMock } =
  vi.hoisted(() => ({
    mockCaptureException: vi.fn(),
    mockMetricsCount: vi.fn(),
    mockSyncJobFindUnique: vi.fn(),
    mockSyncJobUpdate: vi.fn(),
    getIssueStatusesMock: vi.fn(),
  }));

const API_KEY = "secret-redmine-api-key";

vi.mock("@sentry/nextjs", () => ({
  captureException: mockCaptureException,
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  metrics: { count: mockMetricsCount, distribution: vi.fn() },
}));

vi.mock("@/src/lib/db", () => ({
  prisma: {
    syncJob: { findUnique: mockSyncJobFindUnique, update: mockSyncJobUpdate },
    syncState: { upsert: vi.fn().mockResolvedValue({}), findUnique: vi.fn().mockResolvedValue(null) },
    userRedmineCredential: {
      findUnique: vi.fn().mockResolvedValue({
        userId: "user-1",
        isActive: true,
        baseUrl: "https://redmine.example.com",
        apiKeyEncrypted: "enc",
        apiKeyIv: "iv",
      }),
    },
  },
}));

vi.mock("@/src/lib/env", () => ({
  env: { redmineSyncIssueScope: "open", slackNotifyEnabled: false, leaderLockTtlMs: 90_000 },
}));
vi.mock("@/src/lib/log", () => ({ logEvent: vi.fn() }));
vi.mock("@/src/lib/leader-lock", () => ({
  acquireLeaderLock: vi.fn(async () => true),
  releaseLeaderLock: vi.fn(async () => undefined),
}));
vi.mock("@/src/lib/event-bus", () => ({ emitEvent: vi.fn() }));
vi.mock("@/src/lib/crypto", () => ({ decryptText: vi.fn().mockReturnValue(API_KEY) }));
vi.mock("@/src/lib/activity-index", () => ({
  recordIssueActivityEvent: vi.fn(),
  recomputeIssueActivityIndex: vi.fn(),
}));
vi.mock(import("@/src/lib/redmine"), async (importOriginal) => ({
  ...await importOriginal(),
  RedmineClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.normalizedBaseUrl = "https://redmine.example.com";
    this.baseUrl = "https://redmine.example.com";
    this.getIssueStatuses = getIssueStatusesMock;
  }),
}));

import { RedmineError } from "@/src/lib/redmine";
import { executeSyncJob } from "@/src/lib/sync";

describe("sync job failure reporting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSyncJobFindUnique.mockResolvedValue({
      id: "job-1",
      userId: "user-1",
      jobType: "incremental",
      status: "pending",
    });
    mockSyncJobUpdate.mockResolvedValue({});
  });

  it("reports a Redmine 401 that fails the job to Sentry once, tagged and grouped, without secrets", async () => {
    getIssueStatusesMock.mockRejectedValue(new RedmineError(401, '{"errors":["Invalid API key"]}'));

    await executeSyncJob("job-1");

    expect(mockSyncJobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "failed" }) }),
    );
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    const [error, context] = mockCaptureException.mock.calls[0];
    expect(error).toBeInstanceOf(RedmineError);
    expect(context.tags).toEqual({
      telemetry_event: "sync.job.failed",
      job_type: "incremental",
      redmine_status: "401",
    });
    expect(context.fingerprint).toEqual(["sync.job.failed", "incremental", "401"]);
    expect(JSON.stringify(context)).not.toContain(API_KEY);
    expect(mockMetricsCount).toHaveBeenCalledWith("sync_job_failed", 1, {
      attributes: { job_type: "incremental", status_class: "4xx" },
    });
  });

  it("groups a failure without an HTTP status by error name", async () => {
    const networkError = new TypeError("fetch failed");
    getIssueStatusesMock.mockRejectedValue(networkError);

    await executeSyncJob("job-1");

    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    const [error, context] = mockCaptureException.mock.calls[0];
    expect(error).toBe(networkError);
    expect(context.tags).toMatchObject({ redmine_status: "none" });
    expect(context.fingerprint).toEqual(["sync.job.failed", "incremental", "TypeError"]);
    expect(mockMetricsCount).toHaveBeenCalledWith("sync_job_failed", 1, {
      attributes: { job_type: "incremental", status_class: "none" },
    });
  });
});
