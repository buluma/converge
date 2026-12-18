import { expect, it, vi } from "vitest";

const readThread = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/src/lib/session", () => ({ getSessionUserId: async () => "me" }));
vi.mock("@/src/lib/rbac", () => ({ hasPermission: async () => false }));
vi.mock("@/src/lib/db", () => ({
  prisma: { userRedmineCredential: { findUnique: async () => null }, wakaTimeDailySummary: { findFirst: async () => null } },
}));
vi.mock("@/src/lib/assistant/history", () => ({ listThreads: async () => [{ id: "latest", title: "Latest" }], readThread }));
vi.mock("../chat-client", () => ({ ChatInterface: () => null }));
import ChatPage from "../page";

it("ignores a repeated thread parameter instead of querying with an array", async () => {
  await ChatPage({ searchParams: Promise.resolve({ thread: ["a", "b"] as unknown as string }) });
  expect(readThread).toHaveBeenCalledWith("me", "latest");
});
