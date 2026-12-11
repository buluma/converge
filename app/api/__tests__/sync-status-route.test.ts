import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRequireCurrentUser, mockSyncStateFindUnique, mockSyncJobFindFirst, mockCredentialFindUnique } = vi.hoisted(
  () => ({
    mockRequireCurrentUser: vi.fn(),
    mockSyncStateFindUnique: vi.fn(),
    mockSyncJobFindFirst: vi.fn(),
    mockCredentialFindUnique: vi.fn(),
  }),
);

vi.mock("@/src/lib/auth", () => ({ requireCurrentUser: mockRequireCurrentUser }));
vi.mock("@/src/lib/db", () => ({
  prisma: {
    syncState: { findUnique: mockSyncStateFindUnique },
    syncJob: { findFirst: mockSyncJobFindFirst },
    userRedmineCredential: { findUnique: mockCredentialFindUnique },
  },
}));

import { GET } from "@/app/api/sync/status/route";

const KEY_SAVED_AT = new Date("2026-12-07T08:00:00Z");

function finishedJob(status: "success" | "failed", error: string | null, createdAt = new Date("2026-12-11T09:00:00Z")) {
  return { id: "job-9", userId: "user-1", status, error, createdAt };
}

/** findFirst is called for the latest job and for the latest finished job; route both. */
function jobs(latest: unknown, latestFinished: unknown) {
  mockSyncJobFindFirst.mockImplementation(async (args: { where: { status?: unknown } }) =>
    args.where.status ? latestFinished : latest,
  );
}

describe("GET /api/sync/status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireCurrentUser.mockResolvedValue({ id: "user-1" });
    mockSyncStateFindUnique.mockResolvedValue({ userId: "user-1", lastSyncStatus: "failed" });
    mockCredentialFindUnique.mockResolvedValue({ updatedAt: KEY_SAVED_AT });
  });

  it("flags the Redmine key as rejected when the latest finished sync failed with a 401", async () => {
    const failed = finishedJob("failed", "Redmine request failed (401)");
    jobs(failed, failed);

    const body = await (await GET()).json();

    expect(body.redmineKeyRejected).toBe(true);
    expect(body.latestJob).toEqual(expect.objectContaining({ id: "job-9" }));
  });

  it("keeps flagging it while the next sync is running", async () => {
    jobs({ id: "job-10", status: "running" }, finishedJob("failed", "Redmine request failed (401)"));

    const body = await (await GET()).json();

    expect(body.redmineKeyRejected).toBe(true);
  });

  it("clears the flag once the key is reconnected after that failure", async () => {
    const failed = finishedJob("failed", "Redmine request failed (401)");
    jobs(failed, failed);
    mockCredentialFindUnique.mockResolvedValue({ updatedAt: new Date("2026-12-11T09:05:00Z") });

    const body = await (await GET()).json();

    expect(body.redmineKeyRejected).toBe(false);
  });

  it.each([
    ["a successful sync", finishedJob("success", null)],
    ["a Redmine 500", finishedJob("failed", "Redmine request failed (500)")],
    ["a network error", finishedJob("failed", "Network error reaching Redmine (ECONNREFUSED). Check base URL and connectivity.")],
    ["no finished job", null],
  ])("does not flag the key after %s", async (_label, job) => {
    jobs(job, job);

    const body = await (await GET()).json();

    expect(body.redmineKeyRejected).toBe(false);
  });

  it("returns 401 when not signed in", async () => {
    mockRequireCurrentUser.mockRejectedValue(new Error("Unauthorized"));

    const response = await GET();

    expect(response.status).toBe(401);
  });
});
