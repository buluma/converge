import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncQueueItem } from "@/lib/offline-db";

const scope = { accountId: "user-1", redmineBaseUrl: "https://redmine.example.com" };
const { queue, receipts, addComment, addTimeEntry, syncSingleIssue, active } = vi.hoisted(() => ({
  queue: new Map<number, SyncQueueItem>(),
  receipts: new Map<string, { completed: boolean; timeEntryId: number | null }>(),
  addComment: vi.fn(),
  addTimeEntry: vi.fn(),
  syncSingleIssue: vi.fn(),
  active: { accountId: "", redmineBaseUrl: "" },
}));

// Model the syncQueue store's readwrite transaction isolation and structured
// clones. Both contexts open separate connections to this shared store.
vi.mock("idb", () => {
  let writes = Promise.resolve();
  return {
    openDB: async () => ({
      add: async (_store: string, item: SyncQueueItem) => {
        await writes;
        const id = Math.max(0, ...queue.keys()) + 1;
        queue.set(id, structuredClone({ ...item, id }));
      },
      getAll: async () => {
        await writes;
        return structuredClone([...queue.values()]);
      },
      transaction: () => {
        const ready = writes;
        const { promise: done, resolve: commit } = Promise.withResolvers<void>();
        writes = done;
        const changes = new Map<number, SyncQueueItem | undefined>();
        const finish = () => {
          for (const [id, item] of changes) {
            if (item) queue.set(id, item);
            else queue.delete(id);
          }
          commit();
        };
        // The real transaction commits when its request queue drains.
        void ready.then(() => setTimeout(finish, 0));
        return {
          done,
          store: {
            get: async (id: number) => {
              await ready;
              return structuredClone(queue.get(id));
            },
            put: async (item: SyncQueueItem) => changes.set(item.id!, structuredClone(item)),
            delete: async (id: number) => changes.set(id, undefined),
          },
        };
      },
    }),
  };
});

vi.mock("@/src/lib/db", () => ({
  offlineAppendReceiptsReady: Promise.resolve(),
  prisma: {
    userRedmineCredential: {
      findUnique: async () => ({ isActive: true, baseUrl: active.redmineBaseUrl }),
    },
    offlineAppendReceipt: {
      create: async ({ data: { id } }: { data: { id: string } }) => {
        if (receipts.has(id)) throw Object.assign(new Error("Duplicate receipt"), { code: "P2002" });
        receipts.set(id, { completed: false, timeEntryId: null });
      },
      findUnique: async ({ where: { id } }: { where: { id: string } }) => receipts.get(id),
      delete: async ({ where: { id } }: { where: { id: string } }) => receipts.delete(id),
      update: async ({ where: { id }, data }: {
        where: { id: string };
        data: { completed: boolean; timeEntryId: number | null };
      }) => receipts.set(id, data),
    },
  },
}));

vi.mock("@/src/lib/auth", () => ({
  requireCurrentUser: async () => ({ id: active.accountId }),
  requireRedmineClient: async () => ({
    user: { id: active.accountId },
    cred: { baseUrl: active.redmineBaseUrl },
    client: { addComment, addTimeEntry },
  }),
}));
vi.mock("@/src/lib/sync", () => ({ syncSingleIssue }));
vi.mock("@/src/lib/telemetry", () => ({
  trackFailure: vi.fn(),
  trackInfo: vi.fn(),
  trackSuccess: vi.fn(),
}));

async function openContext() {
  vi.resetModules();
  const db = await import("@/lib/offline-db");
  const { processSyncQueue } = await import("@/lib/sync-queue");
  return { ...db, processSyncQueue };
}

async function post(url: string, init: RequestInit) {
  const { POST } = url.endsWith("/comment")
    ? await import("@/app/api/issues/[id]/comment/route")
    : await import("@/app/api/issues/[id]/timelog/route");
  return POST(new Request(new URL(url, "https://converge.example.com"), init), {
    params: Promise.resolve({ id: "123" }),
  });
}

