import type { AiChatMessage, Prisma } from "@/src/generated/prisma/client";
import type { ToolCall } from "@/src/lib/ai-tools";
import { prisma } from "@/src/lib/db";

export type Source = { label: string; href?: string; description?: string };
export type Action = ToolCall & { ticket: Source; changes: { field: string; before?: string; after: string }[] };
export type Details = {
  server?: string;
  actions?: Action[];
  activity?: { id?: string; ticket?: string; name: string; success: boolean; error?: string }[];
  sources?: Source[];
  provider?: string;
  fallback?: boolean;
  duration?: number;
  tokens?: number;
};
export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt?: string;
  model?: string | null;
  details?: Details;
  actionState?: string | null;
  expiresAt?: string;
};

export function present(row: AiChatMessage): Message {
  const details = (row.chatDetails ?? {}) as Details;
  const expired = row.expiresAt && row.expiresAt.getTime() <= Date.now();
  let actionState = row.actionState;
  if (expired && actionState === "pending") actionState = "expired";
  if (expired && actionState === "executing") actionState = "unknown";
  return {
    id: row.id, role: row.role === "user" ? "user" : "assistant", content: row.content,
    createdAt: row.createdAt?.toISOString(), model: row.model,
    details: { ...details, provider: row.provider ?? undefined, server: undefined }, expiresAt: row.expiresAt?.toISOString(),
    actionState,
  };
}

export function scope(userId: string, thread: string) {
  return { userId, issueId: null, threadId: thread === "legacy" ? null : thread };
}

export class ThreadDeleted extends Error {
  constructor() { super("Conversation no longer available."); }
}

export class ActionRunning extends Error {
  constructor() { super("A confirmed change is still running. Try again when it finishes."); }
}

// Serialize the existence check and append with deletion. Never hold a transaction
// during inference or retry external side effects on a serialization conflict.
export async function threadWrite<T>(write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(write, { isolationLevel: "Serializable" });
    } catch (error) {
      // A commit-time conflict can surface directly from the PostgreSQL adapter.
      const conflict = error as { code?: string; cause?: { kind?: string } };
      if (attempt >= 3 || (conflict.code !== "P2034" && conflict.cause?.kind !== "TransactionWriteConflict")) throw error;
    }
  }
}

// `replaces` names a regenerated answer, removed in the same write so a failed regeneration keeps it.
export function appendMessage(where: ReturnType<typeof scope>, parentId: string, data: Prisma.AiChatMessageUncheckedCreateInput,
  replaces?: string) {
  return threadWrite(async tx => {
    const parent = await tx.aiChatMessage.findFirst({ where: { ...where, id: parentId }, select: { id: true } });
    if (!parent) throw new ThreadDeleted();
    if (replaces) await tx.aiChatMessage.deleteMany({ where: { ...where, id: replaces, actionState: null } });
    return tx.aiChatMessage.create({ data });
  });
}

export async function readThread(userId: string, thread: string, take = 100) {
  const rows = await prisma.aiChatMessage.findMany({
    where: scope(userId, thread), orderBy: [{ createdAt: "desc" }, { id: "desc" }], take,
  });
  return rows.reverse().map(present);
}

export async function listThreads(userId: string) {
  const rows = await prisma.aiChatMessage.groupBy({
    by: ["threadId"], where: { userId, issueId: null },
    _max: { createdAt: true }, orderBy: { _max: { createdAt: "desc" } }, take: 100,
  });
  const first = await prisma.aiChatMessage.findMany({
    where: { userId, issueId: null, role: "user", OR: rows.map(({ threadId }) => ({ threadId })) },
    orderBy: { createdAt: "asc" }, distinct: ["threadId"], select: { content: true, threadId: true },
  });
  const titles = new Map(first.map(row => [row.threadId, row.content.replace(/\s+/g, " ").slice(0, 72)]));
  return rows.map(row => ({ id: row.threadId ?? "legacy", title: titles.get(row.threadId) || "Chat" }));
}
