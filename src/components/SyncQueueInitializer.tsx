"use client";

import { useEffect, useState } from "react";
import { getPendingSyncItems, syncItemNeedsAttention, type SyncQueueItem } from "@/lib/offline-db";
import { processSyncQueue } from "@/lib/sync-queue";
import { useOfflineAccountId } from "@/src/components/OfflineAccountProvider";

const actionLabels = {
  comment: "Comment",
  log_time: "Time entry",
  update_status: "Status update",
  assign: "Assignment",
};

export function SyncQueueInitializer() {
  const accountId = useOfflineAccountId();
  const [items, setItems] = useState<SyncQueueItem[]>([]);

  useEffect(() => {
    if (!accountId) return;
    let active = true;

    async function refresh() {
      try {
        const queued = await getPendingSyncItems();
        if (active) setItems(queued.filter(syncItemNeedsAttention));
      } catch (error) {
        console.error("[SyncQueue] Could not read queued actions:", error);
      }
    }

    async function flush() {
      try {
        if (navigator.onLine) await processSyncQueue();
      } catch (error) {
        console.error("[SyncQueue] Could not process queued actions:", error);
      } finally {
        await refresh();
      }
    }

    void flush();
    // Also pick up changes written by other tabs or the service worker.
    const timer = window.setInterval(refresh, 5_000);
    window.addEventListener("online", flush);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("online", flush);
      window.removeEventListener("focus", refresh);
    };
  }, [accountId]);

  const visible = items.filter((item) => accountId && item.accountId === accountId);
  if (visible.length === 0) return null;

  return (
    <section role="status" className="border-b border-amber-500 bg-amber-50 px-4 py-2 text-amber-950">
      <p>Offline changes need attention. Check Redmine before submitting them again.</p>
      <ul className="list-inside list-disc">
        {visible.map((item) => (
          <li key={item.id}>
            {actionLabels[item.type]} for issue {item.issueId} on {item.redmineBaseUrl}
          </li>
        ))}
      </ul>
    </section>
  );
}
