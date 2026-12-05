import {
  getPendingSyncItems,
  claimSyncItem,
  finishSyncItem,
  type ClaimedSyncQueueItem,
  type SyncAttentionAction,
} from "@/lib/offline-db";
import {
  OFFLINE_ACCOUNT_HEADER,
  OFFLINE_REDMINE_BASE_URL_HEADER,
  OFFLINE_SCOPE_MISMATCH_HEADER,
  OFFLINE_REPLAY_UNSENT_HEADER,
  OFFLINE_REPLAY_CONFIRMED_HEADER,
} from "@/src/lib/offline-scope-headers";
import { isUnsentReplayError, replayNetworkCode } from "@/src/lib/offline-replay-errors";

const MAX_RETRIES = 3;

// "Development" — same default used for the quick-log form
// (app/issues/[id]/page.tsx) and the local-issue timelog route.
const DEFAULT_LOG_TIME_ACTIVITY_ID = 31;

type ReplayResult = "success" | "deferred" | "unsent" | "uncertain" | "failed";

async function processSyncItem(item: ClaimedSyncQueueItem, confirmed: boolean): Promise<ReplayResult> {
  const headers = new Headers({
    "Content-Type": "application/json",
    [OFFLINE_ACCOUNT_HEADER]: item.accountId,
    [OFFLINE_REDMINE_BASE_URL_HEADER]: item.redmineBaseUrl,
  });
  if (item.idempotencyKey) headers.set("Idempotency-Key", item.idempotencyKey);
  if (confirmed) headers.set(OFFLINE_REPLAY_CONFIRMED_HEADER, "true");

  let endpoint: string;
  let payload = item.payload;
  switch (item.type) {
    case "update_status":
      endpoint = "status";
      break;
    case "assign":
      endpoint = "assign";
      break;
    case "comment":
      endpoint = "comment";
      break;
    case "log_time": {
      // Normalize items enqueued by a pre-fix build of the app: they were
      // written for /api/time-entries' shape ({hours, comments}, often
      // without activityId at all) and would otherwise fail
      // timeLogSchema validation against the real route below. Leaves
      // already-correct payloads (comment, activityId present) untouched.
      const normalizedPayload: Record<string, unknown> = {
        ...payload,
        comment: payload.comment ?? payload.comments,
        activityId: payload.activityId ?? DEFAULT_LOG_TIME_ACTIVITY_ID,
      };
      delete normalizedPayload.comments;
      payload = normalizedPayload;
      endpoint = "timelog";
      break;
    }
    default:
      console.warn(`[SyncQueue] Unknown type: ${item.type}`);
      return "success"; // Remove unknown types
  }

  const body = JSON.stringify(payload);
  try {
    const res = await fetch(`/api/issues/${item.issueId}/${endpoint}`, {
      method: "POST",
      headers,
      body,
    });
    if (res.ok) return "success";
    if (res.status === 401 || res.headers.get(OFFLINE_SCOPE_MISMATCH_HEADER) === "true") return "deferred";
    if (res.headers.get(OFFLINE_REPLAY_UNSENT_HEADER) === "true") return "unsent";
    if (item.idempotencyKey) {
      // Only Converge's own limiter marks its 429 unsent. A 429 from Redmine
      // or a proxy may follow the write, and a 409 means an earlier attempt
      // with this key is unconfirmed.
      if (res.status === 429 || res.status === 409) return "uncertain";
    } else if (res.status === 429) {
      return "unsent";
    }
    return res.status >= 400 && res.status < 500 ? "failed" : "uncertain";
  } catch (error) {
    console.error(`[SyncQueue] Item ${item.id} failed:`, error);
    if (isUnsentReplayError(error) || (error instanceof TypeError && !replayNetworkCode(error))) {
      return "unsent";
    }
    return "uncertain";
  }
}

export async function processSyncQueue(retry?: SyncAttentionAction): Promise<{
  synced: number;
  failed: number;
}> {
  const ids = retry ? [retry.id] : (await getPendingSyncItems()).map((item) => item.id).filter((id) => id !== undefined);
  const owner = crypto.randomUUID();
  let synced = 0;
  let failed = 0;

  for (const id of ids) {
    const item = await claimSyncItem(id, owner, retry);
    if (!item) continue;

    const result = await processSyncItem(item, Boolean(retry));
    if (result === "success") {
      await finishSyncItem(id, owner, "remove");
      synced++;
    } else if (result === "deferred" || result === "unsent") {
      await finishSyncItem(id, owner, result === "deferred" && retry ? "attention" : "release");
    } else if (result === "uncertain") {
      // Status and assignment can retry on the next flush without using the 4xx retry budget.
      await finishSyncItem(id, owner, item.idempotencyKey ? "attention" : "release");
      if (item.idempotencyKey) failed++;
    } else if (item.retries >= MAX_RETRIES) {
      await finishSyncItem(id, owner, "remove"); // Remove permanently failed items
      failed++;
    } else {
      await finishSyncItem(id, owner, "retry");
    }
  }

  return { synced, failed };
}

export function attachSyncQueueTriggers(): () => void {
  if (typeof window === "undefined") return () => {};
  const onOnline = () => {
    console.log("[SyncQueue] Online detected, processing queue...");
    void processSyncQueue().catch(console.error);
  };
  window.addEventListener("online", onOnline);
  return () => window.removeEventListener("online", onOnline);
}
