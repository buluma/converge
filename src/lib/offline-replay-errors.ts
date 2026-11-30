export function replayNetworkCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  return typeof code === "string" ? code : replayNetworkCode(cause);
}

export function isUnsentReplayError(error: unknown): boolean {
  const code = replayNetworkCode(error);
  return code === "ECONNREFUSED" || code === "ENOTFOUND";
}
