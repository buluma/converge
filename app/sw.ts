import type { PrecacheEntry, PrecacheFallbackEntry, SerwistGlobalConfig } from "serwist";
import { NetworkOnly, PrecacheFallbackPlugin, Serwist } from "serwist";
import { runtimeCaching } from "./sw-runtime-caching";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

import { processSyncQueue } from "../lib/sync-queue";

declare let self: ServiceWorkerGlobalScope;
declare let clients: Clients;

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching,
});

const offlineFallback = {
  url: "/~offline",
  matcher({ request }: { request: Request }) {
    return request.destination === "document";
  },
} satisfies PrecacheFallbackEntry;

// Document requests still need a strategy to serve the precached offline page.
serwist.registerCapture(offlineFallback.matcher, new NetworkOnly({
  plugins: [new PrecacheFallbackPlugin({ fallbackUrls: [offlineFallback], serwist })],
}));

serwist.addEventListeners();

// Runtime cache names used by @serwist/next's defaultCache before this worker.
const legacyRuntimeCacheNames = new Set([
  "google-fonts-webfonts",
  "google-fonts-stylesheets",
  "static-font-assets",
  "static-image-assets",
  "next-static-js-assets",
  "next-image",
  "static-audio-assets",
  "static-video-assets",
  "static-js-assets",
  "static-style-assets",
  "next-data",
  "static-data-assets",
  "apis",
  "pages-rsc-prefetch",
  "pages-rsc",
  "pages",
  "others",
  "cross-origin",
]);

const runtimeCacheNames = new Set(runtimeCaching.map(({ handler }) => handler.cacheName));

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(
    names
      .filter((name) => legacyRuntimeCacheNames.has(name) && !runtimeCacheNames.has(name))
      .map((name) => caches.delete(name))
  )));
});

// Background Sync support
self.addEventListener("sync", (event) => {
  if (event.tag === "sync-queue") {
    event.waitUntil(
      processSyncQueue()
        .catch((err) => {
          console.error("[SW] Background sync failed:", err);
        })
    );
  }
});

// Push Notification support
self.addEventListener("push", (event) => {
  if (!(self.Notification && self.Notification.permission === "granted")) {
    return;
  }

  const data = event.data?.json() ?? {};
  const { title, body, icon, badge, data: extraData } = data.notification || {};

  event.waitUntil(
    self.registration.showNotification(title || "Redmine Update", {
      body: body || "You have a new update in your dashboard.",
      icon: icon || "/icons/icon-192x192.png",
      badge: badge || "/icons/badge-72x72.png",
      data: extraData || {},
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = data.url || "/";

  event.waitUntil(
    clients.matchAll({ type: "window" }).then((clientList) => {
      for (const client of clientList) {
        if (client.url === url && "focus" in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(url);
      }
    })
  );
});
