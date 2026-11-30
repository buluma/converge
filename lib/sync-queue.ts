import {
  getPendingSyncItems,
  claimSyncItem,
  finishSyncItem,
  isAppendOnly,
  type SyncQueueItem,
} from "@/lib/offline-db";
import {
  IDEMPOTENCY_HEADER,
  OFFLINE_ACCOUNT_HEADER,
  OFFLINE_REDMINE_BASE_URL_HEADER,
  OFFLINE_SCOPE_MISMATCH_HEADER,
  OFFLINE_NEVER_REACHED_HEADER,
  isNeverReachedError,
} from "@/src/lib/offline-scope-headers";

const MAX_RETRIES = 3;
const DEFAULT_LOG_TIME_ACTIVITY_ID = 31;

const routeByType = {
  update_status: "status",
  assign: "assign",
  comment: "comment",
  log_time: "timelog",
};

async function processSyncItem(item: SyncQueueItem) {
  const route = routeByType[item.type];
  if (!route) return "remove";

  const headers = {
    "Content-Type": "application/json",
    [OFFLINE_ACCOUNT_HEADER]: item.accountId!,
    [OFFLINE_REDMINE_BASE_URL_HEADER]: item.redmineBaseUrl!,
    ...(isAppendOnly(item) && { [IDEMPOTENCY_HEADER]: item.idempotencyKey! }),
  };
  const payload = { ...item.payload };
  if (item.type === "log_time") {
    payload.comment = payload.comment ?? payload.comments;
    payload.activityId = payload.activityId ?? DEFAULT_LOG_TIME_ACTIVITY_ID;
    delete payload.comments;
  }

  try {
    const res = await fetch(`/api/issues/${item.issueId}/${route}`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    if (res.status === 401 || res.headers.get(OFFLINE_SCOPE_MISMATCH_HEADER) === "true") {
      return "defer";
    }
    if (res.ok) return "remove";
    if (res.headers.get(OFFLINE_NEVER_REACHED_HEADER) === "true") return "retry";
    if (res.status >= 500 || isAppendOnly(item)) return "attention";
    return "retry";
  } catch (error) {
    console.error(`[SyncQueue] Item ${item.id} failed:`, error);
    return isNeverReachedError(error) ? "retry" : "attention";
  }
}

export async function processSyncQueue(): Promise<{ synced: number; failed: number }> {
  const items = await getPendingSyncItems();
  let synced = 0;
  let failed = 0;

  for (const { id } of items) {
    if (id === undefined) continue;
    const item = await claimSyncItem(id);
    if (!item?.claim) continue;

    const outcome = await processSyncItem(item);
    const exhausted = outcome === "retry" && !isAppendOnly(item) && item.retries >= MAX_RETRIES;
    await finishSyncItem(id, item.claim.claimant, exhausted ? "remove" : outcome);
    if (outcome === "remove") synced++;
    if (outcome === "attention" || exhausted) failed++;
  }

  return { synced, failed };
}
