import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncQueueItem } from "@/lib/offline-db";

// Model IndexedDB's shared readwrite lock and cloned records. Each openDB
// call returns a separate connection to the same queue.
const { rows, openDB, reset } = vi.hoisted(() => {
  const rows = new Map<number, SyncQueueItem>();
  let nextId = 1;
  let writers = Promise.resolve();

  const openDB = vi.fn(async () => ({
    async add(_store: string, item: SyncQueueItem) {
      const id = nextId++;
      rows.set(id, structuredClone({ ...item, id }));
      return id;
    },
    async getAll() {
      return structuredClone([...rows.values()]);
    },
    transaction(_store: string, mode: string) {
      if (mode !== "readwrite") throw new Error("Expected a readwrite transaction");
      const staged = writers.then(() => new Map(structuredClone([...rows])));
      const store = {
        async get(id: number) {
          return structuredClone((await staged).get(id));
        },
        async put(item: SyncQueueItem) {
          (await staged).set(item.id!, structuredClone(item));
        },
        async delete(id: number) {
          (await staged).delete(id);
        },
      };
      let unlock!: () => void;
      writers = new Promise<void>((resolve) => { unlock = resolve; });
      return {
        store,
        get done() {
          return staged.then((updated) => {
            rows.clear();
            for (const [id, item] of updated) rows.set(id, item);
            unlock();
          });
        },
      };
    },
  }));

  return { rows, openDB, reset: () => { rows.clear(); nextId = 1; writers = Promise.resolve(); } };
});

vi.mock("idb", () => ({ openDB }));

const scope = { accountId: "user-1", redmineBaseUrl: "https://redmine.example.com" };
const fetchMock = vi.fn<typeof fetch>();
const ok = () => new Response(null, { status: 200 });

async function queueItem(type: SyncQueueItem["type"] = "comment", payload = { comment: "test" } as Record<string, unknown>) {
  const { enqueueSync } = await import("@/lib/offline-db");
  await enqueueSync("123", type, payload, scope);
}

function sentKey(index = 0) {
  return new Headers(fetchMock.mock.calls[index]?.[1]?.headers).get("Idempotency-Key");
}

