import type { RouteMatchCallbackOptions } from "serwist";
import { describe, expect, it } from "vitest";
import { runtimeCaching } from "../sw-runtime-caching";

function matches(
  path: string,
  request: Partial<Pick<Request, "mode" | "destination" | "headers">> = {},
) {
  const origin = "https://converge.example";
  const url = new URL(path, origin);

  return runtimeCaching.some(({ matcher }) => matcher({
    url,
    sameOrigin: url.origin === origin,
    request: { mode: "same-origin", destination: "", headers: new Headers(), ...request },
  } as RouteMatchCallbackOptions));
}

describe("service worker runtime caching", () => {
  it("matches same-origin Next.js assets, fonts, images and icons", () => {
    expect(matches("/_next/static/chunks/app.js")).toBe(true);
    expect(matches("/fonts/app.woff2", { destination: "font" })).toBe(true);
    expect(matches("/logo.png", { destination: "image" })).toBe(true);
    expect(matches("/icons/icon-512x512.png")).toBe(true);
  });

  it("excludes APIs even when the request looks like an asset", () => {
    expect(matches("/api/tickets")).toBe(false);
    expect(matches("/api/attachment.png", { destination: "image" })).toBe(false);
  });

  it("excludes both navigation modes and document destinations", () => {
    expect(matches("/tickets", { mode: "navigate", destination: "document" })).toBe(false);
    expect(matches("/_next/static/chunks/app.js", { mode: "navigate" })).toBe(false);
    expect(matches("/_next/static/chunks/app.js", { destination: "document" })).toBe(false);
  });

  it("excludes RSC headers and query parameters even on asset paths", () => {
    expect(matches("/_next/static/chunks/app.js", { headers: new Headers({ RSC: "1" }) })).toBe(false);
    expect(matches("/_next/static/chunks/app.js?_rsc=test")).toBe(false);
  });

  it("excludes cross-origin assets and ordinary page data", () => {
    expect(matches("https://other.example/_next/static/chunks/app.js")).toBe(false);
    expect(matches("/tickets")).toBe(false);
    expect(matches("/_next/data/build/tickets.json")).toBe(false);
  });
});
