import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";

function req(opts: {
  method?: string;
  cookie?: string;
  origin?: string;
  referer?: string;
  host?: string;
  path?: string;
}): NextRequest {
  const headers = new Headers();
  headers.set("host", opts.host ?? "dash.example.com");
  if (opts.cookie) headers.set("cookie", opts.cookie);
  if (opts.origin) headers.set("origin", opts.origin);
  if (opts.referer) headers.set("referer", opts.referer);
  return new NextRequest(`https://dash.example.com${opts.path ?? "/api/issues/1/status"}`, {
    method: opts.method ?? "POST",
    headers,
  });
}

// Valid unexpired session token so the proxy's page-auth branch doesn't redirect
// GET requests it lets through. Format: userId.exp.sig.
const VALID_TOKEN = `rd_session=u1.${Math.floor(Date.now() / 1000) + 3600}.sig`;

describe("proxy CSRF guard for /api mutations", () => {
  it("allows a GET API request regardless of origin", () => {
    const res = proxy(req({ method: "GET", cookie: VALID_TOKEN, origin: "https://evil.com" }));
    expect(res.status).toBe(200);
  });

  it("blocks a cookie-auth API mutation from a cross-origin page", () => {
    const res = proxy(req({ method: "POST", cookie: VALID_TOKEN, origin: "https://evil.com" }));
    expect(res.status).toBe(403);
  });

  it("allows a same-origin cookie-auth API mutation", () => {
    const res = proxy(req({ method: "POST", cookie: VALID_TOKEN, origin: "https://dash.example.com" }));
    expect(res.status).toBe(200);
  });

  it("skips the check for bearer/api-key requests (no session cookie)", () => {
    const res = proxy(req({ method: "POST", origin: "https://evil.com" }));
    expect(res.status).toBe(200);
  });

  it("allows an API mutation with no Origin/Referer (non-browser context)", () => {
    const res = proxy(req({ method: "POST", cookie: VALID_TOKEN }));
    expect(res.status).toBe(200);
  });

  it("blocks a cross-origin referer when Origin is absent", () => {
    const res = proxy(req({ method: "POST", cookie: VALID_TOKEN, referer: "https://evil.com/x" }));
    expect(res.status).toBe(403);
  });

  it("treats a malformed Origin as hostile", () => {
    const res = proxy(req({ method: "POST", cookie: VALID_TOKEN, origin: "not a url" }));
    expect(res.status).toBe(403);
  });
});

describe("proxy page auth", () => {
  it("redirects an anonymous page request to /login", () => {
    const res = proxy(req({ method: "GET", path: "/" }));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://dash.example.com/login");
  });

  // The service worker precaches /~offline as its navigation fallback. If it
  // redirects, the cached entry is a redirect/login page and the fallback
  // fails with Serwist "no-response" instead of rendering.
  it("serves the /~offline fallback page without a session", () => {
    const res = proxy(req({ method: "GET", path: "/~offline" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("proxy CSP nonce (CON-92)", () => {
  const CSP = "Content-Security-Policy-Report-Only";
  const nonceOf = (policy: string | null) => policy?.match(/'nonce-([^']+)'/)?.[1];

  it("sends a nonce policy on a signed-in page and hands Next.js the same nonce on the request", () => {
    const res = proxy(req({ method: "GET", cookie: VALID_TOKEN, path: "/issues/42" }));
    const policy = res.headers.get(CSP);
    const nonce = nonceOf(policy);
    expect(nonce).toBeTruthy();
    expect(policy).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
    // NextResponse.next({ request: { headers } }) forwards overridden request headers as x-middleware-request-*.
    expect(res.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(nonceOf(res.headers.get(`x-middleware-request-${CSP.toLowerCase()}`))).toBe(nonce);
  });

  it("sends it on the public login page too", () => {
    const res = proxy(req({ method: "GET", path: "/login" }));
    expect(nonceOf(res.headers.get(CSP))).toBeTruthy();
  });

  it("uses a fresh nonce for every response", () => {
    const a = nonceOf(proxy(req({ method: "GET", cookie: VALID_TOKEN, path: "/" })).headers.get(CSP));
    const b = nonceOf(proxy(req({ method: "GET", cookie: VALID_TOKEN, path: "/" })).headers.get(CSP));
    expect(a).not.toBe(b);
  });

  it("replaces an x-nonce the client sent", () => {
    const request = req({ method: "GET", cookie: VALID_TOKEN, path: "/" });
    request.headers.set("x-nonce", "attacker-chosen");
    const res = proxy(request);
    expect(res.headers.get("x-middleware-request-x-nonce")).not.toBe("attacker-chosen");
    expect(res.headers.get(CSP)).not.toContain("attacker-chosen");
  });

  it("sends no page policy on API responses, so the attachment route's own policy stands alone", () => {
    const res = proxy(req({ method: "GET", cookie: VALID_TOKEN, path: "/api/issues/1/attachments/2" }));
    expect(res.headers.get(CSP)).toBeNull();
    expect(res.headers.get("x-middleware-request-x-nonce")).toBeNull();
  });

  it("sends none on a redirect to the login page", () => {
    const res = proxy(req({ method: "GET", path: "/issues/42" }));
    expect(res.status).toBe(307);
    expect(res.headers.get(CSP)).toBeNull();
  });
});
