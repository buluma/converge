import { requireCurrentUser, requireRedmineClient } from "@/src/lib/auth";
import { jsonError } from "@/src/lib/http";
import { isUnsentReplayError, replayNetworkCode } from "@/src/lib/offline-replay-errors";
import {
  completeReplayKey,
  releaseReplayKeyIfUnapplied,
  replayKeyScope,
  reserveReplayKey,
  type ReplayKeyScope,
} from "@/src/lib/offline-replay-keys";
import { OFFLINE_REPLAY_UNSENT_HEADER } from "@/src/lib/offline-scope-headers";
import { isRateLimited, rateLimitHeaders } from "@/src/lib/rate-limit";
import { redmineMessageFromError, redmineStatusFromError, type RedmineClient } from "@/src/lib/redmine";
import {
  canonicalRedmineBaseUrl,
  hasOfflineActionScopeHeaders,
  offlineActionScopeError,
  offlineActionScopeErrorForUser,
} from "@/src/lib/redmine-scope";
import { trackFailure, trackInfo, trackSuccess } from "@/src/lib/telemetry";

// The server half of the offline replay contract, shared by the issue writes
// the browser queue can replay. It owns the rules the
// client in lib/sync-queue.ts reads back: the queued account and server
// scope, the Idempotency-Key record, the limiter's "unsent" marker, and which
// failures are unsent (safe to resend) or uncertain (held for the user).
// Routes supply validation, the Redmine write and their response body.

export interface ReplayableWriteContext {
  user: { id: string };
  client: RedmineClient;
  issueId: number;
  idempotencyKey: string | undefined;
}

export interface ReplayableWrite<Body, Written> {
  action: ReplayKeyScope["action"];
  /** Telemetry event prefix, e.g. "issue.comment.post". */
  event: string;
  /** Metric name prefix, e.g. "issue_comment_post". */
  metric: string;
  limiterKey: string;
  rateLimitedError: string;
  failureMessage: string;
  unconfirmedMessage: string;
  parse(request: Request, id: string): Promise<{ issueId: number; body: Body }>;
  requestedData?(body: Body): Record<string, unknown>;
  write(context: ReplayableWriteContext, body: Body): Promise<Written>;
  /** What a replay of this write returns; stored with its Idempotency-Key. */
  storedResult(written: Written): Record<string, unknown>;
  replayedBody(stored: Record<string, unknown>): unknown;
  /** Runs after Redmine accepted the write; must not throw. */
  respond(context: ReplayableWriteContext, body: Body, written: Written): Promise<{
    responseBody: unknown;
    successData: Record<string, unknown>;
  }>;
}

export type ReplayableWritePhase = "validation" | "preflight" | "writing" | "partially_applied";

export function mapReplayableWriteError(
  error: unknown,
  fallback: string,
  phase: ReplayableWritePhase,
) {
  const message = redmineMessageFromError(error, fallback);
  const networkCode = replayNetworkCode(error);
  const name = error && typeof error === "object" && "name" in error ? error.name : undefined;
  const timedOut = networkCode === "ETIMEDOUT"
    || networkCode === "UND_ERR_CONNECT_TIMEOUT"
    || networkCode === "UND_ERR_HEADERS_TIMEOUT"
    || networkCode === "UND_ERR_BODY_TIMEOUT"
    || name === "AbortError"
    || name === "TimeoutError";
  const unsent = (phase === "writing" || phase === "preflight") && isUnsentReplayError(error);
  const gatewayStatus = timedOut ? 504 : 502;
  const fallbackStatus = phase === "validation" ? 400
    : phase === "preflight" && !networkCode && !timedOut && name !== "TypeError" ? 500
    : gatewayStatus;
  const status = redmineStatusFromError(error) ?? (message === "Unauthorized" ? 401 : fallbackStatus);
  const headers = unsent ? { [OFFLINE_REPLAY_UNSENT_HEADER]: "true" } : undefined;
  return { message, status, headers };
}

function statusClass(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}

