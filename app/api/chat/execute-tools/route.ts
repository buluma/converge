import { requireCurrentUser, requireRedmineClientForUser } from "@/src/lib/auth";
import { prisma } from "@/src/lib/db";
import { jsonError } from "@/src/lib/http";
import { executeTool, requiresConfirmation } from "@/src/lib/ai-tools";
import { present, type Details } from "@/src/lib/assistant/history";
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
    const where = { id, userId: user.id, issueId: null, role: "assistant", actionState: "pending", expiresAt: { gt: new Date() } };
    const row = await prisma.aiChatMessage.findFirst({ where });
    const details = row?.chatDetails as Details | null;
    const actions = details?.actions;
    if (!row || !details || !actions?.length || actions.length > 3 || actions.some(a => !requiresConfirmation(a.name))) {
      return jsonError("This proposal has expired or was already handled. Reload to check its status.", 409);
    }
    const connection = decision === "confirm" ? await requireRedmineClientForUser(user.id).catch(() => null) : null;
    if (decision === "confirm" && (!connection || connection.client.baseUrl !== details.server)) {
      return jsonError("Reconnect the original Redmine account before confirming.", 409);
    }
    // Atomic claim before any external side effect. An interrupted execution must never be replayed.
    const actionState = connection ? "executing" : "cancelled";
    const claim = await prisma.aiChatMessage.updateMany({
      where: { ...where, expiresAt: { gt: new Date() } }, data: { actionState },
    });
    if (!claim.count) return jsonError("Proposal expired or already handled.", 409);
    if (!connection) return Response.json({ message: present({ ...row, actionState }) });

    const outcomes = [];
    for (const action of actions) {
      logEvent("ai.tool.execute_confirmed", { tool: action.name, userId: user.id }, "info");
      const result = await executeTool(action, connection.client, user.id);
      const error = result.success ? undefined : result.error?.startsWith("Insufficient role")
        ? "Permission denied" : "Could not verify the change. Check the ticket before trying again.";
      outcomes.push({ name: action.name, success: result.success, error });
    }
    const succeeded = outcomes.filter(r => r.success).length;
    const state = succeeded === outcomes.length ? "succeeded" : succeeded ? "partial" : "failed";
    const saved = await prisma.aiChatMessage.update({
      where: { id: row.id }, data: {
        actionState: state, content: succeeded + " of " + outcomes.length + " changes completed.",
        chatDetails: JSON.parse(JSON.stringify({ ...details, activity: [...(details.activity ?? []), ...outcomes] })),
      },
    });
    return Response.json({ message: present(saved) });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return jsonError("Unauthorized", 401);
    return jsonError("Could not verify the outcome. Check the ticket before trying again.", 500);
  }
}
