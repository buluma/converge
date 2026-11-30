import { createHash } from "node:crypto";
import { offlineAppendReceiptsReady, prisma } from "@/src/lib/db";
import { jsonError } from "@/src/lib/http";
import { OFFLINE_IDEMPOTENCY_HEADER, OFFLINE_REPLAY_PENDING_HEADER } from "@/src/lib/offline-scope-headers";
import { redmineStatusFromError } from "@/src/lib/redmine";
import { hasOfflineActionScopeHeaders, redmineCatalogScope } from "@/src/lib/redmine-scope";
import { trackFailure } from "@/src/lib/telemetry";

interface ReplayScope {
  userId: string;
  baseUrl: string;
  issueId: number;
  action: "comment" | "timelog";
}

function pendingReplay(): Response {
  return jsonError("Redmine replay outcome is pending confirmation.", 409, {
    [OFFLINE_REPLAY_PENDING_HEADER]: "true",
  });
}

export async function replayOfflineAppend(
  request: Request,
  scope: ReplayScope,
  append: (offlineReplay: boolean) => Promise<number | null>,
): Promise<{ timeEntryId: number | null } | Response> {
  const key = request.headers.get(OFFLINE_IDEMPOTENCY_HEADER);
  if (key === null || !hasOfflineActionScopeHeaders(request)) {
    return { timeEntryId: await append(false) };
  }
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)) {
    return jsonError("Invalid idempotency key.", 400);
  }

  const id = createHash("sha256").update(JSON.stringify([
    redmineCatalogScope(scope.userId, scope.baseUrl), scope.issueId, scope.action, key.toLowerCase(),
  ])).digest("hex");
  await offlineAppendReceiptsReady;
  const receipts = prisma.offlineAppendReceipt;
  try {
    await receipts.create({ data: { id } });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "P2002")) throw error;
    const receipt = await receipts.findUnique({ where: { id } });
    if (receipt?.completed) {
      return Response.json(scope.action === "timelog"
        ? { ok: true, timeEntryId: receipt.timeEntryId }
        : { ok: true });
    }
    return pendingReplay();
  }

  let timeEntryId: number | null;
  try {
    timeEntryId = await append(true);
  } catch (error) {
    const status = redmineStatusFromError(error);
    // A definitive rejection allows another attempt. Keep the reservation
    // when Redmine may have committed the write before the connection failed.
    if (status !== null && status >= 400 && status < 500 && status !== 408) {
      await receipts.delete({ where: { id } });
      throw error;
    }
    trackFailure({ event: "offline_replay.redmine_outcome_unknown", error, data: { id } });
    return pendingReplay();
  }

  // Record the append before refreshing the local issue or replying.
  try {
    await receipts.update({ where: { id }, data: { completed: true, timeEntryId } });
  } catch (error) {
    trackFailure({ event: "offline_replay.receipt_update_failed", error, data: { id } });
    return pendingReplay();
  }
  return { timeEntryId };
}
