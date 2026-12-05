import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import type { User, UserRedmineCredential } from "@/src/generated/prisma/client";
import { requireRedmineClientForUser } from "@/src/lib/auth";
import { prisma } from "@/src/lib/db";
import { logEvent } from "@/src/lib/log";
import type { RedmineClient } from "@/src/lib/redmine";
import { canonicalRedmineBaseUrl } from "@/src/lib/redmine-destination";

// Single auth policy for all /api/external/* routes and the Slack notify route (CON-68). Each integration is a
// named client in EXTERNAL_API_CLIENTS with its own keys, the operations it may perform, and the one Converge user it
// acts for, named by Redmine server and Redmine user id (the identity from CON-59). A key that can read tickets can no
// longer run the sync or write to Redmine, and a route acts for the key's user instead of whichever user came first.
//
// EXTERNAL_API_CLIENTS='[{"name":"n8n","keys":["..."],"scopes":["tickets:read"],
//   "redmineBaseUrl":"https://redmine.example.com","redmineUserId":42}]'
//
// Keys are read from the X-API-Key header only; a key in a query string ends up in access logs and browser history.
// The policy fails closed: with no valid clients configured, no key is accepted.

export const EXTERNAL_SCOPES = [
  "tickets:read",
  "tickets:create",
  "tickets:update",
  "correlation:read",
  "correlation:run",
  "recurring-tickets:read",
  "recurring-tickets:run",
  "sync:read",
  "sync:run",
  "wakatime:read",
  "wakatime:sync",
  "logs:read",
  "slack:read",
  "slack:notify",
] as const;

export type ExternalScope = (typeof EXTERNAL_SCOPES)[number];

export type ExternalApiClient = {
  name: string;
  // More than one key lets a client rotate: add the new key, move the integration over, then drop the old one.
  keys: string[];
  scopes: ExternalScope[];
  redmineBaseUrl: string;
  redmineUserId: number;
};

export const MIN_EXTERNAL_API_KEY_LENGTH = 32;

export class ExternalApiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExternalApiConfigError";
  }
}

export function parseExternalApiClients(raw: string | undefined): ExternalApiClient[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ExternalApiConfigError("EXTERNAL_API_CLIENTS is not valid JSON");
  }
  if (!Array.isArray(parsed)) {
    throw new ExternalApiConfigError("EXTERNAL_API_CLIENTS must be a JSON array of clients");
  }

  const names = new Set<string>();
  const allKeys = new Set<string>();
  return parsed.map((entry, index) => {
    const where = `EXTERNAL_API_CLIENTS[${index}]`;
    if (!entry || typeof entry !== "object") throw new ExternalApiConfigError(`${where} must be an object`);
    const { name, keys, scopes, redmineBaseUrl, redmineUserId } = entry as Record<string, unknown>;

    if (typeof name !== "string" || !name.trim()) throw new ExternalApiConfigError(`${where}.name must be a non-empty string`);
    if (names.has(name)) throw new ExternalApiConfigError(`${where}.name "${name}" is used twice`);
    names.add(name);

    if (!Array.isArray(keys) || keys.length === 0) throw new ExternalApiConfigError(`${where}.keys must list at least one key`);
    for (const key of keys) {
      if (typeof key !== "string" || key.length < MIN_EXTERNAL_API_KEY_LENGTH) {
        throw new ExternalApiConfigError(`${where}.keys: every key must be a string of at least ${MIN_EXTERNAL_API_KEY_LENGTH} characters`);
      }
      // One key per client, so a request is always attributed to exactly one integration.
      if (allKeys.has(key)) throw new ExternalApiConfigError(`${where}.keys: a key is listed more than once`);
      allKeys.add(key);
    }

    if (!Array.isArray(scopes) || scopes.length === 0) throw new ExternalApiConfigError(`${where}.scopes must list at least one scope`);
    for (const scope of scopes) {
      if (!EXTERNAL_SCOPES.includes(scope as ExternalScope)) {
        throw new ExternalApiConfigError(`${where}.scopes: unknown scope "${String(scope)}"`);
      }
    }

    const server = typeof redmineBaseUrl === "string" ? canonicalRedmineBaseUrl(redmineBaseUrl) : null;
    if (!server) throw new ExternalApiConfigError(`${where}.redmineBaseUrl must be a plain http(s) URL`);
    if (typeof redmineUserId !== "number" || !Number.isInteger(redmineUserId) || redmineUserId <= 0) {
      throw new ExternalApiConfigError(`${where}.redmineUserId must be a positive integer`);
    }

    return { name, keys: keys as string[], scopes: scopes as ExternalScope[], redmineBaseUrl: server, redmineUserId };
  });
}

