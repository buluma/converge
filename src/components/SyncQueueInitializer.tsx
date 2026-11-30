"use client";

import { useEffect, useState } from "react";
import { discardSyncItem, getPendingSyncItems, requiresSyncAttention, type SyncQueueItem } from "@/lib/offline-db";
import { attachSyncQueueTriggers, processSyncQueue } from "@/lib/sync-queue";
import { useOfflineAccountId } from "@/src/components/OfflineAccountProvider";

export function SyncQueueInitializer() {
  const accountId = useOfflineAccountId();
  const [items, setItems] = useState<SyncQueueItem[]>([]);
  const [busyId, setBusyId] = useState<number>();
  const [error, setError] = useState("");

  useEffect(attachSyncQueueTriggers, []);

  useEffect(() => {
    if (!accountId) return;
    let active = true;
    const refresh = async () => {
      const pending = await getPendingSyncItems();
      if (active) setItems(pending.filter(requiresSyncAttention));
    };
    void refresh().catch(console.error);
    if (navigator.onLine) {
      void processSyncQueue().then(refresh).catch(console.error);
    }
    // IndexedDB changes may come from another tab or the service worker.
    const timer = window.setInterval(() => void refresh().catch(console.error), 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [accountId]);

  const visibleItems = items.filter((item) => item.accountId === accountId && item.redmineBaseUrl);
  if (!accountId || (!visibleItems.length && !error)) return null;

  async function resolveItem(item: SyncQueueItem, action: "retry" | "discard") {
    if (!accountId || item.id === undefined || !item.claim) return;
    if (action === "retry" && !window.confirm(
      `Retry only after checking issue #${item.issueId} on ${item.redmineBaseUrl} and confirming the entry is missing. Have you checked Redmine?`,
    )) return;

    const target = { id: item.id, accountId, claimOwner: item.claim.owner };
    setBusyId(item.id);
    setError("");
    try {
      if (action === "retry") {
        await processSyncQueue(target);
      } else {
        await discardSyncItem(target);
      }
      setItems((await getPendingSyncItems()).filter(requiresSyncAttention));
    } catch {
      setError("Could not update the offline queue. Try again.");
    } finally {
      setBusyId(undefined);
    }
  }

  return (
    <section aria-label="Offline actions needing attention" className="fixed bottom-4 right-4 z-50 max-h-[50vh] max-w-sm overflow-auto rounded-lg border bg-background p-4 shadow-lg">
      <h2 className="font-semibold">Offline actions needing attention</h2>
      {error && <p role="alert">{error}</p>}
      <ul className="space-y-3">
        {visibleItems.map((item) => (
          <li key={item.id}>
            <p>{item.type === "comment" ? "Comment" : "Time entry"} on issue #{item.issueId}</p>
            <p className="break-all text-sm">{item.redmineBaseUrl}</p>
            <p className="break-words text-sm">
              {String(item.payload.comment ?? item.payload.comments ?? "")}
              {item.type === "log_time" && ` (${item.payload.hours} hours)`}
            </p>
            <div className="flex gap-3">
              <button type="button" className="underline" disabled={busyId !== undefined} onClick={() => void resolveItem(item, "retry")}>Retry</button>
              <button type="button" className="underline" disabled={busyId !== undefined} onClick={() => void resolveItem(item, "discard")}>Discard</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
