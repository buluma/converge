import { parseJson } from "@/src/lib/http";
import { runReplayableWrite } from "@/src/lib/replayable-write";
import { commentSchema } from "@/src/lib/schemas";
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
    action: "comment",
    event: "issue.comment.post",
    metric: "issue_comment_post",
    limiterKey: "issue-comment",
    rateLimitedError: "issue comment rate-limited",
    failureMessage: "Unable to post comment",
    unconfirmedMessage: "An earlier attempt to post this comment has not been confirmed. Check the issue in Redmine before retrying.",
    parse: async (req, id) => ({ issueId: parseIssueId(id), body: await parseJson(req, commentSchema) }),
    write: ({ client, issueId, idempotencyKey }, body) => client.addComment(issueId, body.comment, idempotencyKey),
    storedResult: () => ({}),
    replayedBody: () => ({ ok: true, issue: null }),
    respond: async ({ user, client, issueId }, body) => {
      const issue = await syncSingleIssue(user.id, client, issueId).catch((error) => {
        trackFailure({ event: "issue.comment.refresh.failed", error, data: { issueId } });
        return null;
      });
      return { responseBody: { ok: true, issue }, successData: { commentLength: body.comment.length } };
    },
  });
}
