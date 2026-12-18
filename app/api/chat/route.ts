import { requireCurrentUser } from "@/src/lib/auth";
import { prisma } from "@/src/lib/db";
import { jsonError } from "@/src/lib/http";
import { trackFailure } from "@/src/lib/telemetry";
import { listThreads, present, readThread, scope, ThreadDeleted, threadWrite } from "@/src/lib/assistant/history";
import { AssistantError, runAssistant } from "@/src/lib/assistant/run";

export const runtime = "nodejs";

function failure(error: unknown) {
  if (error instanceof Error && error.message === "Unauthorized") return jsonError("Unauthorized", 401);
  if (error instanceof ThreadDeleted) return jsonError(error.message, 409);
  if (error instanceof AssistantError) return jsonError(error.message, 503);
  trackFailure({ event: "chat.request.failed", error: new Error("Chat request failed"), metricName: "chat_request_failed" });
  return jsonError("Could not process chat request.", 500);
}

export async function GET(request: Request) {
  try {
    const user = await requireCurrentUser();
    const params = new URL(request.url).searchParams;
    const thread = params.get("thread");
    if (params.has("tickets")) {
      const prefix = params.get("tickets") ?? "";
      if (!/^\d{0,9}$/.test(prefix)) return jsonError("Invalid ticket number");
      const ranges = [];
      for (let size = prefix.length; prefix && size <= 10; size++) {
        const factor = 10 ** (size - prefix.length);
        if (+prefix * factor > 2147483647) break;
        ranges.push({ redmineIssueId: { gte: +prefix * factor, lte: Math.min(2147483647, (+prefix + 1) * factor - 1) } });
      }
      const select = { redmineIssueId: true, subject: true };
      // A less recently updated exact match might otherwise fall outside the first six.
      const exact = prefix ? await prisma.issue.findFirst({
        where: { userId: user.id, redmineIssueId: Number(prefix) }, select,
      }) : null;
      const tickets = await prisma.issue.findMany({
        where: { userId: user.id, redmineIssueId: { not: null }, ...(prefix ? { OR: ranges } : {}) },
        orderBy: { updatedOnRemote: "desc" }, take: 6, select,
      });
      return Response.json({ tickets: exact
        ? [exact, ...tickets.filter(ticket => ticket.redmineIssueId !== exact.redmineIssueId)].slice(0, 6)
        : tickets });
    }
    if (thread) return Response.json({ messages: await readThread(user.id, thread) });
    if (params.has("threads")) return Response.json({ threads: await listThreads(user.id) });
    const rows = await prisma.aiChatMessage.findMany({
      where: { userId: user.id, issueId: null }, orderBy: { createdAt: "desc" }, take: 50,
    });
    return Response.json({ messages: rows.map(present) });
  } catch (error) { return failure(error); }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireCurrentUser();
    const thread = new URL(request.url).searchParams.get("thread");
    if (!thread) return jsonError("Thread required");
    await threadWrite(tx => tx.aiChatMessage.deleteMany({ where: scope(user.id, thread) }));
    return Response.json({ deleted: true });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    const user = await requireCurrentUser();
    const body = await request.json().catch(() => null);
    const last = Array.isArray(body?.messages) && body.messages.at(-1);
    if (last?.role !== "user" || typeof last.content !== "string" || !last.content.trim() || last.content.length > 12000) {
      return jsonError("Send a question of up to 12,000 characters.");
    }
    if (body.thread && (typeof body.thread !== "string" || body.thread.length > 64 ||
      !await prisma.aiChatMessage.findFirst({ where: scope(user.id, body.thread), select: { id: true } }))) {
      return jsonError("Conversation no longer available.", 404);
    }
    const thread = body.thread;
    const question = last.content.trim();
    if (request.headers.get("accept") !== "application/x-ndjson") {
      return Response.json(await runAssistant(user, thread, question, request.signal, () => {}));
    }
    const abort = new AbortController();
    const signal = AbortSignal.any([request.signal, abort.signal]);
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event: object) => {
          if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        };
        try {
          send(await runAssistant(user, thread, question, signal, send));
        } catch (error) {
          if (!signal.aborted) send(await failure(error).json());
        } finally {
          if (!abort.signal.aborted) controller.close();
        }
      },
      cancel() { abort.abort(); },
    });
    return new Response(stream, { headers: {
      "Content-Type": "application/x-ndjson", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no",
    } });
  } catch (error) { return failure(error); }
}
