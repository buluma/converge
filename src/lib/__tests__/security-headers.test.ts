import { describe, expect, it } from "vitest";
import nextConfig from "@/next.config";
import { contentSecurityPolicy, createCspNonce, CSP_HEADER, cspReportUri, securityHeaders } from "@/src/lib/security-headers";

function header(headers: { key: string; value: string }[], key: string) {
  return headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;
}

describe("Next.js response headers", () => {
  it("disables caching only for API routes and keeps security headers on all routes", async () => {
    const rules = await nextConfig.headers?.();

    expect(rules).toContainEqual({
      source: "/api/:path*",
      headers: expect.arrayContaining([{ key: "Cache-Control", value: "private, no-store" }]),
    });
    expect(rules).toContainEqual({
      source: "/:path*",
      headers: expect.arrayContaining(securityHeaders()),
    });
    for (const rule of rules ?? []) {
      if (rule.source === "/api/:path*") continue;
      expect(header(rule.headers, "Cache-Control")).toBeUndefined();
    }
  });
});

describe("securityHeaders", () => {
  it("sets nosniff, same-origin framing and a referrer policy", () => {
    const headers = securityHeaders();
    expect(header(headers, "X-Content-Type-Options")).toBe("nosniff");
    // Attachment PDFs are previewed in a same-origin iframe, so DENY would break them.
    expect(header(headers, "X-Frame-Options")).toBe("SAMEORIGIN");
    expect(header(headers, "Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  });

  it("leaves the CSP to proxy.ts, which needs a nonce per request", () => {
    const headers = securityHeaders();
    expect(header(headers, "Content-Security-Policy")).toBeUndefined();
    expect(header(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
  });
});

describe("contentSecurityPolicy", () => {
  it("is still report-only, so it cannot override the attachment route's enforced policy", () => {
    expect(CSP_HEADER).toBe("Content-Security-Policy-Report-Only");
  });

  it("allows scripts by nonce and strict-dynamic, without unsafe-inline or unsafe-eval", () => {
    const policy = contentSecurityPolicy("abc123");
    const scriptSrc = policy.split("; ").find((d) => d.startsWith("script-src "));
    expect(scriptSrc).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'self'");
    expect(policy).toContain("frame-ancestors 'self'");
    expect(policy).not.toContain("report-uri");
    expect(policy).not.toMatch(/\n/);
  });

  it("keeps unsafe-inline for styles only, since style attributes cannot carry a nonce", () => {
    const directives = contentSecurityPolicy("n").split("; ");
    expect(directives).toContain("style-src 'self' 'unsafe-inline'");
    expect(directives.filter((d) => d.includes("'unsafe-inline'"))).toEqual(["style-src 'self' 'unsafe-inline'"]);
  });

  it("adds unsafe-eval only in development", () => {
    expect(contentSecurityPolicy("n", { development: true })).toContain("script-src 'self' 'nonce-n' 'strict-dynamic' 'unsafe-eval'");
    expect(contentSecurityPolicy("n", { development: false })).not.toContain("unsafe-eval");
  });

  it("sends reports to Sentry when given a report URI", () => {
    const policy = contentSecurityPolicy("n", { reportUri: cspReportUri("https://abc123@o42.ingest.sentry.io/7") });
    expect(policy).toMatch(/; report-uri https:\/\/o42\.ingest\.sentry\.io\/api\/7\/security\/\?sentry_key=abc123$/);
  });
});

describe("createCspNonce", () => {
  it("returns a different base64 value each time", () => {
    const a = createCspNonce();
    const b = createCspNonce();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(a.length).toBeGreaterThanOrEqual(24);
  });
});

describe("cspReportUri", () => {
  it.each([undefined, "", "not a url", "https://o42.ingest.sentry.io/7", "https://abc@o42.ingest.sentry.io/"])(
    "returns nothing for an unusable DSN %j",
    (dsn) => {
      expect(cspReportUri(dsn)).toBeUndefined();
    },
  );

  it("keeps a path prefix for a self-hosted Sentry", () => {
    expect(cspReportUri("https://key@sentry.example.com/prefix/9"))
      .toBe("https://sentry.example.com/prefix/api/9/security/?sentry_key=key");
  });
});
