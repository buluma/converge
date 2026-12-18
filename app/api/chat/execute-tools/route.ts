import { actionDeadline } from "@/src/lib/assistant/deadline";
import { requireCurrentUser, requireRedmineClientForUser } from "@/src/lib/auth";
import { prisma } from "@/src/lib/db";
import { jsonError } from "@/src/lib/http";
import { executeTool, requiresConfirmation } from "@/src/lib/ai-tools";
import { present, type Details } from "@/src/lib/assistant/history";
import { parseIssueRef } from "@/src/lib/ai-tools/issue-ref";
import { logEvent } from "@/src/lib/log";
import { isRateLimited } from "@/src/lib/rate-limit";
import { assistantDecisionSchema } from "@/src/lib/schemas";
import { trackFailure, trackSuccess } from "@/src/lib/telemetry";

export const runtime = "nodejs";

// Only the decision crosses the trust boundary. Never execute arguments from the browser.
export async function POST(request: Request) {
  const started = Date.now();
  let decision: "confirm" | "cancel" | undefined;
  const succeeded = (outcome: string) => trackSuccess({
    event: "chat.actions.decide.succeeded", data: { decision, outcome }, metricName: "chat_actions_decide_succeeded",
    metricTags: { decision, outcome }, durationMetricName: "chat_actions_decide_duration", durationMs: Date.now() - started,
  });
  try {
    const user = await requireCurrentUser();
    if (isRateLimited({ key: "chat-decide:" + user.id, max: 20, windowMs: 60_000 }).limited) {
      return jsonError("Too many requests. Please try again later.", 429);
    }
    const parsed = assistantDecisionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError("Expected a proposal ID and decision.", 400);
    const { id } = parsed.data;
    decision = parsed.data.decision;
    const where = { id, userId: user.id, issueId: null, role: "assistant" };
    const row = await prisma.aiChatMessage.findFirst({ where });
    if (row && present(row).actionState !== "pending") {
      return Response.json({ message: present(row) }, { status: 409 });
    }
    const details = row?.chatDetails as Details | null;
    const actions = details?.actions;
    if (!row || !details || !actions?.length || actions.length > 3 || actions.some(a => !requiresConfirmation(a.name))) {
      return jsonError("This proposal has expired or was already handled. Reload to check its status.", 409);
    }
    if (decision === "confirm" && actions.some(a => parseIssueRef(a.arguments.issue_id).kind === "local" && !a.localIssueId)) {
      return jsonError("This local proposal needs a fresh preview.", 409);
    }
    const connection = decision === "confirm" ? await requireRedmineClientForUser(user.id).catch(() => null) : null;
    if (decision === "confirm" && (!connection || connection.client.baseUrl !== details.server)) {
      return jsonError("Reconnect the original Redmine account before confirming.", 409);
    }
    // Atomic claim before any external side effect. An interrupted execution must never be replayed.
    const actionState = connection ? "executing" : "cancelled";
    const claim = await prisma.aiChatMessage.updateMany({
      where: { ...where, actionState: "pending", expiresAt: { gt: new Date() } },
      // After a crash the deadline marks an uncertain outcome, never permission to retry.
      data: { actionState, expiresAt: connection ? actionDeadline() : null },
    });
    if (!claim.count) {
      const current = await prisma.aiChatMessage.findFirst({ where });
      return current ? Response.json({ message: present(current) }, { status: 409 })
        : jsonError("Proposal no longer available.", 409);
    }
    if (!connection) {
      succeeded(actionState);
      return Response.json({ message: present({ ...row, actionState }) });
    }

    const outcomes = [];
    for (const action of actions) {
      logEvent("ai.tool.execute_confirmed", { tool: action.name, userId: user.id }, "info");
      const result = await executeTool(action, connection.client, user.id);
      const error = result.success ? undefined : result.error?.startsWith("Insufficient role")
        ? "Permission denied" : "Could not verify the change. Check the ticket before trying again.";
      outcomes.push({ id: action.id, ticket: action.ticket?.label, name: action.name, success: result.success, error });
    }
    const completed = outcomes.filter(r => r.success).length;
    const state = completed === outcomes.length ? "succeeded" : completed ? "partial" : "failed";
    const saved = await prisma.aiChatMessage.update({
      where: { id: row.id }, data: {
        actionState: state, expiresAt: null, content: completed + " of " + outcomes.length + " changes completed.",
        chatDetails: JSON.parse(JSON.stringify({ ...details, activity: [...(details.activity ?? []), ...outcomes] })),
      },
    });
    succeeded(state);
    return Response.json({ message: present(saved) });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return jsonError("Unauthorized", 401);
    trackFailure({ event: "chat.actions.decide.failed", error, data: { decision }, metricName: "chat_actions_decide_failed",
      metricTags: { decision }, durationMetricName: "chat_actions_decide_duration", durationMs: Date.now() - started });
    return jsonError("Could not verify the outcome. Check the ticket before trying again.", 500);
  }
}