export async function runReplayableWrite<Body, Written>(
  request: Request,
  params: Promise<{ id: string }>,
  spec: ReplayableWrite<Body, Written>,
): Promise<Response> {
  const startedAt = Date.now();
  const duration = { durationMetricName: `${spec.metric}_duration` };
  let writing = false;
  let replay: ReplayKeyScope | undefined;
  try {
    const { id } = await params;
    const { issueId, body } = await spec.parse(request, id);
    if (hasOfflineActionScopeHeaders(request)) {
      const currentUser = await requireCurrentUser();
      const queuedScopeError = await offlineActionScopeErrorForUser(request, currentUser.id);
      if (queuedScopeError) return queuedScopeError;
    }
    const { user, cred, client } = await requireRedmineClient();
    const scopeError = offlineActionScopeError(request, user.id, cred.baseUrl);
    if (scopeError) return scopeError;
    // Keyed on the canonical URL, as the scope check above compares it, so a
    // reconnect that writes the same server differently still finds the key.
    replay = replayKeyScope(request, {
      userId: user.id,
      redmineBaseUrl: canonicalRedmineBaseUrl(cred.baseUrl),
      redmineIssueId: issueId,
      action: spec.action,
    });
    trackInfo(`${spec.event}.requested`, { userId: user.id, issueId, ...spec.requestedData?.(body) });

    const limiter = isRateLimited({ key: `${user.id}:${spec.limiterKey}`, max: 20, windowMs: 60_000 });
    if (limiter.limited) {
      trackFailure({
        event: `${spec.event}.rate_limited`,
        error: spec.rateLimitedError,
        level: "warn",
        data: { userId: user.id, issueId },
        metricName: `${spec.metric}_rate_limited`,
        metricTags: { reason: "rate_limited" },
        ...duration,
        durationMs: Date.now() - startedAt,
      });
      return jsonError(
        "Rate limit exceeded. Try again shortly.",
        429,
        // Rejected before any write, so a queued replay may resend it.
        { ...rateLimitHeaders(limiter), [OFFLINE_REPLAY_UNSENT_HEADER]: "true" },
      );
    }

    if (replay) {
      const reservation = await reserveReplayKey(replay, request);
      if (reservation.kind === "succeeded") {
        trackInfo(`${spec.event}.replayed`, { userId: user.id, issueId });
        return Response.json(spec.replayedBody(reservation.result));
      }
      if (reservation.kind === "unconfirmed") {
        trackFailure({
          event: `${spec.event}.unconfirmed`,
          error: "earlier attempt not confirmed",
          level: "warn",
          data: { userId: user.id, issueId },
          metricName: `${spec.metric}_unconfirmed`,
          metricTags: { reason: "unconfirmed" },
          ...duration,
          durationMs: Date.now() - startedAt,
        });
        return jsonError(spec.unconfirmedMessage, 409);
      }
    }

    const context: ReplayableWriteContext = {
      user,
      client,
      issueId,
      idempotencyKey: request.headers.get("Idempotency-Key") ?? undefined,
    };
    writing = true;
    const written = await spec.write(context, body);
    if (replay) {
      // The Redmine write already succeeded, so a failure to record it must not fail the request.
      await completeReplayKey(replay, spec.storedResult(written)).catch((error) => {
        trackFailure({ event: `${spec.event}.replay_key_record.failed`, error, data: { issueId } });
      });
    }
    const { responseBody, successData } = await spec.respond(context, body, written);
    trackSuccess({
      event: `${spec.event}.succeeded`,
      data: { userId: user.id, issueId, ...successData },
      metricName: `${spec.metric}_succeeded`,
      ...duration,
      durationMs: Date.now() - startedAt,
    });
    return Response.json(responseBody);
  } catch (error) {
    const { message, status, headers } = mapReplayableWriteError(
      error, spec.failureMessage, writing ? "writing" : "validation",
    );
    if (replay && writing) {
      const released = replay;
      await releaseReplayKeyIfUnapplied(released, error).catch((releaseError) => {
        trackFailure({
          event: `${spec.event}.replay_key_release.failed`,
          error: releaseError,
          data: { issueId: released.redmineIssueId },
        });
      });
    }
    trackFailure({
      event: `${spec.event}.failed`,
      error,
      data: { status },
      metricName: `${spec.metric}_failed`,
      metricTags: { status_class: statusClass(status) },
      ...duration,
      durationMs: Date.now() - startedAt,
    });
    return jsonError(message, status, headers);
  }
}
