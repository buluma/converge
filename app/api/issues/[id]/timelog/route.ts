import { isUnsentReplayError, replayNetworkCode } from "@/src/lib/offline-replay-errors";
import { completeReplayKey, releaseReplayKeyIfUnapplied, replayKeyScope, reserveReplayKey, type ReplayKeyScope } from "@/src/lib/offline-replay-keys";
import { OFFLINE_REPLAY_UNSENT_HEADER } from "@/src/lib/offline-scope-headers";
import { requireCurrentUser, requireRedmineClient } from "@/src/lib/auth";
import { jsonError, parseJson } from "@/src/lib/http";
import { isRateLimited, rateLimitHeaders } from "@/src/lib/rate-limit";
import { redmineMessageFromError, redmineStatusFromError } from "@/src/lib/redmine";
import { timeLogSchema } from "@/src/lib/schemas";
import { syncSingleIssue } from "@/src/lib/sync";
import { trackFailure, trackInfo, trackSuccess } from "@/src/lib/telemetry";
import { hasOfflineActionScopeHeaders, offlineActionScopeError, offlineActionScopeErrorForUser } from "@/src/lib/redmine-scope";

function parseIssueId(id: string): number {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error("Invalid issue id");
  }
  return n;
}

// The Redmine write already succeeded, so a failure to record it must not fail the request.
async function recordReplayResult(replay: ReplayKeyScope, result: Record<string, unknown>, issueId: number) {
  await completeReplayKey(replay, result).catch((error) => {
    trackFailure({ event: "issue.timelog.add.replay_key_record.failed", error, data: { issueId } });
  });
}

function statusClass(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const startedAt = Date.now();
  let writing = false;
  let replay: ReplayKeyScope | undefined;
  try {
    const { id } = await context.params;
    const issueId = parseIssueId(id);
    const body = await parseJson(request, timeLogSchema);
    if (hasOfflineActionScopeHeaders(request)) {
      const currentUser = await requireCurrentUser();
      const queuedScopeError = await offlineActionScopeErrorForUser(request, currentUser.id);
      if (queuedScopeError) return queuedScopeError;
    }
    const { user, cred, client } = await requireRedmineClient();
    const scopeError = offlineActionScopeError(request, user.id, cred.baseUrl);
    if (scopeError) return scopeError;
    replay = replayKeyScope(request, { userId: user.id, redmineBaseUrl: cred.baseUrl, redmineIssueId: issueId, action: "timelog" });
    trackInfo("issue.timelog.add.requested", {
      userId: user.id,
      issueId,
      hours: body.hours,
      activityId: body.activityId,
    });
    const limiter = isRateLimited({
      key: `${user.id}:issue-timelog`,
      max: 20,
      windowMs: 60_000,
    });
    if (limiter.limited) {
      trackFailure({
        event: "issue.timelog.add.rate_limited",
        error: "issue timelog add rate-limited",
        level: "warn",
        data: { userId: user.id, issueId },
        metricName: "issue_timelog_add_rate_limited",
        metricTags: { reason: "rate_limited" },
        durationMetricName: "issue_timelog_add_duration",
        durationMs: Date.now() - startedAt,
      });
      return jsonError(
        "Rate limit exceeded. Try again shortly.",
        429,
        // Rejected before any write, so a queued replay may resend it.
        { ...rateLimitHeaders(limiter), [OFFLINE_REPLAY_UNSENT_HEADER]: "true" },
      );
    }

    const spentOn = body.spentOn ?? new Date().toISOString().slice(0, 10);
    const idempotencyKey = request.headers.get("Idempotency-Key") ?? undefined;
    if (replay) {
      const reservation = await reserveReplayKey(replay, request);
      if (reservation.kind === "succeeded") {
        trackInfo("issue.timelog.add.replayed", { userId: user.id, issueId });
        return Response.json({ ok: true, timeEntryId: reservation.result.timeEntryId ?? null });
      }
      if (reservation.kind === "unconfirmed") {
        trackFailure({
          event: "issue.timelog.add.unconfirmed",
          error: "earlier attempt not confirmed",
          level: "warn",
          data: { userId: user.id, issueId },
          metricName: "issue_timelog_add_unconfirmed",
          metricTags: { reason: "unconfirmed" },
          durationMetricName: "issue_timelog_add_duration",
          durationMs: Date.now() - startedAt,
        });
        return jsonError("An earlier attempt to log this time has not been confirmed. Check the issue in Redmine before retrying.", 409);
      }
    }
    writing = true;
    const res = await client.addTimeEntry({
      issueId,
      hours: body.hours,
      activityId: body.activityId,
      comments: body.comment,
      spentOn,
    }, idempotencyKey);
    if (replay) await recordReplayResult(replay, { timeEntryId: res?.time_entry?.id ?? null }, issueId);

    await syncSingleIssue(user.id, client, issueId).catch((error) => {
      trackFailure({ event: "issue.timelog.refresh.failed", error, data: { issueId } });
    });
    trackSuccess({
      event: "issue.timelog.add.succeeded",
      data: {
        userId: user.id,
        issueId,
        redmineTimeEntryId: res?.time_entry?.id ?? null,
      },
      metricName: "issue_timelog_add_succeeded",
      durationMetricName: "issue_timelog_add_duration",
      durationMs: Date.now() - startedAt,
    });

    return Response.json({ ok: true, timeEntryId: res?.time_entry?.id ?? null });
  } catch (error) {
    const message = redmineMessageFromError(error, "Unable to add timelog");
    const unsent = writing && isUnsentReplayError(error);
    if (replay && writing) {
      await releaseReplayKeyIfUnapplied(replay, error).catch((releaseError) => {
        trackFailure({ event: "issue.timelog.add.replay_key_release.failed", error: releaseError, data: { issueId: replay?.redmineIssueId } });
      });
    }
    const gatewayStatus = replayNetworkCode(error) === "ETIMEDOUT"
      || (error instanceof Error && error.name === "AbortError") ? 504 : 502;
    const status = message === "Unauthorized" ? 401 : (redmineStatusFromError(error) ?? (writing ? gatewayStatus : 400));
    trackFailure({
      event: "issue.timelog.add.failed",
      error,
      data: { status },
      metricName: "issue_timelog_add_failed",
      metricTags: { status_class: statusClass(status) },
      durationMetricName: "issue_timelog_add_duration",
      durationMs: Date.now() - startedAt,
    });
    return jsonError(message, status, unsent ? { [OFFLINE_REPLAY_UNSENT_HEADER]: "true" } : undefined);
  }
}
