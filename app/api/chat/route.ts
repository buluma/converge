import { requireCurrentUser } from "@/src/lib/auth";
import { prisma } from "@/src/lib/db";
import { jsonError } from "@/src/lib/http";
import { isRateLimited } from "@/src/lib/rate-limit";
import { assistantQuestionSchema } from "@/src/lib/schemas";
import { trackFailure, trackSuccess } from "@/src/lib/telemetry";
import { ActionRunning, listThreads, present, readThread, scope, ThreadDeleted, threadWrite } from "@/src/lib/assistant/history";
import { AssistantError, runAssistant } from "@/src/lib/assistant/run";

export const runtime = "nodejs";

function failure(error: unknown, action: "read" | "ask" | "delete") {
  if (error instanceof Error && error.message === "Unauthorized") return jsonError("Unauthorized", 401);
  if (error instanceof ThreadDeleted || error instanceof ActionRunning) return jsonError(error.message, 409);
  if (error instanceof AssistantError) return jsonError(error.message, error.status);
  trackFailure({ event: "chat.request.failed", error, data: { action }, metricName: "chat_request_failed", metricTags: { action } });
  return jsonError("Could not process chat request.", 500);
}

// Each question can fan out to several model rounds and Redmine lookups.
function limited(key: string, max: number) {
  return isRateLimited({ key, max, windowMs: 60_000 }).limited ? jsonError("Too many requests. Please try again later.", 429) : null;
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
  } catch (error) { return failure(error, "read"); }
}

export async function DELETE(request: Request) {
  const started = Date.now();
  try {
    const user = await requireCurrentUser();
    const tooMany = limited("chat-delete:" + user.id, 30);
    if (tooMany) return tooMany;
    const thread = new URL(request.url).searchParams.get("thread");
    if (!thread) return jsonError("Thread required");
    await threadWrite(async tx => {
      // Deleting mid-execution would lose the record of what a confirmed change actually did.
      const running = await tx.aiChatMessage.count({
        where: { ...scope(user.id, thread), actionState: "executing", expiresAt: { gt: new Date() } },
      });
      if (running) throw new ActionRunning();
      return tx.aiChatMessage.deleteMany({ where: scope(user.id, thread) });
    });
    trackSuccess({ event: "chat.thread.delete.succeeded", data: { userId: user.id }, metricName: "chat_thread_delete_succeeded",
      durationMetricName: "chat_thread_delete_duration", durationMs: Date.now() - started });
    return Response.json({ deleted: true });
  } catch (error) { return failure(error, "delete"); }
}

export async function POST(request: Request) {
  try {
    const user = await requireCurrentUser();
    const tooMany = limited("chat-ask:" + user.id, 20);
    if (tooMany) return tooMany;
    const parsed = assistantQuestionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return parsed.error.issues.some(issue => issue.path[0] === "thread")
        ? jsonError("Conversation no longer available.", 404) : jsonError("Send a question of up to 12,000 characters.");
    }
    const thread = parsed.data.thread || undefined;
    const regenerate = parsed.data.regenerate ?? false;
    if (thread && !await prisma.aiChatMessage.findFirst({ where: scope(user.id, thread), select: { id: true } })) {
      return jsonError("Conversation no longer available.", 404);
    }
    const question = (parsed.data.messages.at(-1) as { content: string }).content.trim();
    if (request.headers.get("accept") !== "application/x-ndjson") {
      return Response.json(await runAssistant(user, thread, question, request.signal, () => {}, regenerate));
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
          send(await runAssistant(user, thread, question, signal, send, regenerate));
        } catch (error) {
          if (!signal.aborted) send(await failure(error, "ask").json());
        } finally {
          if (!abort.signal.aborted) controller.close();
        }
      },
      cancel() { abort.abort(); },
    });
    return new Response(stream, { headers: {
      "Content-Type": "application/x-ndjson", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no",
    } });
  } catch (error) { return failure(error, "ask"); }
}