beforeEach(() => {
  queue.clear();
  receipts.clear();
  Object.assign(active, scope);
  addComment.mockReset().mockResolvedValue(undefined);
  addTimeEntry.mockReset().mockResolvedValue({ time_entry: { id: 42 } });
  syncSingleIssue.mockReset().mockResolvedValue({ id: "123" });
});
afterEach(() => vi.unstubAllGlobals());

describe("offline queue replay", () => {
  it("posts each append action once across overlapping flushes", async () => {
    const tab = await openContext();
    const worker = await openContext();
    await tab.enqueueSync("123", "log_time", { hours: 1, activityId: 9, comment: "work" }, scope);
    await tab.enqueueSync("123", "comment", { comment: "note" }, scope);
    const keys = new Set([...queue.values()].map((item) => item.idempotencyKey));
    expect(keys.size).toBe(2);
    expect(keys.has(undefined)).toBe(false);

    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const fetch = vi.fn(post).mockImplementationOnce(async (url, init) => {
      started.resolve();
      await release.promise;
      return post(url, init);
    });
    vi.stubGlobal("fetch", fetch);

    const first = tab.processSyncQueue();
    await started.promise;
    await worker.processSyncQueue();
    release.resolve();
    await first;

    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/issues/123/timelog",
      "/api/issues/123/comment",
    ]);
    expect(new Set(fetch.mock.calls.map(([, init]) => new Headers(init.headers).get("Idempotency-Key"))))
      .toEqual(keys);
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addTimeEntry).toHaveBeenCalledTimes(1);
    expect(queue.size).toBe(0);
  });

  it.each([
    ["comment", { comment: "note" }],
    ["log_time", { hours: 2, comments: "legacy note" }],
  ] as const)("reuses a migrated %s key after the server response is lost", async (type, payload) => {
    const tab = await openContext();
    queue.set(1, { ...scope, id: 1, type, payload, issueId: "123", createdAt: "", retries: 0 });
    let firstStatus: number | undefined;
    const fetch = vi.fn(post).mockImplementationOnce(async (url, init) => {
      firstStatus = (await post(url, init)).status;
      throw new TypeError("Connection lost");
    });
    vi.stubGlobal("fetch", fetch);

    await tab.processSyncQueue();
    expect(firstStatus).toBe(200);
    const key = queue.get(1)?.idempotencyKey;
    expect(key).toBeTruthy();
    const worker = await openContext();
    expect(await worker.processSyncQueue()).toEqual({ synced: 1, failed: 0 });

    expect(fetch.mock.calls.map(([, init]) => new Headers(init.headers).get("Idempotency-Key")))
      .toEqual([key, key]);
    expect(type === "comment" ? addComment : addTimeEntry).toHaveBeenCalledTimes(1);
    if (type === "log_time") {
      expect(addTimeEntry).toHaveBeenCalledWith(
        expect.objectContaining({ hours: 2, comments: "legacy note", activityId: 31 }),
        { retry: false },
      );
    }
    expect(queue.size).toBe(0);
  });

  it.each(["accountId", "redmineBaseUrl"] as const)("defers a different %s before sending to Redmine", async (field) => {
    const tab = await openContext();
    await tab.enqueueSync("123", "comment", { comment: "note" }, scope);
    active[field] = field === "accountId" ? "user-2" : "https://other.example.com";
    vi.stubGlobal("fetch", vi.fn(post));

    expect(await tab.processSyncQueue()).toEqual({ synced: 0, failed: 0 });
    expect(addComment).not.toHaveBeenCalled();
    expect(receipts.size).toBe(0);
    expect(queue.get(1)).toMatchObject({ retries: 0, ...scope });
    expect(queue.get(1)?.claim).toBeUndefined();
  });

  it("defers a duplicate request while its original Redmine append is in flight", async () => {
    const tab = await openContext();
    await tab.enqueueSync("123", "comment", { comment: "note" }, scope);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    addComment.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
    });
    const fetch = vi.fn(post);
    vi.stubGlobal("fetch", fetch);

    const first = tab.processSyncQueue();
    await started.promise;
    const response = await post(...fetch.mock.calls[0]);
    release.resolve();
    await first;

    expect(response.status).toBe(409);
    expect(response.headers.get("x-converge-offline-replay-pending")).toBe("true");
    expect(addComment).toHaveBeenCalledTimes(1);
  });

  it("allows a retry after Redmine explicitly rejects an append", async () => {
    const tab = await openContext();
    const { RedmineError } = await import("@/src/lib/redmine");
    await tab.enqueueSync("123", "comment", { comment: "note" }, scope);
    addComment.mockRejectedValueOnce(new RedmineError(429, "Rate limited"));
    vi.stubGlobal("fetch", vi.fn(post));

    await tab.processSyncQueue();
    expect(queue.get(1)?.retries).toBe(1);
    expect(receipts.size).toBe(0);
    expect(await tab.processSyncQueue()).toEqual({ synced: 1, failed: 0 });
  });

  it("defers an unauthorized replay without consuming a retry", async () => {
    const tab = await openContext();
    await tab.enqueueSync("123", "comment", { comment: "note" }, scope);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));

    expect(await tab.processSyncQueue()).toEqual({ synced: 0, failed: 0 });
    expect(queue.get(1)?.retries).toBe(0);
    expect(queue.get(1)?.claim).toBeUndefined();
  });

  it("marks an unresolved Redmine outcome as needing attention after bounded retries", async () => {
    const tab = await openContext();
    await tab.enqueueSync("123", "comment", { comment: "note" }, scope);
    addComment.mockRejectedValueOnce(new TypeError("Redmine connection lost"));
    const fetch = vi.fn(post);
    vi.stubGlobal("fetch", fetch);

    for (const retries of [1, 2, 3]) {
      expect(await tab.processSyncQueue()).toEqual({ synced: 0, failed: 0 });
      expect(queue.get(1)?.retries).toBe(retries);
    }
    expect(await tab.processSyncQueue()).toEqual({ synced: 0, failed: 1 });
    expect(queue.get(1)).toMatchObject({ needsAttention: true, idempotencyKey: expect.any(String) });
    expect(queue.get(1)?.claim).toBeUndefined();

    const worker = await openContext();
    expect(await worker.processSyncQueue()).toEqual({ synced: 0, failed: 0 });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(addComment).toHaveBeenCalledTimes(1);
  });

  it("does not re-append when the issue refresh fails after a successful write", async () => {
    const tab = await openContext();
    await tab.enqueueSync("123", "comment", { comment: "note" }, scope);
    syncSingleIssue.mockRejectedValueOnce(new Error("Refresh failed"));
    vi.stubGlobal("fetch", vi.fn(post));

    await tab.processSyncQueue();
    expect(queue.get(1)?.retries).toBe(1);
    expect(await tab.processSyncQueue()).toEqual({ synced: 1, failed: 0 });
    expect(addComment).toHaveBeenCalledTimes(1);
  });

  it("discards legacy items without an account and server scope", async () => {
    const tab = await openContext();
    queue.set(1, { id: 1, type: "comment", payload: {}, issueId: "123", createdAt: "", retries: 0 });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    expect(await tab.processSyncQueue()).toEqual({ synced: 0, failed: 0 });
    expect(fetch).not.toHaveBeenCalled();
    expect(queue.size).toBe(0);
  });

  it("recovers a stale claim and rejects completion from the previous owner", async () => {
    const tab = await openContext();
    await tab.enqueueSync("123", "comment", { comment: "note" }, scope);
    const original = (await tab.claimSyncItem(1, "tab"))!;
    vi.spyOn(Date, "now").mockReturnValue(original.claim!.expiresAt);
    try {
      const worker = await openContext();
      const current = await worker.claimSyncItem(1, "worker");

      expect(current?.idempotencyKey).toBe(original.idempotencyKey);
      expect(await tab.finishSyncItem(1, "tab", "remove")).toBe(false);
      expect(await worker.finishSyncItem(1, "worker", "remove")).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
