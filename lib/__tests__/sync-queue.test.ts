// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enqueueSync, getPendingSyncItems, type SyncQueueItem } from "@/lib/offline-db";
import { processSyncQueue } from "@/lib/sync-queue";
import {
  IDEMPOTENCY_HEADER,
  OFFLINE_NEVER_REACHED_HEADER,
  OFFLINE_SCOPE_MISMATCH_HEADER,
} from "@/src/lib/offline-scope-headers";

const { records } = vi.hoisted(() => ({ records: new Map<number, SyncQueueItem>() }));

// Model IndexedDB's serialized readwrite transactions and cloned store values.
vi.mock("idb", () => {
  let previous = Promise.resolve();
  return {
    openDB: async () => ({
      add: async (_store: string, item: SyncQueueItem) => {
        const id = records.size + 1;
        records.set(id, structuredClone({ ...item, id }));
      },
      getAll: async () => structuredClone([...records.values()]),
      transaction: (_store: string, mode: string) => {
        expect(mode).toBe("readwrite");
        const ready = previous;
        const done = Promise.withResolvers<void>();
        previous = done.promise;
        return {
          store: {
            get: async (id: number) => {
              await ready;
              return structuredClone(records.get(id));
            },
            put: async (item: SyncQueueItem) => records.set(item.id!, structuredClone(item)),
            delete: async (id: number) => records.delete(id),
          },
          get done() {
            done.resolve();
            return done.promise;
          },
        };
      },
    }),
  };
});

const scope = { accountId: "user-1", redmineBaseUrl: "https://redmine.example.com" };
const fetchMock = vi.fn();
const ok = () => new Response(null, { status: 204 });

beforeEach(() => {
  records.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("processSyncQueue", () => {
  it.each([
    ["log_time", "timelog"],
    ["comment", "comment"],
  ] as const)("sends one %s across overlapping flushes", async (type, route) => {
    await enqueueSync("123", type, { hours: 1, activityId: 9, comment: "test" }, scope);
    const [queued] = await getPendingSyncItems();
    const started = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<Response>();
    fetchMock.mockImplementation(() => {
      started.resolve();
      return reply.promise;
    });

    const first = processSyncQueue();
    const second = processSyncQueue();
    await started.promise;
    await expect(second).resolves.toEqual({ synced: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`/api/issues/123/${route}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-converge-offline-account-id": scope.accountId,
        "x-converge-offline-redmine-base-url": scope.redmineBaseUrl,
        [IDEMPOTENCY_HEADER]: queued.idempotencyKey,
      },
      body: JSON.stringify(queued.payload),
    });
    reply.resolve(ok());
    await expect(first).resolves.toEqual({ synced: 1, failed: 0 });
    expect(await getPendingSyncItems()).toEqual([]);
  });

  it.each(["ETIMEDOUT", "503"])("holds the reservation after %s", async (failure) => {
    await enqueueSync("123", "log_time", { hours: 2 }, scope);
    const [queued] = await getPendingSyncItems();
    if (failure === "503") fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    else fetchMock.mockRejectedValueOnce(Object.assign(new Error(failure), { code: failure }));

    await expect(processSyncQueue()).resolves.toEqual({ synced: 0, failed: 1 });
    const [held] = await getPendingSyncItems();
    expect(held).toMatchObject({
      claim: { claimant: expect.any(String), expiresAt: expect.any(Number) },
      idempotencyKey: queued.idempotencyKey,
      needsAttention: true,
    });
    vi.spyOn(Date, "now").mockReturnValue(held.claim!.expiresAt + 1);
    await processSyncQueue();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await getPendingSyncItems()).toEqual([held]);
  });

  it.each(["ECONNREFUSED", "ENOTFOUND", "offline response header"])("retries %s with the original key", async (failure) => {
    await enqueueSync("123", "log_time", { hours: 2 }, scope);
    const [queued] = await getPendingSyncItems();
    if (failure === "offline response header") {
      fetchMock.mockResolvedValueOnce(new Response(null, {
        status: 502,
        headers: { [OFFLINE_NEVER_REACHED_HEADER]: "true" },
      }));
    } else {
      fetchMock.mockRejectedValueOnce(new TypeError("fetch failed", { cause: { code: failure } }));
    }
    fetchMock.mockResolvedValue(ok());

    await processSyncQueue();
    expect(await getPendingSyncItems()).toEqual([{ ...queued, retries: 1 }]);
    fetchMock.mockClear();
    await Promise.all([processSyncQueue(), processSyncQueue()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers[IDEMPOTENCY_HEADER]).toBe(queued.idempotencyKey);
    expect(await getPendingSyncItems()).toEqual([]);
  });

  it.each([401, 409])("defers a %s response without consuming a retry", async (status) => {
    await enqueueSync("123", "comment", { comment: "hello" }, scope);
    const original = await getPendingSyncItems();
    fetchMock.mockResolvedValue(new Response(null, {
      status,
      headers: status === 409 ? { [OFFLINE_SCOPE_MISMATCH_HEADER]: "true" } : {},
    }));

    await expect(processSyncQueue()).resolves.toEqual({ synced: 0, failed: 0 });
    expect(await getPendingSyncItems()).toEqual(original);
  });

  it("migrates a scoped legacy item and normalizes its time entry payload", async () => {
    records.set(1, {
      ...scope,
      id: 1,
      issueId: "123",
      type: "log_time",
      createdAt: new Date().toISOString(),
      retries: 0,
      payload: { hours: 2, comments: "legacy note" },
    });
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
    await processSyncQueue();
    const [migrated] = await getPendingSyncItems();
    expect(migrated).toMatchObject({ idempotencyKey: expect.any(String), claim: null, needsAttention: false });
    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers[IDEMPOTENCY_HEADER]).toBe(migrated.idempotencyKey);
    expect(JSON.parse(options.body)).toEqual({ hours: 2, comment: "legacy note", activityId: 31 });
  });

  it("holds an expired claim after a context stops before recording the outcome", async () => {
    await enqueueSync("123", "log_time", { hours: 2 }, scope);
    const claim = { claimant: "old-context", expiresAt: Date.now() - 1 };
    records.get(1)!.claim = claim;
    await processSyncQueue();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getPendingSyncItems()).toMatchObject([{ claim, needsAttention: true }]);
  });

  it("discards unscoped legacy queue entries", async () => {
    await enqueueSync("123", "comment", { comment: "hello" }, scope);
    delete records.get(1)!.accountId;
    await processSyncQueue();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getPendingSyncItems()).toEqual([]);
  });
});
