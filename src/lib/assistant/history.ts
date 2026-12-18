import type { AiChatMessage } from "@/src/generated/prisma/client";
import type { ToolCall } from "@/src/lib/ai-tools";
import { prisma } from "@/src/lib/db";

export type Source = { label: string; href?: string; description?: string };
export type Action = ToolCall & { ticket: Source; changes: { field: string; before?: string; after: string }[] };
export type Details = {
  server?: string;
  actions?: Action[];
  activity?: { name: string; success: boolean; error?: string }[];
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
  const expired = row.actionState === "pending" && row.expiresAt && row.expiresAt.getTime() <= Date.now();
  return {
    id: row.id, role: row.role === "user" ? "user" : "assistant", content: row.content,
    createdAt: row.createdAt?.toISOString(), model: row.model,
    details: { ...details, provider: row.provider ?? undefined, server: undefined }, expiresAt: row.expiresAt?.toISOString(),
    actionState: expired ? "expired" : row.actionState,
  };
}

export function scope(userId: string, thread: string) {
  return { userId, issueId: null, threadId: thread === "legacy" ? null : thread };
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