let cached: { raw: string | undefined; clients: ExternalApiClient[] } | null = null;

// Read on each request (cheap after the first parse) so a test or a restart with new env sees the new value.
function configuredClients(): ExternalApiClient[] {
  const raw = process.env.EXTERNAL_API_CLIENTS;
  if (cached && cached.raw === raw) return cached.clients;
  let clients: ExternalApiClient[] = [];
  try {
    clients = parseExternalApiClients(raw);
  } catch (error) {
    logEvent("external_api.config_invalid", { error: error instanceof Error ? error.message : String(error) }, "error");
  }
  if (process.env.EXTERNAL_API_KEYS?.trim()) {
    logEvent(
      "external_api.legacy_keys_ignored",
      { message: "EXTERNAL_API_KEYS is no longer read; move each integration to EXTERNAL_API_CLIENTS" },
      "warn",
    );
  }
  cached = { raw, clients };
  return clients;
}

export function getExternalApiKey(request: NextRequest | Request): string | null {
  return request.headers.get("x-api-key") || null;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

// Compares fixed-length digests so the time taken says nothing about how much of a key matched.
export function findExternalApiClient(key: string, clients: ExternalApiClient[] = configuredClients()): ExternalApiClient | null {
  const presented = digest(key);
  let match: ExternalApiClient | null = null;
  for (const client of clients) {
    for (const candidate of client.keys) {
      if (timingSafeEqual(presented, digest(candidate))) match = client;
    }
  }
  return match;
}

function deny(status: 401 | 403 | 503, error: string): NextResponse {
  return NextResponse.json({ error }, { status });
}

// For routes that act on no user (Streamline logs, Slack). Returns the client, or the response to send.
export function requireExternalScope(request: NextRequest | Request, scope: ExternalScope): ExternalApiClient | NextResponse {
  const key = getExternalApiKey(request);
  if (!key) return deny(401, "Valid API key required");
  const client = findExternalApiClient(key);
  if (!client) return deny(401, "Valid API key required");
  if (!client.scopes.includes(scope)) {
    logEvent("external_api.scope_denied", { client: client.name, scope }, "warn");
    return deny(403, `This API key may not ${scope}`);
  }
  return client;
}

export type ExternalUserAuth = { client: ExternalApiClient; user: User };

// For routes that read or write one user's data: the user is the key's target, never "the first user".
export async function requireExternalUser(request: NextRequest | Request, scope: ExternalScope): Promise<ExternalUserAuth | NextResponse> {
  const client = requireExternalScope(request, scope);
  if (client instanceof NextResponse) return client;
  const user = await prisma.user.findUnique({
    where: { redmineBaseUrl_redmineUserId: { redmineBaseUrl: client.redmineBaseUrl, redmineUserId: client.redmineUserId } },
  });
  if (!user) {
    // Until its owner signs in again, a user from before CON-59 has no (server, id) to be found by.
    logEvent("external_api.target_user_missing", { client: client.name }, "warn");
    return deny(503, "The user this API key acts for has not signed in to Converge since identities were bound");
  }
  return { client, user };
}

export type ExternalRedmineAuth = ExternalUserAuth & { cred: UserRedmineCredential; redmine: RedmineClient };

// For routes that write to Redmine: the user's stored credential must be for the server the key names, so a key
// configured for one server cannot drive writes on another.
export async function requireExternalRedmine(
  request: NextRequest | Request,
  scope: ExternalScope,
): Promise<ExternalRedmineAuth | NextResponse> {
  const auth = await requireExternalUser(request, scope);
  if (auth instanceof NextResponse) return auth;
  let connected: Awaited<ReturnType<typeof requireRedmineClientForUser>>;
  try {
    connected = await requireRedmineClientForUser(auth.user.id);
  } catch {
    return deny(503, "The user this API key acts for has no active Redmine connection");
  }
  if (!sameRedmineServer(connected.cred.baseUrl, auth.client.redmineBaseUrl)) {
    logEvent("external_api.server_mismatch", { client: auth.client.name }, "warn");
    return deny(403, "The user's Redmine connection is not on the server this API key is for");
  }
  return { ...auth, cred: connected.cred, redmine: connected.client };
}

export function sameRedmineServer(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const left = canonicalRedmineBaseUrl(a);
  return left !== null && left === canonicalRedmineBaseUrl(b);
}
