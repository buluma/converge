import { requireCurrentUser, requireRedmineClient } from "@/src/lib/auth";
import { prisma } from "@/src/lib/db";
import { jsonError, parseJson } from "@/src/lib/http";
import { mapReplayableWriteError, type ReplayableWritePhase } from "@/src/lib/replayable-write";
import { syncSingleIssue } from "@/src/lib/sync";
import { trackFailure, trackSuccess } from "@/src/lib/telemetry";
import { z } from "zod";
import { hasOfflineActionScopeHeaders, offlineActionScopeError, offlineActionScopeErrorForUser } from "@/src/lib/redmine-scope";

const assignSchema = z.object({
  userId: z.number().int().positive(),
});

function parseIssueId(id: string): number {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error("Invalid issue id");
  }
  return n;
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const startedAt = Date.now();
  let phase: ReplayableWritePhase = "validation";
  try {
    const { id } = await context.params;
    const issueId = parseIssueId(id);
    const body = await parseJson(request, assignSchema);
    phase = "preflight";
    if (hasOfflineActionScopeHeaders(request)) {
      const currentUser = await requireCurrentUser();
      const queuedScopeError = await offlineActionScopeErrorForUser(request, currentUser.id);
      if (queuedScopeError) return queuedScopeError;
    }
    const { user, cred, client } = await requireRedmineClient();
    const scopeError = offlineActionScopeError(request, user.id, cred.baseUrl);
    if (scopeError) return scopeError;

    // Verify issue belongs to user
    const issue = await prisma.issue.findFirst({
      where: { userId: user.id, redmineIssueId: issueId },
      select: { id: true },
    });

    if (!issue) {
      return jsonError("Issue not found", 404);
    }

    // Update issue assignee in Redmine
    phase = "writing";
    await client.updateIssue(issueId, {
      assignedToId: body.userId,
    });

    // Re-sync the issue to get updated data
    await syncSingleIssue(user.id, client, issueId).catch((error) => {
      trackFailure({ event: "issues.assign.refresh.failed", error, data: { issueId } });
    });

    trackSuccess({
      event: "issues.assign.succeeded",
      data: { userId: user.id, issueId, assignedToId: body.userId },
      metricName: "issue_assign_succeeded",
      durationMetricName: "issue_assign_duration",
      durationMs: Date.now() - startedAt,
    });

    return Response.json({ ok: true });
  } catch (error) {
    const { message, status, headers } = mapReplayableWriteError(error, "Unable to assign issue", phase);

    trackFailure({
      event: "issues.assign.failed",
      error,
      data: { status },
      metricName: "issue_assign_failed",
      metricTags: { status_class: `${Math.floor(status / 100)}xx` },
      durationMetricName: "issue_assign_duration",
      durationMs: Date.now() - startedAt,
    });

    return jsonError(message, status, headers);
  }
}
