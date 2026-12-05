import { env } from "@/src/lib/env";

// Which Redmine servers Converge may send an API key to (CON-65). The login route takes a base URL from an
// unauthenticated client, and every later request reuses a stored one, so the check runs before each request
// rather than only at login: a server dropped from the list stops receiving keys at once.
export type RedmineDestinationPolicy = {
  allowed: string[];
  configuredBaseUrl?: string;
  production: boolean;
};

export class RedmineDestinationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RedmineDestinationError";
  }
}

function currentPolicy(): RedmineDestinationPolicy {
  return {
    allowed: env.redmineAllowedBaseUrls,
    configuredBaseUrl: env.redmineBaseUrl,
    production: process.env.NODE_ENV === "production",
  };
}

// Scheme, host and port as URL normalises them (case, default port), plus the path without trailing slashes. Also the
// form a user's Redmine server is stored in for their identity (src/lib/redmine-connect.ts).
export function canonicalRedmineBaseUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function assertRedmineBaseUrlAllowed(baseUrl: string, policy: RedmineDestinationPolicy = currentPolicy()): void {
  const target = canonicalRedmineBaseUrl(baseUrl);
  if (!target) {
    throw new RedmineDestinationError("Redmine base URL must be a plain http(s) URL");
  }

  // REDMINE_BASE_URL is operator configuration, so it is approved alongside the list.
  const approved = [...policy.allowed, ...(policy.configuredBaseUrl ? [policy.configuredBaseUrl] : [])]
    .map(canonicalRedmineBaseUrl)
    .filter((item): item is string => item !== null);

  if (approved.length === 0) {
    if (policy.production) {
      throw new RedmineDestinationError("No Redmine server is approved: set REDMINE_ALLOWED_BASE_URLS or REDMINE_BASE_URL");
    }
    // Local development keeps connecting to any server unless a list is set.
    return;
  }
  // An explicit list applies outside production too, as it always has for the login route.
  if (policy.allowed.length === 0 && !policy.production) return;

  if (!approved.includes(target)) {
    throw new RedmineDestinationError("Redmine base URL is not allowed in this environment");
  }
}
