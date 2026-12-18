import { redirect } from "next/navigation";
import { getSessionUserId } from "@/src/lib/session";
import { prisma } from "@/src/lib/db";
import { env } from "@/src/lib/env";
import { hasPermission } from "@/src/lib/rbac";
import { listThreads, readThread } from "@/src/lib/assistant/history";
import { ChatInterface } from "./chat-client";
import "./chat.css";

export const runtime = "nodejs";

export default async function ChatPage({ searchParams }: { searchParams: Promise<{ thread?: string; issue?: string; event?: string }> }) {
  const userId = await getSessionUserId();
  if (!userId) redirect("/");
  const params = await searchParams;
  const [threads, canViewLogs, canWrite, credential, time] = await Promise.all([
    listThreads(userId), hasPermission(userId, "ops:view"), hasPermission(userId, "issues:write"),
    prisma.userRedmineCredential.findUnique({ where: { userId }, select: { isActive: true } }),
    prisma.wakaTimeDailySummary.findFirst({ where: { userId }, select: { id: true } }),
  ]);
  const issue = typeof params.issue === "string" && /^(L-)?\d{1,10}$/.test(params.issue) ? params.issue : "";
  const event = canViewLogs && typeof params.event === "string" && /^(mbu|trace|ssr)-\d{1,19}$/.test(params.event) ? params.event : "";
  // A repeated query parameter arrives as an array.
  const thread = issue || event ? undefined : (typeof params.thread === "string" ? params.thread : threads[0]?.id);
  const messages = thread ? await readThread(userId, thread) : [];
  const provider = env.llmProvider;
  return (
    <main className="dashboard reports-v2 assistant-page">
      <ChatInterface initialMessages={messages} initialThread={messages.length ? thread : undefined}
        initialThreads={threads} canWrite={canWrite && !!credential?.isActive} connected={!!credential?.isActive}
        canViewLogs={canViewLogs} hasTime={!!time} model={provider === "cliproxyapi" ? env.cliproxyapiChatModel || provider : provider}
        attachment={event || (issue && (issue.startsWith("L-") ? issue : "#" + issue))} />
    </main>
  );
}
