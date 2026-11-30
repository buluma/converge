import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/push/subscribe/route";
import { sendPushNotification } from "@/src/lib/push";

const { upsert, findMany, deleteMany, sendNotification, trackFailure } = vi.hoisted(() => ({
  upsert: vi.fn(),
  findMany: vi.fn(),
  deleteMany: vi.fn(),
  sendNotification: vi.fn(),
  trackFailure: vi.fn(),
}));

vi.mock("@/src/lib/auth", () => ({ requireCurrentUser: async () => ({ id: "user-1" }) }));
vi.mock("@/src/lib/db", () => ({
  prisma: { pushSubscription: { upsert, findMany, deleteMany } },
}));
vi.mock("@/src/lib/env", () => ({
  env: { vapidPublicKey: "public", vapidPrivateKey: "private", pushContact: "mailto:ops@example.com" },
}));
vi.mock("@/src/lib/telemetry", () => ({ trackInfo: vi.fn(), trackFailure }));
vi.mock("web-push", () => ({ setVapidDetails: vi.fn(), sendNotification }));

const keys = { p256dh: "p256dh-key", auth: "auth-key" };
const allowed = { id: "allowed", endpoint: "https://fcm.googleapis.com/fcm/send/abc", ...keys };
const disallowed = { id: "disallowed", endpoint: "https://169.254.169.254/latest/meta-data", ...keys };

function subscribe(endpoint: string) {
  return POST(new Request("http://localhost/api/push/subscribe", {
    method: "POST",
    body: JSON.stringify({ endpoint, keys }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  sendNotification.mockResolvedValue(undefined);
});

afterEach(() => vi.useRealTimers());

describe("Web Push subscription endpoints", () => {
  it.each([
    "http://169.254.169.254/latest/meta-data",
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com.evil.com/fcm/send/abc",
    "https://user@fcm.googleapis.com/fcm/send/abc",
    "https://@fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:444/fcm/send/abc",
    "https://[::1]/push",
    "https://notify.windows.com/push",
    "https://wnsnotify.windows.com/push",
    "https://fakepush.apple.com/push",
    "https://sub..push.apple.com/push",
    "https://sub.updates.push.services.mozilla.com/push",
  ])("rejects %s without persisting it", async (endpoint) => {
    expect((await subscribe(endpoint)).status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it.each([
    allowed.endpoint,
    "https://updates.push.services.mozilla.com:443/push",
    "https://region.client.notify.windows.com/push",
    "https://web.push.apple.com/push",
    "https://region.push.apple.com/push",
  ])("persists %s", async (endpoint) => {
    expect((await subscribe(endpoint)).status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: { userId: "user-1", endpoint, ...keys },
    }));
  });
});

describe("Web Push delivery", () => {
  it("deletes disallowed stored endpoints and sends only to allowed endpoints", async () => {
    findMany.mockResolvedValue([disallowed, allowed]);

    await sendPushNotification("user-1", { title: "Title", body: "Body" });

    expect(deleteMany).toHaveBeenCalledWith({
      where: { id: disallowed.id, endpoint: disallowed.endpoint },
    });
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(sendNotification).toHaveBeenCalledWith(
      { endpoint: allowed.endpoint, keys },
      expect.any(String),
      expect.objectContaining({ timeout: expect.any(Number) })
    );
  });

  it("reports a stalled send and destroys its agent at the configured deadline", async () => {
    vi.useFakeTimers();
    findMany.mockResolvedValue([allowed]);
    sendNotification.mockImplementation(() => new Promise(() => {}));

    const delivery = sendPushNotification("user-1", { title: "Title", body: "Body" });
    await vi.advanceTimersByTimeAsync(0);
    const { timeout, agent } = sendNotification.mock.calls[0][2];
    const destroy = vi.spyOn(agent, "destroy");

    await vi.advanceTimersByTimeAsync(timeout - 1);
    expect(trackFailure).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await delivery;

    expect(trackFailure).toHaveBeenCalledWith(expect.objectContaining({
      event: "push.send.failed",
      error: expect.objectContaining({ message: "Web Push delivery timed out" }),
    }));
    expect(destroy).toHaveBeenCalledOnce();
  });
});
