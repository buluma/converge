import { describe, expect, it, vi, beforeEach } from "vitest";

const {
  mockSyncJobFindUnique,
  mockSyncJobUpdate,
  mockSyncStateUpsert,
  mockSyncStateFindUnique,
  mockCredentialFindUnique,
  mockIssueFindMany,
  mockSyncSingleIssue,
  mockLogEvent,
  mockEnv,
} = vi.hoisted(() => ({
  mockSyncJobFindUnique: vi.fn(),
  mockSyncJobUpdate: vi.fn(),
  mockSyncStateUpsert: vi.fn(),
  mockSyncStateFindUnique: vi.fn(),
  mockCredentialFindUnique: vi.fn(),
  mockIssueFindMany: vi.fn(),
  mockSyncSingleIssue: vi.fn(),
  mockLogEvent: vi.fn(),
  mockEnv: {
    redmineSyncIssueScope: "assigned",
    slackNotifyEnabled: false,
    // executeSyncJob renews its lease every leaderLockTtlMs / 3; without a TTL that interval is NaN and fires every 1ms.
    leaderLockTtlMs: 90_000,
  },
}));

vi.mock("@/src/lib/db", () => ({
  prisma: {
    syncJob: { findUnique: mockSyncJobFindUnique, update: mockSyncJobUpdate },
    incrementalSyncFailure: {
      findMany: vi.fn().mockResolvedValue([]),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
    syncState: { upsert: mockSyncStateUpsert, findUnique: mockSyncStateFindUnique },
    userRedmineCredential: { findUnique: mockCredentialFindUnique },
    issue: { findMany: mockIssueFindMany },
  },
}));
vi.mock("@/src/lib/env", () => ({ env: mockEnv }));
vi.mock("@/src/lib/log", () => ({ logEvent: mockLogEvent }));
// executeSyncJob holds a per-job lease while it runs; grant it here.
vi.mock("@/src/lib/leader-lock", () => ({
  acquireLeaderLock: vi.fn(async () => true),
  releaseLeaderLock: vi.fn(async () => undefined),
}));
vi.mock("@/src/lib/event-bus", () => ({ emitEvent: vi.fn() }));
vi.mock("@/src/lib/telemetry", () => ({ trackFailure: vi.fn() }));
vi.mock("@/src/lib/crypto", () => ({ decryptText: vi.fn().mockReturnValue("fake-api-key") }));
vi.mock("@/src/lib/sync/catalog", () => ({
  syncStatusCatalog: vi.fn(),
  syncEnumerationCatalog: vi.fn(),
}));
vi.mock("@/src/lib/sync/single-issue", () => ({ syncSingleIssue: mockSyncSingleIssue }));

const ME = 194;
const listIssuesMock = vi.fn();
const listIssuesByIdsMock = vi.fn();
vi.mock("@/src/lib/redmine", () => ({
  isRedmineError: () => false,
  RedmineClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.normalizedBaseUrl = "https://redmine.example.com";
    this.listIssues = listIssuesMock;
    this.listIssuesByIds = listIssuesByIdsMock;
    this.getCurrentUser = vi.fn().mockResolvedValue({ id: ME });
  }),
}));

import { executeSyncJob } from "@/src/lib/sync";

const USER_ID = "user-1";
const JOB_ID = "job-1";
const CACHED_UPDATED_ON = "2026-12-01T10:00:00Z";

// Issue 1 is unchanged since it was cached; issue 2 was reassigned away,
// which bumped its updated_on. Neither is in this tick's assigned-scope list.
const cachedMine = [
  { redmineIssueId: 1, updatedOnRemote: new Date(CACHED_UPDATED_ON) },
  { redmineIssueId: 2, updatedOnRemote: new Date(CACHED_UPDATED_ON) },
];
const recheckList = [
  { id: 1, updated_on: CACHED_UPDATED_ON, assigned_to: { id: ME } },
  { id: 2, updated_on: "2026-12-11T09:30:00Z", assigned_to: { id: 210 } },
];

function syncedIssueIds() {
  return mockSyncSingleIssue.mock.calls.map(([, , remoteId]) => remoteId);
}

describe("executeSyncJob assigned-scope reassignment re-check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listIssuesMock.mockResolvedValue([]);
    listIssuesByIdsMock.mockResolvedValue(recheckList);
    mockIssueFindMany.mockResolvedValue(cachedMine);
    mockSyncSingleIssue.mockResolvedValue(undefined);
    mockSyncJobUpdate.mockResolvedValue({});
    mockSyncStateUpsert.mockResolvedValue({});
    mockSyncStateFindUnique.mockResolvedValue({ lastIncrementalSyncAt: new Date("2026-12-10T00:00:00Z") });
    mockCredentialFindUnique.mockResolvedValue({
      userId: USER_ID,
      isActive: true,
      baseUrl: "https://redmine.example.com",
      apiKeyEncrypted: "enc",
      apiKeyIv: "iv",
    });
  });

  it("on an incremental tick, re-syncs only the re-checked issues whose updated_on moved", async () => {
    mockSyncJobFindUnique.mockResolvedValue({ id: JOB_ID, userId: USER_ID, jobType: "incremental", status: "pending" });

    await executeSyncJob(JOB_ID);

    expect(listIssuesByIdsMock).toHaveBeenCalledWith([1, 2]);
    expect(syncedIssueIds()).toEqual([2]);
    expect(mockLogEvent).toHaveBeenCalledWith(
      "sync.job.recheck_reassigned",
      expect.objectContaining({ checkedCount: 2, foundCount: 2, skippedUnchangedCount: 1 })
    );
    expect(mockSyncJobUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "success" }) }));
  });

  it("still re-syncs a re-checked issue the cache has no updated_on for", async () => {
    mockSyncJobFindUnique.mockResolvedValue({ id: JOB_ID, userId: USER_ID, jobType: "incremental", status: "pending" });
    mockIssueFindMany.mockResolvedValue([{ redmineIssueId: 1, updatedOnRemote: null }, cachedMine[1]]);

    await executeSyncJob(JOB_ID);

    expect(syncedIssueIds()).toEqual([1, 2]);
  });

  it("on a full_manual run, re-syncs every re-checked issue, as the main loop does", async () => {
    mockSyncJobFindUnique.mockResolvedValue({ id: JOB_ID, userId: USER_ID, jobType: "full_manual", status: "pending" });

    await executeSyncJob(JOB_ID);

    expect(syncedIssueIds()).toEqual([1, 2]);
  });
});
