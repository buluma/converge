// Response headers applied to every route from next.config.ts. They live in
// the app rather than only at a reverse proxy, so they hold however the app
// is deployed.

// The CSP is built per request in proxy.ts, because it carries a fresh nonce (CON-92): Next.js reads the nonce from
// the request's policy header and puts it on its own scripts, so script-src needs no 'unsafe-inline'. 'strict-dynamic'
// lets those scripts load the chunks they import; CSP3 browsers then ignore 'self' for scripts.
//
// Still report-only: the reports go to Sentry, and the policy is enforced once they show nothing it would break.
// Styles keep 'unsafe-inline' because React and the app set style="" attributes, which a nonce cannot cover.
// Enforcing must keep the attachment route's own strict sandbox policy in force: proxy.ts sends this policy only on
// non-API routes, so it never reaches /api responses such as the attachment download.
export const CSP_HEADER = "Content-Security-Policy-Report-Only";

export function contentSecurityPolicy(nonce: string, options: { reportUri?: string; development?: boolean } = {}): string {
  return [
    "default-src 'self'",
    // React rebuilds server error stacks with eval in development only; production needs no 'unsafe-eval'.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${options.development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    "frame-src 'self'",
    "frame-ancestors 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(options.reportUri ? [`report-uri ${options.reportUri}`] : []),
  ].join("; ");
}

/** A fresh, unguessable nonce for one response. */
export function createCspNonce(): string {
  return btoa(crypto.randomUUID());
}

/** Sentry's CSP report endpoint for a DSN such as https://KEY@HOST[/PREFIX]/PROJECT. */
export function cspReportUri(dsn: string | undefined): string | undefined {
  if (!dsn) return undefined;
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    return undefined;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const projectId = segments.pop();
  if (!url.username || !projectId) return undefined;
  const prefix = segments.length ? `/${segments.join("/")}` : "";
  return `${url.protocol}//${url.host}${prefix}/api/${projectId}/security/?sentry_key=${url.username}`;
}

// Static headers for every route, from next.config.ts. The CSP is not among them: it needs a per-request nonce.
export function securityHeaders(): { key: string; value: string }[] {
  return [
    { key: "X-Content-Type-Options", value: "nosniff" },
    // SAMEORIGIN, not DENY: attachment PDFs are previewed in a same-origin iframe.
    { key: "X-Frame-Options", value: "SAMEORIGIN" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  ];
}
