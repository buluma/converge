# Offline Sync Queue

On an issue page, a status change, reassignment, comment or time entry made while the browser is offline is queued in IndexedDB and sent when the connection returns. Online, the same actions post straight to their API routes.

## What is queued

`useOfflineAction()` (`src/hooks/useOfflineAction.ts`) checks `navigator.onLine`. Offline, it calls `enqueueSync()` (`lib/offline-db.ts`), which adds an item to the `syncQueue` store of the `converge-offline` database:

| `type`          | Route it replays to             | Idempotency-Key |
| --------------- | ------------------------------- | --------------- |
| `update_status` | `POST /api/issues/[id]/status`  | no              |
| `assign`        | `POST /api/issues/[id]/assign`  | no              |
| `comment`       | `POST /api/issues/[id]/comment` | yes             |
| `log_time`      | `POST /api/issues/[id]/timelog` | yes             |

Comments and time entries append to Redmine, so sending one twice would duplicate it. They get an Idempotency-Key when queued. Setting a status or assignee twice is harmless, so those have none.

Each item is bound to the signed-in account and the Redmine base URL it was made for. An action without both is not queued. Items from before scoping existed are deleted on the next flush, because their owner cannot be established.

## When the queue is sent

- on the browser's `online` event (`attachSyncQueueTriggers()` in `lib/sync-queue.ts`)
- when a signed-in page loads online (`SyncQueueInitializer`)
- through Background Sync: `enqueueSync()` registers the `sync-queue` tag where supported, and the service worker (`app/sw.ts`) runs the queue when it fires
- when the user retries an item that needs attention (below)

`processSyncQueue()` sends items one at a time. Before sending, it claims the item with an owner and a timestamp, so two tabs or a tab and the service worker cannot send the same item at once. A claim older than five minutes can be taken over for status and assign. For comments and time entries it means an earlier send may have reached Redmine, so the item needs attention instead.

Each replay sends the item's account and Redmine base URL in the `x-converge-offline-account-id` and `x-converge-offline-redmine-base-url` headers, and its Idempotency-Key if it has one.

## What happens to each result

| Result                                                                                                                                                     | Queue action                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| success                                                                                                                                                    | removed                                             |
| `401`, or `409` with `x-converge-offline-scope-mismatch` (another account or server is active)                                                             | kept for its own scope, without using a retry       |
| unsent: `x-converge-offline-replay-unsent: true`, a `429` for status or assign, or a request that never left (`ECONNREFUSED`, `ENOTFOUND`, a failed fetch) | kept, without using a retry                         |
| comment or time entry with an unconfirmed outcome: `5xx`, `409`, a `429` not marked unsent, or a network failure after sending                             | held for the user (needs attention)                 |
| any other failure                                                                                                                                          | retried on the next flush; removed after 4 failures |

Only Converge's own rate limiter marks its `429` as unsent. A `429` from Redmine or a proxy may come after the write, so for a keyed item it is uncertain.

## Items that need attention

The **Offline actions needing attention** panel (`src/components/SyncQueueInitializer.tsx`) lists the current account's held comments and time entries. **Retry** first asks the user to check the issue in Redmine and confirm the entry is missing, then resends it with `x-converge-offline-replay-confirmed: true` and the same Idempotency-Key. **Discard** removes it.

## Server side

`runReplayableWrite()` in `src/lib/replayable-write.ts` owns the server half for the comment and time log routes:

1. It checks the queued account and Redmine server against the session, and answers a mismatch with `409` and `x-converge-offline-scope-mismatch`.
2. It allows each user 20 writes a minute on each route. A rejected request gets `429` with `x-converge-offline-replay-unsent: true`, since nothing was written.
3. With an Idempotency-Key, it reserves an `OfflineReplayKey` row, scoped by user, Redmine base URL, issue, action and key, before writing (`src/lib/offline-replay-keys.ts`). A key that already succeeded returns the stored result without writing again. A key still pending returns `409` unless the request carries the confirm header.
4. After Redmine accepts the write, the key is marked succeeded with the response to replay. If the write fails in a way that cannot have reached Redmine (`ECONNREFUSED`, `ENOTFOUND`, or a Redmine `4xx` other than `408` and `429`), the key is released so the queue can resend. Otherwise it stays pending.

The status and assign routes check the queued scope the same way but keep no replay keys.

## Testing

`navigator.onLine` is read-only in real browsers, so use genuine offline control:

- **Chrome DevTools:** Network tab → Throttling → **Offline**, then back to **No throttling**.
- **Playwright (e2e):** `await context.setOffline(true)` / `await context.setOffline(false)`.

To see the queue, open DevTools → Application → IndexedDB → `converge-offline` → `syncQueue`. Queued items survive a browser restart. Going back online, the Network tab shows each item posted to its route.
