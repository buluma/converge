import { openDB, type IDBPDatabase } from "idb";

// ─── Types ───────────────────────────────────────────────────────────────

export interface CachedIssue {
  id: string;
  redmineIssueId: number | null;
  redmineBaseUrl: string | null;
  source: string;
  localIssueNumber: number | null;
  userId: string;
  subject: string;
  description: string | null;
  projectName: string | null;
  tracker: string | null;
  priority: string | null;
  priorityId: number | null;
  statusId: number;
  statusName: string;
  parentIssueId: number | null;
  parentIssueLabel: string | null;
  assignedToName: string | null;
  dueDate: string | null;
  doneRatio: number | null;
  lastActivityAt: string | null;
  cachedAt: string;
}

export interface SyncQueueItem {
  id?: number; // auto-increment
  type: "update_status" | "assign" | "comment" | "log_time";
  issueId: string;
  payload: Record<string, unknown>;
  createdAt: string;
  retries: number;
  idempotencyKey?: string;
  claim?: { owner: string; at: number };
  needsAttention?: boolean;
  accountId?: string;
  redmineBaseUrl?: string;
}

export type ClaimedSyncQueueItem = SyncQueueItem & SyncQueueScope;

export interface SyncAttentionAction {
  id: number;
  accountId: string;
  claimOwner: string;
}

export interface SyncQueueScope {
  accountId: string;
  redmineBaseUrl: string;
}

// ─── Constants ───────────────────────────────────────────────────────────

const DB_NAME = "converge-offline";
const DB_VERSION = 2;
const MAX_CACHED_ISSUES = 500;
const CLAIM_TIMEOUT_MS = 5 * 60 * 1000;

function isAppendOnly(type: SyncQueueItem["type"]): boolean {
  return type === "comment" || type === "log_time";
}

function hasStaleClaim(item: SyncQueueItem): boolean {
  return !!item.claim && Date.now() - item.claim.at >= CLAIM_TIMEOUT_MS;
}

export function requiresSyncAttention(item: SyncQueueItem): boolean {
  return !!item.needsAttention || (isAppendOnly(item.type) && hasStaleClaim(item));
}

// ─── Database ────────────────────────────────────────────────────────────

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
    upgrade(db, _oldVersion, _newVersion, transaction) {
        if (!db.objectStoreNames.contains("issues")) {
          const store = db.createObjectStore("issues", { keyPath: "id" });
          store.createIndex("userId", "userId");
          store.createIndex("statusName", "statusName");
          store.createIndex("lastActivityAt", "lastActivityAt");
          store.createIndex("cachedAt", "cachedAt");
        }
        if (!db.objectStoreNames.contains("syncQueue")) {
          const store = db.createObjectStore("syncQueue", {
            keyPath: "id",
            autoIncrement: true,
          });
          store.createIndex("issueId", "issueId");
          store.createIndex("createdAt", "createdAt");
        }
        const queue = transaction.objectStore("syncQueue");
        if (queue && !queue.indexNames.contains("accountId")) {
          queue.createIndex("accountId", "accountId");
        }
        if (queue && !queue.indexNames.contains("redmineBaseUrl")) {
          queue.createIndex("redmineBaseUrl", "redmineBaseUrl");
        }
      },
    });
  }
  return dbPromise;
}

// ─── Issue Cache ─────────────────────────────────────────────────────────

export async function cacheIssues(issues: CachedIssue[]): Promise<void> {
  const db = await getDB();
  const tx = db.transaction("issues", "readwrite");

  // Enforce max cache size: delete oldest if exceeding limit
  const count = await tx.store.count();
  if (count + issues.length > MAX_CACHED_ISSUES) {
    const index = tx.store.index("cachedAt");
    const toDelete = count + issues.length - MAX_CACHED_ISSUES;
    const cursor = await index.openCursor();
    let deleted = 0;
    let c = cursor;
    while (c && deleted < toDelete) {
      await c.delete();
      deleted++;
      c = await c.continue();
    }
  }

  for (const issue of issues) {
    await tx.store.put({ ...issue, cachedAt: new Date().toISOString() });
  }
  await tx.done;
}

export async function cacheIssue(issue: CachedIssue): Promise<void> {
  const db = await getDB();
  await db.put("issues", { ...issue, cachedAt: new Date().toISOString() });
}

