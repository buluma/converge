import { parseJson } from "@/src/lib/http";
import { runReplayableWrite } from "@/src/lib/replayable-write";
import { timeLogSchema } from "@/src/lib/schemas";
import { syncSingleIssue } from "@/src/lib/sync";
import { trackFailure } from "@/src/lib/telemetry";

function parseIssueId(id: string): number {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error("Invalid issue id");
  }
  return n;
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return runReplayableWrite(request, context.params, {
    action: "timelog",
    event: "issue.timelog.add",
    metric: "issue_timelog_add",
    limiterKey: "issue-timelog",
    rateLimitedError: "issue timelog add rate-limited",
    failureMessage: "Unable to add timelog",
    unconfirmedMessage: "An earlier attempt to log this time has not been confirmed. Check the issue in Redmine before retrying.",
    parse: async (req, id) => ({ issueId: parseIssueId(id), body: await parseJson(req, timeLogSchema) }),
    requestedData: (body) => ({ hours: body.hours, activityId: body.activityId }),
    write: ({ client, issueId, idempotencyKey }, body) => client.addTimeEntry({
      issueId,
      hours: body.hours,
      activityId: body.activityId,
      comments: body.comment,
      spentOn: body.spentOn ?? new Date().toISOString().slice(0, 10),
    }, idempotencyKey),
    storedResult: (res) => ({ timeEntryId: res?.time_entry?.id ?? null }),
    replayedBody: (stored) => ({ ok: true, timeEntryId: stored.timeEntryId ?? null }),
    respond: async ({ user, client, issueId }, _body, res) => {
      await syncSingleIssue(user.id, client, issueId).catch((error) => {
        trackFailure({ event: "issue.timelog.refresh.failed", error, data: { issueId } });
      });
      const timeEntryId = res?.time_entry?.id ?? null;
      return { responseBody: { ok: true, timeEntryId }, successData: { redmineTimeEntryId: timeEntryId } };
    },
  });
}
