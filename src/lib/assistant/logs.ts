import { env } from "@/src/lib/env";
import { prisma } from "@/src/lib/db";
import { hasPermission } from "@/src/lib/rbac";
import type { ToolDefinition } from "@/src/lib/ai-tools";

export const logTool: ToolDefinition = {
  type: "function",
  function: {
    name: "search_logs",
    description: "Find recent Heimdall events by keyword or exact record ID. Returns metadata and error categories only. Cite record IDs.",
    parameters: {
      type: "object", required: ["source"], properties: {
        source: { type: "string", enum: ["mbu", "trace", "ssr"], description: "MBU logs, traces or scheduled jobs" },
        id: { type: "string", description: "Exact record ID" },
        query: { type: "string", description: "Keyword in message, severity or host" },
      },
    },
  },
};

export async function searchLogs(userId: string, args: Record<string, unknown>) {
  if (!await hasPermission(userId, "ops:view")) throw new Error("Forbidden");
  const { source, id } = args;
  if (id != null && (!/^\d{1,19}$/.test(String(id)) || BigInt(String(id)) > BigInt("9223372036854775807"))) throw new Error("Invalid log ID");
  // SQLite LIKE already folds ASCII case and its Prisma client has no mode option.
  const keyword = {
    contains: String(args.query ?? "").slice(0, 120),
    ...(/^postgres(ql)?:/.test(env.databaseUrl) ? { mode: "insensitive" as const } : {}),
  };
  const filter = id != null ? { id: BigInt(String(id)) } : undefined;
  const options = { take: 8, orderBy: { createdAt: "desc" as const } };
  const common = { id: true, createdAt: true, environment: true, host: true } as const;
  const select = { ...common, logLevel: true, backtrace: true };
  const where = filter ?? { OR: [{ backtrace: keyword }, { host: keyword }, { logLevel: { ...keyword, contains: keyword.contains.toUpperCase() } }] };
  const rows = source === "mbu" ? await prisma.mbuLog.findMany({ ...options, where, select })
    : source === "trace" ? await prisma.trace.findMany({ ...options, where, select })
    : source === "ssr" ? await prisma.serverSideRulesLog.findMany({
      ...options, where: filter ?? { OR: [{ errorDescr: keyword }, { host: keyword }, { status: keyword }, { scriptName: keyword }] },
      select: { ...common, status: true, errorDescr: true },
    }) : [];
  // Never forward raw traces, request bodies, credentials or arbitrary exception messages.
  return rows.map(row => {
    const text = ("backtrace" in row ? row.backtrace : row.errorDescr) ?? "";
    const category = text.match(/\b(?:timeout|deadlock|connection refused|permission denied|out of memory|[A-Za-z]{1,40}(?:Error|Exception))\b/i)?.[0];
    return { source, id: String(row.id), time: row.createdAt, environment: row.environment, host: row.host,
      level: "logLevel" in row ? row.logLevel : row.status, category };
  });
}
