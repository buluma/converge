import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { discardSyncItem, getPendingSyncItems } from "@/lib/offline-db";
import { processSyncQueue } from "@/lib/sync-queue";
import { OfflineAccountProvider } from "@/src/components/OfflineAccountProvider";
import { SyncQueueInitializer } from "@/src/components/SyncQueueInitializer";

vi.mock("@/lib/offline-db", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/offline-db")>(),
  discardSyncItem: vi.fn().mockResolvedValue(undefined),
  getPendingSyncItems: vi.fn(),
}));

vi.mock("@/lib/sync-queue", () => ({
  attachSyncQueueTriggers: vi.fn(),
  processSyncQueue: vi.fn().mockResolvedValue({ synced: 0, failed: 0 }),
}));

it("shows the current account's attention items and requires confirmation to retry", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const item = {
    id: 1,
    type: "comment" as const,
    issueId: "123",
    payload: { comment: "Test comment" },
    createdAt: new Date().toISOString(),
    retries: 0,
    accountId: "u1",
    redmineBaseUrl: "https://redmine.example.com",
    needsAttention: true,
    claim: { owner: "worker", at: Date.now() },
  };
  vi.mocked(getPendingSyncItems).mockResolvedValue([
    item,
    { ...item, id: 2, accountId: "u2", payload: { comment: "Other account" } },
  ]);
  const target = { id: 1, accountId: "u1", claimOwner: "worker" };

  try {
    render(
      <OfflineAccountProvider userId="u1">
        <SyncQueueInitializer />
      </OfflineAccountProvider>,
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText("Test comment")).toBeVisible();
    expect(screen.queryByText("Other account")).toBeNull();
    vi.mocked(processSyncQueue).mockClear();

    fireEvent.click(retry);
    expect(processSyncQueue).not.toHaveBeenCalled();
    fireEvent.click(retry);
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("confirming the entry is missing"));
    expect(processSyncQueue).toHaveBeenCalledExactlyOnceWith(target);
    await waitFor(() => expect(retry).toBeEnabled());

    vi.mocked(getPendingSyncItems).mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(discardSyncItem).toHaveBeenCalledExactlyOnceWith(target);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Discard" })).toBeNull());
  } finally {
    confirm.mockRestore();
  }
});