export async function getCachedIssues(
  userId: string,
  limit = 100,
): Promise<CachedIssue[]> {
  const db = await getDB();
  const index = db.transaction("issues").store.index("userId");
  return index.getAll(IDBKeyRange.only(userId), limit);
}

export async function getCachedIssue(id: string): Promise<CachedIssue | undefined> {
  const db = await getDB();
  return db.get("issues", id);
}

export async function clearAllCachedIssues(): Promise<void> {
  const db = await getDB();
  await db.clear("issues");
}

// ─── Sync Queue ──────────────────────────────────────────────────────────

export async function enqueueSync(
  issueId: string,
  type: SyncQueueItem["type"],
  payload: Record<string, unknown>,
  scope: SyncQueueScope,
): Promise<void> {
  const db = await getDB();
  await db.add("syncQueue", {
    type,
    issueId,
    payload,
    createdAt: new Date().toISOString(),
    retries: 0,
    idempotencyKey: isAppendOnly(type) ? crypto.randomUUID() : undefined,
    accountId: scope.accountId,
    redmineBaseUrl: scope.redmineBaseUrl,
  });

  // Try to trigger background sync if supported
  if (typeof window !== "undefined" && "serviceWorker" in navigator && "SyncManager" in window) {
    try {
      // Background Sync API isn't in standard DOM lib types yet.
      const registration = await navigator.serviceWorker.ready as ServiceWorkerRegistration & {
        sync: { register(tag: string): Promise<void> };
      };
      await registration.sync.register("sync-queue");
    } catch (err) {
      console.warn("[OfflineDB] Background sync registration failed:", err);
    }
  }
}

export async function getPendingSyncItems(): Promise<SyncQueueItem[]> {
  const db = await getDB();
  return db.getAll("syncQueue");
}

// The claim must commit before its owner can send the request.
export async function claimSyncItem(
  id: number,
  owner: string,
  retry?: SyncAttentionAction,
): Promise<ClaimedSyncQueueItem | undefined> {
  const db = await getDB();
  const tx = db.transaction("syncQueue", "readwrite");
  const item = await tx.store.get(id) as SyncQueueItem | undefined;

  let claimed: ClaimedSyncQueueItem | undefined;
  if (item && (!item.accountId || !item.redmineBaseUrl)) {
    console.warn(`[SyncQueue] Ignoring unscoped legacy item ${id}`);
    await tx.store.delete(id);
  } else if (item?.accountId && item.redmineBaseUrl) {
    // Only idempotent actions can automatically take over a stale claim.
    const canClaim = retry === undefined
      ? !requiresSyncAttention(item) && (!item.claim || hasStaleClaim(item))
      : matchesAttentionAction(item, retry);
    if (canClaim) {
      if (isAppendOnly(item.type)) item.idempotencyKey ??= crypto.randomUUID();
      item.claim = { owner, at: Date.now() };
      delete item.needsAttention;
      await tx.store.put(item);
      claimed = { ...item, accountId: item.accountId, redmineBaseUrl: item.redmineBaseUrl };
    }
  }

  await tx.done;
  return claimed;
}

export async function finishSyncItem(
  id: number,
  owner: string,
  outcome: "remove" | "release" | "retry" | "attention",
): Promise<void> {
  const db = await getDB();
  const tx = db.transaction("syncQueue", "readwrite");
  const item = await tx.store.get(id) as SyncQueueItem | undefined;
  if (item?.claim?.owner === owner) {
    if (outcome === "remove") {
      await tx.store.delete(id);
    } else {
      if (outcome === "attention") {
        item.needsAttention = true;
      } else {
        delete item.claim;
        if (outcome === "retry") item.retries = (item.retries ?? 0) + 1;
      }
      await tx.store.put(item);
    }
  }
  await tx.done;
}

function matchesAttentionAction(item: SyncQueueItem, action: SyncAttentionAction): boolean {
  return item.accountId === action.accountId
    && item.claim?.owner === action.claimOwner
    && requiresSyncAttention(item);
}

export async function discardSyncItem(action: SyncAttentionAction): Promise<void> {
  const db = await getDB();
  const tx = db.transaction("syncQueue", "readwrite");
  const item = await tx.store.get(action.id) as SyncQueueItem | undefined;
  if (item && matchesAttentionAction(item, action)) {
    await tx.store.delete(action.id);
  }
  await tx.done;
}

export async function clearSyncQueue(): Promise<void> {
  const db = await getDB();
  await db.clear("syncQueue");
}
