import { actionDeadline } from "@/src/lib/assistant/deadline";
import { requireCurrentUser, requireRedmineClientForUser } from "@/src/lib/auth";
import { prisma } from "@/src/lib/db";
import { jsonError } from "@/src/lib/http";
import { executeTool, requiresConfirmation } from "@/src/lib/ai-tools";
import { present, type Details } from "@/src/lib/assistant/history";
import { parseIssueRef } from "@/src/lib/ai-tools/issue-ref";
import { logEvent } from "@/src/lib/log";

export const runtime = "nodejs";

// Only the decision crosses the trust boundary. Never execute arguments from the browser.
export async function POST(request: Request) {
  try {
    const user = await requireCurrentUser();
    const body = await request.json().catch(() => null);
    const { id, decision } = body ?? {};
    if (typeof id !== "string" || !["confirm", "cancel"].includes(decision) || Object.keys(body).length !== 2) {
      return jsonError("Expected a proposal ID and decision.", 400);
    }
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
    if (!connection) return Response.json({ message: present({ ...row, actionState }) });

    const outcomes = [];
    for (const action of actions) {
      logEvent("ai.tool.execute_confirmed", { tool: action.name, userId: user.id }, "info");
      const result = await executeTool(action, connection.client, user.id);
      const error = result.success ? undefined : result.error?.startsWith("Insufficient role")
        ? "Permission denied" : "Could not verify the change. Check the ticket before trying again.";
      outcomes.push({ id: action.id, ticket: action.ticket?.label, name: action.name, success: result.success, error });
    }
    const succeeded = outcomes.filter(r => r.success).length;
    const state = succeeded === outcomes.length ? "succeeded" : succeeded ? "partial" : "failed";
    const saved = await prisma.aiChatMessage.update({
      where: { id: row.id }, data: {
        actionState: state, expiresAt: null, content: succeeded + " of " + outcomes.length + " changes completed.",
        chatDetails: JSON.parse(JSON.stringify({ ...details, activity: [...(details.activity ?? []), ...outcomes] })),
      },
    });
    return Response.json({ message: present(saved) });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return jsonError("Unauthorized", 401);
    return jsonError("Could not verify the outcome. Check the ticket before trying again.", 500);
  }
}
