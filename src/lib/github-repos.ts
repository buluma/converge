import { logEvent } from "@/src/lib/log";

// GitHub owner and repository names: letters, digits, ".", "-" and "_".
const REPO_FULL_NAME = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const LOOKUP_TIMEOUT_MS = 5_000;
// Correlation runs on every page load and sync; repositories rarely appear
// or disappear, and unauthenticated lookups are limited to 60 an hour.
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const cache = new Map<string, { exists: boolean; expiresAt: number }>();

/** Test hook: forget cached answers. */
export function resetGithubRepoCache(): void {
  cache.clear();
}

/**
 * Whether `owner/repo` exists on GitHub. Returns null when GitHub can't
 * answer (rate limit, outage, timeout), so callers can keep their old
 * behaviour. Private repositories are only visible with GITHUB_TOKEN set
 * (read-only metadata access is enough); without it they read as missing.
 * Definite answers are cached for a day, failures are not.
 */
export async function githubRepoExists(repositoryFullName: string): Promise<boolean | null> {
  if (!REPO_FULL_NAME.test(repositoryFullName)) return false;

  const key = repositoryFullName.toLowerCase();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.exists;

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "converge",
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  let status: number;
  try {
    const response = await fetch(`https://api.github.com/repos/${repositoryFullName}`, {
      headers,
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    status = response.status;
  } catch (error) {
    logEvent("correlation.github_repo_lookup_failed", { repositoryFullName, error }, "warn");
    return null;
  }

  if (status !== 200 && status !== 404) {
    logEvent("correlation.github_repo_lookup_failed", { repositoryFullName, status }, "warn");
    return null;
  }

  const exists = status === 200;
  cache.set(key, { exists, expiresAt: Date.now() + CACHE_TTL_MS });
  return exists;
}
