export const OFFLINE_ACCOUNT_HEADER = "x-converge-offline-account-id";
export const OFFLINE_REDMINE_BASE_URL_HEADER = "x-converge-offline-redmine-base-url";
export const OFFLINE_SCOPE_MISMATCH_HEADER = "x-converge-offline-scope-mismatch";
export const IDEMPOTENCY_HEADER = "Idempotency-Key";
export const OFFLINE_NEVER_REACHED_HEADER = "x-converge-offline-never-reached";

export function isNeverReachedError(error: unknown): boolean {
  const networkError = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = networkError?.code ?? networkError?.cause?.code;
  return code === "ECONNREFUSED" || code === "ENOTFOUND";
}
