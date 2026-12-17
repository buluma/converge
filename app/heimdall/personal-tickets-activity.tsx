import { toIssueView } from "@/src/lib/issue-shape";
import { prisma } from "@/src/lib/db";
import { getSessionUserId } from "@/src/lib/session";
import { PersonalTicketsView } from "./personal-tickets-view";

function isLegacyPrismaIssueShapeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";

  return (
    message.includes("Unknown argument `source`") ||
    message.includes("Unknown field `localIssueNumber`") ||
    message.includes("Issue.source") ||
    message.includes("Issue.localIssueNumber") ||
    (code === "P2022" && (message.includes("source") || message.includes("localIssueNumber")))
  );
}

function isDbStatementTimeout(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("statement timeout") || message.includes("code: \"57014\"") || message.includes("P2024");
}

export async function PersonalTicketsDashboard() {
  const userId = await getSessionUserId();
  if (!userId) return null;

  const snapshot = await loadPersonalTickets(userId);
  return <PersonalTicketsView {...snapshot} userId={userId} />;
}

async function loadPersonalTickets(userId: string) {
  const selectWithLocal = {
    id: true,
    localIssueNumber: true,
    redmineIssueId: true,
    description: true,
    startDate: true,
    estimatedHours: true,
    authorName: true,
    subject: true,
    statusName: true,
    allowedStatusesJson: true,
    tracker: true,
    priority: true,
    dueDate: true,
    doneRatio: true,
    createdAt: true,
    updatedAt: true,
  } as const;

  const issues = await (async () => {
    try {
      return await prisma.issue.findMany({
        where: { userId, source: "local" },
        orderBy: [{ createdAt: "desc" }],
        select: {
          ...selectWithLocal,
          personalPlan: true,
          personalFiles: { select: { id: true, filename: true } },
        },
      });
    } catch (error) {
      if (isDbStatementTimeout(error)) {
        throw new Error("Loading personal tickets timed out");
      }
      if (!isLegacyPrismaIssueShapeError(error)) {
        throw error;
      }

      const legacyIssues = await prisma.issue.findMany({
        where: { userId, redmineIssueId: null },
        orderBy: [{ createdAt: "desc" }],
        select: { ...selectWithLocal, localIssueNumber: false },
      });

      return legacyIssues.map((issue) => ({
        ...issue,
        localIssueNumber: null, personalPlan: null, personalFiles: [],
      }));
    }
  })();

  // Transform dates to ISO strings for client component
  const transformedIssues = issues.map(({ personalPlan, allowedStatusesJson, ...i }) => ({
    ...i,
    options: toIssueView({ allowedStatusesJson, childrenJson: null }).allowedStatuses.map(status => status.name),
    plan: personalPlan ?? {},
    startDate: i.startDate?.toISOString().slice(0, 10) ?? null,
    createdAt: i.createdAt.toISOString(),
    updatedAt: i.updatedAt.toISOString(),
    dueDate: i.dueDate?.toISOString().slice(0, 10) ?? null,
  }));

  return { issues: transformedIssues, initialNow: Date.now() };
}