beforeEach(() => {
  reset();
  vi.clearAllMocks();
  vi.resetModules();
  fetchMock.mockReset().mockImplementation(async () => ok());
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe("processSyncQueue", () => {
  it("claims each append once across overlapping flushes on separate connections", async () => {
    await queueItem("log_time", { hours: 2, comments: "legacy note" });
    await queueItem("comment");
    const keys = [...rows.values()].map((item) => item.idempotencyKey);
    const first = await import("@/lib/sync-queue");
    vi.resetModules();
    const second = await import("@/lib/sync-queue");
    const inFlight = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    fetchMock.mockImplementationOnce(() => {
      started.resolve();
      return inFlight.promise;
    });

    const firstFlush = first.processSyncQueue();
    await started.promise;
    await second.processSyncQueue();
    inFlight.resolve(ok());
    await firstFlush;

    expect(openDB).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ["/api/issues/123/timelog", "POST"],
      ["/api/issues/123/comment", "POST"],
    ]);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({
      activityId: 31, comment: "legacy note", hours: 2,
    });
    expect([sentKey(), sentKey(1)]).toEqual(keys);
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).not.toBe(keys[1]);
    expect(rows.size).toBe(0);
  });

  it.each([
    ["ETIMEDOUT", () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ETIMEDOUT" } }))],
    ["5xx", async () => new Response(null, { status: 500 })],
    ["429 from Redmine or a proxy", async () => new Response(null, { status: 429 })],
    ["409 for an unconfirmed earlier attempt", async () => new Response(null, { status: 409 })],
  ] as const)("keeps the reservation after %s and blocks automatic resend", async (_name, failure) => {
    await queueItem();
    const { processSyncQueue } = await import("@/lib/sync-queue");
    fetchMock.mockImplementationOnce(failure);

    await processSyncQueue();
    const held = rows.get(1);
    expect(held?.needsAttention).toBe(true);
    expect(held?.claim?.owner).toBeTruthy();
    await processSyncQueue();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rows.get(1)).toEqual(held);
  });

  it.each([
    ["ECONNREFUSED", () => Promise.reject(Object.assign(new Error("connect"), { code: "ECONNREFUSED" }))],
    ["ENOTFOUND", () => Promise.reject(Object.assign(new Error("dns"), { code: "ENOTFOUND" }))],
    ["TypeError", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["Converge's own 429", async () => new Response(null, {
      status: 429, headers: { "x-converge-offline-replay-unsent": "true" },
    })],
    ["server-confirmed unsent", async () => new Response(null, {
      status: 502, headers: { "x-converge-offline-replay-unsent": "true" },
    })],
  ] as const)("releases the reservation after %s and retries with the same key", async (_name, failure) => {
    await queueItem("log_time", { hours: 1, activityId: 9, comment: "current" });
    const { processSyncQueue } = await import("@/lib/sync-queue");
    fetchMock.mockImplementationOnce(failure);

    await processSyncQueue();
    expect(rows.get(1)?.claim).toBeUndefined();
    expect(rows.get(1)?.needsAttention).toBeUndefined();
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({
      hours: 1, activityId: 9, comment: "current",
    });
    await processSyncQueue();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentKey()).toBeTruthy();
    expect(sentKey(1)).toBe(sentKey());
    expect(rows.size).toBe(0);
  });

  it.each(["update_status", "assign", "comment", "log_time"] as const)(
    "only reclaims a stale %s automatically if it is idempotent",
    async (type) => {
      await queueItem(type);
      const { requiresSyncAttention } = await import("@/lib/offline-db");
      const { processSyncQueue } = await import("@/lib/sync-queue");
      const original = rows.get(1)!;
      original.claim = { owner: "closed-worker", at: Date.now() - 10 * 60 * 1000 };

      await processSyncQueue();
      if (type === "comment" || type === "log_time") {
        expect(fetchMock).not.toHaveBeenCalled();
        expect(requiresSyncAttention(rows.get(1)!)).toBe(true);
        expect(rows.get(1)?.claim?.owner).toBe("closed-worker");
      } else {
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(rows.size).toBe(0);
      }
    },
  );

  it("allows a scoped manual retry with the original key, or discards the item", async () => {
    await queueItem();
    await queueItem();
    const { discardSyncItem } = await import("@/lib/offline-db");
    const { processSyncQueue } = await import("@/lib/sync-queue");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await processSyncQueue();

    const retry = { id: 1, accountId: scope.accountId, claimOwner: rows.get(1)!.claim!.owner };
    const discard = { id: 2, accountId: scope.accountId, claimOwner: rows.get(2)!.claim!.owner };
    await processSyncQueue({ ...retry, accountId: "another-account" });
    await discardSyncItem({ ...discard, accountId: "another-account" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(rows.size).toBe(2);

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await processSyncQueue(retry);
    await processSyncQueue(retry);
    await discardSyncItem(retry);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(rows.get(1)?.needsAttention).toBe(true);
    expect(sentKey(2)).toBe(sentKey(0));

    await processSyncQueue({ ...retry, claimOwner: rows.get(1)!.claim!.owner });
    await discardSyncItem(discard);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(sentKey(3)).toBe(sentKey(0));
    expect(rows.size).toBe(0);
  });

  it("marks only a manual retry as confirmed by the user", async () => {
    await queueItem();
    const { processSyncQueue } = await import("@/lib/sync-queue");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await processSyncQueue();

    await processSyncQueue({ id: 1, accountId: scope.accountId, claimOwner: rows.get(1)!.claim!.owner });
    const confirmed = (index: number) =>
      new Headers(fetchMock.mock.calls[index]?.[1]?.headers).get("x-converge-offline-replay-confirmed");
    expect(confirmed(0)).toBeNull();
    expect(confirmed(1)).toBe("true");
    expect(sentKey(1)).toBe(sentKey(0));
    expect(rows.size).toBe(0);
  });

  it.each([
    ["update_status", { statusId: 5 }, 502, {}],
    ["assign", { userId: 2 }, 504, {}],
    ["update_status", { statusId: 5 }, 502, { "x-converge-offline-replay-unsent": "true" }],
    ["assign", { userId: 2 }, 429, { "x-converge-offline-replay-unsent": "true" }],
  ] as const)("retains %s (%j) after repeated HTTP %i responses", async (type, payload, status, headers) => {
    await queueItem(type, payload);
    const { processSyncQueue } = await import("@/lib/sync-queue");
    fetchMock.mockImplementation(async () => new Response(null, { status, headers }));

    for (let attempt = 0; attempt < 4; attempt++) await processSyncQueue();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(rows.get(1)).toMatchObject({ retries: 0 });

    fetchMock.mockResolvedValueOnce(ok());
    expect(await processSyncQueue()).toEqual({ synced: 1, failed: 0 });
    expect(rows.size).toBe(0);
  });

  it("removes a repeatedly rejected status update", async () => {
    await queueItem("update_status", { statusId: 5 });
    const { processSyncQueue } = await import("@/lib/sync-queue");
    fetchMock.mockImplementation(async () => new Response(null, { status: 422 }));

    for (let attempt = 0; attempt < 4; attempt++) await processSyncQueue();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(rows.size).toBe(0);
  });

  it.each(["update_status", "assign"] as const)("still retries a rate-limited %s, which has no key", async (type) => {
    await queueItem(type, { statusId: 2 });
    const { processSyncQueue } = await import("@/lib/sync-queue");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));

    await processSyncQueue();
    expect(rows.get(1)).toMatchObject({ retries: 0 });
    expect(rows.get(1)?.needsAttention).toBeUndefined();
    await processSyncQueue();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(rows.size).toBe(0);
  });

  it.each([401, 409])("defers auth or scope mismatches (%s)", async (status) => {
    await queueItem();
    const { processSyncQueue } = await import("@/lib/sync-queue");
    fetchMock.mockResolvedValueOnce(new Response(null, {
      status,
      headers: status === 409 ? { "x-converge-offline-scope-mismatch": "true" } : {},
    }));

    expect(await processSyncQueue()).toEqual({ synced: 0, failed: 0 });
    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(headers.get("x-converge-offline-account-id")).toBe(scope.accountId);
    expect(headers.get("x-converge-offline-redmine-base-url")).toBe(scope.redmineBaseUrl);
    expect(rows.get(1)).toMatchObject({ retries: 0 });
    expect(rows.get(1)?.claim).toBeUndefined();
  });

  it("discards unscoped legacy entries", async () => {
    await queueItem();
    delete rows.get(1)?.accountId;
    const { processSyncQueue } = await import("@/lib/sync-queue");

    await processSyncQueue();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
  });
});
