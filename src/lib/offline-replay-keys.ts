import type { Prisma } from "@/src/generated/prisma/client";
import { prisma } from "@/src/lib/db";
import { isUnsentReplayError } from "@/src/lib/offline-replay-errors";
import { OFFLINE_REPLAY_CONFIRMED_HEADER } from "@/src/lib/offline-scope-headers";
import { redmineStatusFromError } from "@/src/lib/redmine";

// Redmine ignores Idempotency-Key, so Converge records each queued append's
// key itself. A replay of a write that already reached Redmine (the browser
// lost the response, not the request) returns the stored result instead of
// posting a second comment or time entry.

const MAX_KEY_LENGTH = 128;

export interface ReplayKeyScope {
  userId: string;
  redmineBaseUrl: string;
  redmineIssueId: number;
  action: "comment" | "timelog";
  idempotencyKey: string;
}

export type ReplayReservation =
  | { kind: "reserved" }
  | { kind: "succeeded"; result: Record<string, unknown> }
  | { kind: "unconfirmed" };

export function replayKeyScope(
  request: Request,
  scope: Omit<ReplayKeyScope, "idempotencyKey">,
): ReplayKeyScope | undefined {
  const idempotencyKey = request.headers.get("Idempotency-Key");
  if (idempotencyKey === null) return undefined;
  if (!idempotencyKey || idempotencyKey.length > MAX_KEY_LENGTH) throw new Error("Invalid Idempotency-Key");
  return { ...scope, idempotencyKey };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

/**
 * Reserve the key before the Redmine write. A key that is still pending
 * belongs to an attempt that is in flight or whose outcome is unknown; only a
 * retry the user confirmed after checking Redmine may write again.
 */
export async function reserveReplayKey(scope: ReplayKeyScope, request: Request): Promise<ReplayReservation> {
  try {
    await prisma.offlineReplayKey.create({ data: scope });
    return { kind: "reserved" };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
  const existing = await prisma.offlineReplayKey.findUnique({ where: { scope } });
  if (!existing) return reserveReplayKey(scope, request);
  if (existing.status === "succeeded") {
    return { kind: "succeeded", result: (existing.resultJson ?? {}) as Record<string, unknown> };
  }
  if (request.headers.get(OFFLINE_REPLAY_CONFIRMED_HEADER) !== "true") return { kind: "unconfirmed" };
  return { kind: "reserved" };
}

export async function completeReplayKey(scope: ReplayKeyScope, result: Record<string, unknown>): Promise<void> {
  await prisma.offlineReplayKey.updateMany({
    where: { ...scope, status: "pending" },
    data: { status: "succeeded", resultJson: result as Prisma.InputJsonValue },
  });
}

/** Free the key when the failed write cannot have been applied, so the queue may resend it. */
export async function releaseReplayKeyIfUnapplied(scope: ReplayKeyScope, error: unknown): Promise<void> {
  if (!writeNeverApplied(error)) return;
  await prisma.offlineReplayKey.deleteMany({ where: { ...scope, status: "pending" } });
}

function writeNeverApplied(error: unknown): boolean {
  if (isUnsentReplayError(error)) return true;
  const status = redmineStatusFromError(error);
  // A 4xx is Redmine refusing the request. 408 and 429 may come from a proxy
  // after the request was forwarded, so they stay uncertain.
  return status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
}
