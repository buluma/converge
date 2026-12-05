import crypto from "node:crypto";

// First-run bootstrap connects the Redmine account from the environment and
// signs the caller in as that account, so it must only answer whoever deployed
// Converge. They prove it with SETUP_TOKEN, a deployment-only secret sent in
// the SETUP_TOKEN_HEADER header.
export { SETUP_TOKEN_HEADER } from "@/src/lib/setup-token-header";

/**
 * Whether bootstrap needs a setup token: always when one is configured, and in
 * production even when it is not, in which case bootstrap is refused outright.
 * Local development without SETUP_TOKEN keeps the one-click bootstrap.
 */
export function setupTokenRequired(configured: string | undefined, production: boolean): boolean {
  return Boolean(configured) || production;
}

/** Constant-time check of the presented token against the configured one. */
export function setupTokenAccepted(configured: string | undefined, presented: string | null): boolean {
  if (!configured || !presented) return false;
  // Hashing first gives both sides the same length, which timingSafeEqual requires.
  const expected = crypto.createHash("sha256").update(configured).digest();
  const actual = crypto.createHash("sha256").update(presented).digest();
  return crypto.timingSafeEqual(expected, actual);
}
