// Response headers applied to every route from next.config.ts. They live in
// the app rather than only at a reverse proxy, so they hold however the app
// is deployed.

// Report-only until the reports show what an enforced policy must allow.
// 'unsafe-inline' scripts are needed by Next.js without nonces; moving to
// nonces is the step before enforcing. An enforcing Content-Security-Policy
// is deliberately not set here: the attachment route sends its own strict
// sandbox policy, and a global one would compete with it.
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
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
];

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

export function securityHeaders(sentryDsn?: string): { key: string; value: string }[] {
  const reportUri = cspReportUri(sentryDsn);
  const policy = [...CSP_REPORT_ONLY, ...(reportUri ? [`report-uri ${reportUri}`] : [])].join("; ");
  return [
    { key: "X-Content-Type-Options", value: "nosniff" },
    // SAMEORIGIN, not DENY: attachment PDFs are previewed in a same-origin iframe.
    { key: "X-Frame-Options", value: "SAMEORIGIN" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Content-Security-Policy-Report-Only", value: policy },
  ];
}
