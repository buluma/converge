import { hasPermission } from "@/src/lib/rbac";
import { isUnsentReplayError, replayNetworkCode } from "@/src/lib/offline-replay-errors";
import { OFFLINE_REPLAY_UNSENT_HEADER } from "@/src/lib/offline-scope-headers";
import { requireCurrentUser, requireRedmineClientForUser } from "@/src/lib/auth";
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

function statusClass(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const startedAt = Date.now();
  let writing = false;
  try {
    const user = await requireCurrentUser();
    if (!(await hasPermission(user.id, "time_entries:write"))) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
    const { id } = await context.params;
    const issueId = parseIssueId(id);
    const body = await parseJson(request, timeLogSchema);
    if (hasOfflineActionScopeHeaders(request)) {
      const queuedScopeError = await offlineActionScopeErrorForUser(request, user.id);
      if (queuedScopeError) return queuedScopeError;
    }
    const { cred, client } = await requireRedmineClientForUser(user.id);
    const scopeError = offlineActionScopeError(request, user.id, cred.baseUrl);
    if (scopeError) return scopeError;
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
        rateLimitHeaders(limiter),
      );
    }

    const spentOn = body.spentOn ?? new Date().toISOString().slice(0, 10);
    const idempotencyKey = request.headers.get("Idempotency-Key") ?? undefined;
    writing = true;
    const res = await client.addTimeEntry({
      issueId,
      hours: body.hours,
      activityId: body.activityId,
      comments: body.comment,
      spentOn,
    }, idempotencyKey);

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
