import { Agent } from "node:https";
import { sendNotification, setVapidDetails } from "web-push";
import { env } from "./env";
import { prisma } from "./db";
import { trackInfo, trackFailure } from "./telemetry";
import { isAllowedPushEndpoint } from "./push-endpoint";

const deliveryTimeoutMs = 10_000;

// Initialize VAPID only when keys are present
const vapidConfigured = Boolean(env.vapidPublicKey && env.vapidPrivateKey);
if (vapidConfigured) {
  setVapidDetails(env.pushContact, env.vapidPublicKey, env.vapidPrivateKey);
}

interface PushNotificationOptions {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  data?: Record<string, unknown>;
}

export async function sendPushNotification(
  userId: string,
  options: PushNotificationOptions
) {
  const subscriptions = await prisma.pushSubscription.findMany({
    where: { userId },
  });

  if (!vapidConfigured || subscriptions.length === 0) return;

  const payload = JSON.stringify({
    notification: {
      title: options.title,
      body: options.body,
      icon: options.icon || "/icons/icon-192x192.png",
      badge: options.badge || "/icons/badge-72x72.png",
      data: options.data || {},
    },
  });

  const results = await Promise.allSettled(
    subscriptions.map(async (sub) => {
      if (!isAllowedPushEndpoint(sub.endpoint)) {
        await prisma.pushSubscription.deleteMany({ where: { id: sub.id, endpoint: sub.endpoint } });
        return;
      }

      const agent = new Agent();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // web-push's socket timeout measures inactivity. Also cap total delivery time.
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Web Push delivery timed out")), deliveryTimeoutMs);
        });
        const delivery = sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth,
            },
          },
          payload,
          { agent, timeout: deliveryTimeoutMs }
        );
        await Promise.race([delivery, deadline]);
      } catch (error: unknown) {
        const pushError = error as { statusCode?: number };
        if (pushError.statusCode === 404 || pushError.statusCode === 410) {
          trackInfo("push.subscription.expired", { userId });
          await prisma.pushSubscription.delete({ where: { id: sub.id } });
        } else {
          trackFailure({ event: "push.send.failed", error, metricName: "push_send_failed" });
        }
      } finally {
        clearTimeout(timer);
        agent.destroy();
      }
    })
  );

  return results;
}
