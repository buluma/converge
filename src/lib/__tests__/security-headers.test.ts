import { describe, expect, it } from "vitest";
import nextConfig from "@/next.config";
import { cspReportUri, securityHeaders } from "@/src/lib/security-headers";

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
      headers: expect.arrayContaining(securityHeaders(process.env.NEXT_PUBLIC_SENTRY_DSN)),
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

  it("only reports the CSP, and never sets an enforcing one that would replace a route's own", () => {
    const headers = securityHeaders();
    expect(header(headers, "Content-Security-Policy")).toBeUndefined();
    const policy = header(headers, "Content-Security-Policy-Report-Only");
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("frame-ancestors 'self'");
    expect(policy).not.toContain("report-uri");
    expect(policy).not.toMatch(/\n/);
  });

  it("sends CSP reports to Sentry when a DSN is configured", () => {
    const policy = header(
      securityHeaders("https://abc123@o42.ingest.sentry.io/7"),
      "Content-Security-Policy-Report-Only",
    );
    expect(policy).toMatch(/; report-uri https:\/\/o42\.ingest\.sentry\.io\/api\/7\/security\/\?sentry_key=abc123$/);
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
