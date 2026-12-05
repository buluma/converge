import { CacheFirst, ExpirationPlugin, StaleWhileRevalidate } from "serwist";
import type { RouteMatchCallbackOptions } from "serwist";

function isPublicAssetRequest({ request, sameOrigin, url }: RouteMatchCallbackOptions) {
  return sameOrigin
    && url.pathname !== "/api"
    && !url.pathname.startsWith("/api/")
    && request.mode !== "navigate"
    && request.destination !== "document"
    && !request.headers.has("RSC")
    && !url.searchParams.has("_rsc");
}

export const runtimeCaching = [
  {
    matcher: (options: RouteMatchCallbackOptions) =>
      isPublicAssetRequest(options) && options.url.pathname.startsWith("/_next/static/"),
    handler: new CacheFirst({
      cacheName: "converge-next-static",
      plugins: [new ExpirationPlugin({ maxEntries: 128, maxAgeSeconds: 7 * 24 * 60 * 60 })],
    }),
  },
  {
    matcher: (options: RouteMatchCallbackOptions) =>
      isPublicAssetRequest(options) && (
        (options.request.destination === "font" && /\.(?:eot|otf|ttc|ttf|woff2?)$/i.test(options.url.pathname))
        || (options.request.destination === "image" && /\.(?:avif|gif|ico|jpe?g|png|svg|webp)$/i.test(options.url.pathname))
        || options.url.pathname === "/favicon.ico"
        || options.url.pathname.startsWith("/icons/")
      ),
    handler: new StaleWhileRevalidate({
      cacheName: "converge-public-media",
      plugins: [new ExpirationPlugin({ maxEntries: 64, maxAgeSeconds: 7 * 24 * 60 * 60 })],
    }),
  },
];
