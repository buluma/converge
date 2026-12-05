# Offline Sync Queue

The browser stores offline status changes, assignments, comments, and time
entries in the `syncQueue` object store in IndexedDB (`converge-offline`).
`useOfflineAction()` queues writes when offline and calls the matching API
route directly when online.

Each queued item belongs to the dashboard account and Redmine server active
when it was created. Replay sends that scope to the API. A scope mismatch
returns a marked `409`, and the browser defers the item until its original
scope is active. A `401` also defers the item. Neither response consumes a
retry. Legacy items without a saved scope are discarded when the queue
processes them.

## Browser replay

`lib/sync-queue.ts` flushes on reconnect, on initialization when already
online, and when the service worker receives the `sync-queue` Background Sync
event. It claims each item in IndexedDB before sending it and processes
items sequentially within a flush. Each item uses the same route as an
online write.

| Queued action | Route |
| --- | --- |
| `update_status` | `POST /api/issues/[id]/status` |
| `assign` | `POST /api/issues/[id]/assign` |
| `comment` | `POST /api/issues/[id]/comment` |
| `log_time` | `POST /api/issues/[id]/timelog` |

Comments and time entries append new records, so the queue saves a unique
key for each and sends it as `Idempotency-Key` on every replay. A scoped
legacy comment or time entry without a key gets one when first claimed.

## Server-side replay keys

[`src/lib/replayable-write.ts`](../src/lib/replayable-write.ts) owns the
server-side replay rules shared by the comment and time entry routes,
including scope checks, replay-key handling, and the rate limiter's
unsent marker. The routes supply validation, the Redmine write, and the
response body.

Before sending a keyed write to Redmine, Converge reserves a `pending` row
in the `OfflineReplayKey` table. The row is scoped to the user, canonical
Redmine base URL, Redmine issue ID, action, and idempotency key. Converge
records the result and marks the row `succeeded` after Redmine accepts the
write.

When a repeat reaches the replay-key lookup, a `succeeded` row returns
`200` without another Redmine write. The comment route returns
`{ "ok": true, "issue": null }`. The time entry route returns
`{ "ok": true, "timeEntryId": ... }` with the stored ID or `null`.
A `pending` row can represent an in-flight write or an unconfirmed outcome.
An ordinary repeat of a pending key returns `409` without writing again.
A confirmed retry may proceed with that same pending key.

Converge releases a pending key when the failure establishes that the write
never reached Redmine (`ECONNREFUSED` or `ENOTFOUND`), or when Redmine
returns a `4xx` other than `408` or `429`. A later attempt can reserve the
released key again. The key stays pending for `408`, `429`, `5xx`, and
other failures that leave the write's outcome unconfirmed.

## Retry and uncertain items

For keyed writes, only a `429` from Converge's rate limiter counts as
unsent. The limiter rejects before the reservation and write, and sets
`x-converge-offline-replay-unsent: true`. An unmarked `429`, such as one
from Redmine or a proxy, is uncertain. The server also marks failures
known to have never reached Redmine as unsent. The queue releases the
browser claim on an unsent response so it can try again on a later flush
without consuming a retry. Status changes and assignments have no replay
key and still treat any `429` as unsent.

A keyed item with an uncertain outcome, such as a `409` for a pending
key or an unmarked `5xx`, stays in IndexedDB and is skipped by automatic
flushes. A Redmine `408` keeps the server key pending but counts as an
ordinary browser failure. If the next flush receives a `409` for that
pending key, the browser puts the item on hold. Comments and time entries
with stale browser claims also need attention because the earlier flush
may have sent them. The **Offline
actions needing attention** panel lists these items for the signed-in
account. Check the issue in Redmine before choosing **Retry**. If the
comment or time entry is already present, **Discard** removes the local
item. Confirming **Retry** reuses the saved `Idempotency-Key` and adds
`x-converge-offline-replay-confirmed: true`.

Successful items are removed. Other failures that count toward the retry
cap are retried on later flushes. The queue allows three retries and
removes the item on the fourth counted failure.

## Testing

### Test Offline Mode

`navigator.onLine` is read-only in real browsers — assigning to it does nothing. Use genuine offline control instead:

- **Chrome DevTools:** Network tab → Throttling → **Offline**. Switch back to **No throttling** (or **Online**) to restore connectivity.
- **Playwright (e2e):** `await context.setOffline(true)` / `await context.setOffline(false)`.

### Verify Queue Persistence

1. Go offline
2. Perform an action (e.g., update issue status)
3. Close browser
4. Reopen browser
5. Check IndexedDB - items should persist

### Test Background Sync

1. Register service worker
2. Go offline
3. Perform actions
4. Go online
5. Check Network tab for the direct API calls `processSyncItem` makes
