# Security

This document outlines the security measures implemented in Converge.

## Authentication

### Session Management

Converge uses **HMAC-signed session tokens** for authentication:

- **Token Format**: `{userId}.{expiration}.{signature}`
- **Signing Algorithm**: HMAC-SHA256 with `SESSION_SECRET` environment variable
- **Cookie Settings**:
  - `httpOnly: true` - prevents JavaScript access
  - `sameSite: "strict"` - CSRF protection
  - `secure: true` - HTTPS only in production
  - `maxAge`: 30 days

```typescript
// src/lib/session.ts
export function createSessionToken(userId: string): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const payload = `${userId}.${exp}`;
  const sig = sign(payload); // HMAC-SHA256
  return `${payload}.${sig}`;
}
```

### CSRF Protection

CSRF defense is a same-origin check, not a token, enforced centrally in `proxy.ts`'s `isCsrfBlocked` (Next 16 uses `proxy.ts`, not `middleware.ts`) — no CSRF cookie or `X-CSRF-Token` header is issued or checked. It only runs for mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`) on requests that carry the `rd_session` cookie — everything else is out of scope, `Authorization` is never inspected. When both gates pass, it checks `Origin` first: if present, the request is blocked unless its host matches the request's own `Host`; only when `Origin` is absent does it fall back to checking `Referer` the same way. If neither header is present, the request is allowed through, since a real browser always sends one on a state-changing request. External integrations (`X-API-Key` header or `?api_key=` query param — see [External API](external-api.md)) never carry the `rd_session` cookie, so they're allowed through regardless of `Origin`/`Referer` for the same reason: no session cookie means nothing for CSRF to protect.

```typescript
// proxy.ts
function isCsrfBlocked(request: NextRequest): boolean {
  // same-origin check against Origin/Referer for cookie-authenticated
  // mutating requests; see src/lib/auth.ts's CSRF_PROTECTED_METHODS
}
```

### Role-Based Access Control (RBAC)

Users are assigned one of four roles with decreasing permission levels:

| Role       | Permissions                                             |
| ---------- | ------------------------------------------------------- |
| **ADMIN**  | Full access: users, audit logs, webhooks, all CRUD      |
| **EDITOR** | Most CRUD, can trigger syncs, no user management        |
| **USER**   | Own data only, view access to issues/notes/time entries |
| **VIEWER** | Read-only access to issues and time entries             |

See [rbac.md](rbac.md) for detailed implementation.

## API Security

### Rate Limiting

Rate limiting is implemented to prevent abuse:

- Most routes currently use an in-process limiter; internal notes use the `ApiRateLimit` table.
- The database limiter is shared across instances. The in-process limiter is per instance and resets on restart.
- **Per-User Limits**:
  - Manual sync: 3 requests/minute
  - Issue mutations: 20 requests/minute
  - Read requests: 100 requests/minute

Rate limiting is not yet uniform across API routes. A follow-up should move the remaining in-process route limits to the shared database limiter before scaling to multiple dashboard instances.

### Redmine Credentials

API keys are encrypted at rest using AES-256-GCM:

```typescript
// src/lib/crypto.ts
encryptText(plainText: string): { encrypted: string, iv: string }
decryptText(encrypted: string, iv: string): string
```

Both read the encryption key from `APP_ENCRYPTION_KEY` internally — callers never pass it in.

Credentials are stored in `UserRedmineCredential` table with:

- `apiKeyEncrypted` - AES-256-GCM encrypted
- `apiKeyIv` - Initialization vector
- `isActive` - Can be disabled without deletion

## Security Headers

Each header comes from one layer, so a change goes in that layer:

| Header | Sent by | Where |
| ------ | ------- | ----- |
| `Content-Security-Policy` (page policy) | the app, per request | `proxy.ts`, built by `contentSecurityPolicy` in `src/lib/security-headers.ts` |
| `X-Content-Type-Options: nosniff` | the app, every route | `securityHeaders` in `src/lib/security-headers.ts`, applied in `next.config.ts` |
| `X-Frame-Options: SAMEORIGIN` | the app, every route | same; not `DENY`, because attachment PDFs are previewed in a same-origin iframe |
| `Referrer-Policy: strict-origin-when-cross-origin` | the app, every route | same |
| `Content-Security-Policy` (sandbox) | the attachment route | its own strict policy for downloaded files |
| `Strict-Transport-Security` | the reverse proxy | Caddy, where HTTPS ends (on heimdal: `max-age=31536000`, one year) |

The CSP carries a fresh nonce on every page response. Next.js reads it from the request and adds it to its own scripts, and `app/layout.tsx` passes it to the theme script, so `script-src` is `'self' 'nonce-…' 'strict-dynamic'` with no `'unsafe-inline'`. `style-src` still allows `'unsafe-inline'`, because `style=""` attributes cannot carry a nonce. The policy is enforced. It ran report-only first, and was switched on once Sentry showed it blocked nothing; violations still go to Sentry through `report-uri`. It is not sent on `/api/*` responses, so it never competes with the attachment route's own policy.

## External API (n8n/Zapier)

Every `/api/external/*` route and `/api/slack/notify` require a key from `EXTERNAL_API_CLIENTS` in the `X-API-Key` header (never the query string). Each key belongs to a named client with a list of scopes and one target user (Redmine server plus Redmine user id): a key can only perform its scopes, only on that user's data, and Redmine writes also require the user's Redmine connection to be on that server. See [external-api.md](external-api.md#authentication) for the format and key rotation.

## Security Checklist

- [x] Session cookies with httpOnly and SameSite=strict
- [x] CSRF protection on mutating endpoints
- [x] RBAC enforcement on sensitive API routes
- [x] Rate limiting on sync and write operations
- [x] Encrypted storage of API keys
- [x] External API key authentication

## Environment Variables

Key security-related environment variables:

| Variable             | Purpose                            |
| -------------------- | ---------------------------------- |
| `SESSION_SECRET`     | HMAC signing key for sessions      |
| `APP_ENCRYPTION_KEY` | AES encryption for credentials     |
| `EXTERNAL_API_CLIENTS` | Scoped API keys for external integrations |
| `DIRECT_URL`         | Database connection (production)   |

## Reporting Security Issues

If you discover a security vulnerability, please report it responsibly:

- Do not open a public GitHub issue
- Contact the maintainer directly
