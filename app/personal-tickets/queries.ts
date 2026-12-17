import { toIssueView } from "@/src/lib/issue-shape";
import { Prisma } from "@/src/generated/prisma/client";
import { prisma } from "@/src/lib/db";
import { calendarDay, catalogClosure, isMail, sender, type Ticket } from "./tickets";
import { ticketPage, type PageRequest } from "./pages";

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

const fields = {
  id: true, redmineIssueId: true, subject: true, authorName: true, statusName: true,
  allowedStatusesJson: true, tracker: true, priority: true, dueDate: true, startDate: true,
  estimatedHours: true, doneRatio: true, createdAt: true, updatedAt: true,
} as const;
const summary = { ...fields, localIssueNumber: true, personalPlan: true } as const;

type Summary = Awaited<ReturnType<typeof batch>>[number];

async function batch(userId: string, after: string) {
  const page = { take: 250, orderBy: { id: "asc" as const } };
  const where = { userId, id: { gt: after } };
  try {
    return await prisma.issue.findMany({
      ...page, where: { ...where, source: "local" }, select: summary,
    });
  } catch (error) {
    if (isDbStatementTimeout(error)) throw new Error("Loading personal tickets timed out");
    if (!isLegacyPrismaIssueShapeError(error)) throw error;
    const legacy = await prisma.issue.findMany({
      ...page, where: { ...where, redmineIssueId: null }, select: fields,
    });
    return legacy.map(row => ({ ...row, localIssueNumber: null, personalPlan: null }));
  }
}

function serialize({ personalPlan, allowedStatusesJson, ...issue }: Summary, timeZone: string): Ticket {
  const options = toIssueView({ allowedStatusesJson, childrenJson: null }).allowedStatuses;
  return {
    ...issue, options: options.map(item => item.name), closedStatuses: catalogClosure(options),
    plan: personalPlan ?? {}, description: null, personalFiles: [],
    startDate: calendarDay(issue.startDate, timeZone), dueDate: calendarDay(issue.dueDate, timeZone),
    createdAt: issue.createdAt.toISOString(), updatedAt: issue.updatedAt.toISOString(),
  };
}

export async function loadPersonalTickets(userId: string, request: PageRequest) {
  const issues: Ticket[] = [];
  const search = request.filters.search.trim().toLowerCase();
  const matches = new Set<string>();
  let after = "";
  // Compute cross-page filters and counts from summaries, retaining no message bodies.
  for (;;) {
    const items = await batch(userId, after);
    for (const item of items) issues.push(serialize(item, request.timeZone));
    if (search && items.length) {
      // Both providers support LIKE with an explicit escape character. Only matching IDs leave the database.
      const pattern = "%" + search.replace(/[!%_]/g, "!$&") + "%";
      const hits = await prisma.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Issue"
        WHERE "userId" = ${userId} AND "id" IN (${Prisma.join(items.map(row => row.id))})
          AND LOWER("description") LIKE ${pattern} ESCAPE '!'
      `;
      for (const hit of hits) matches.add(hit.id);
    }
    if (items.length < 250) break;
    after = items[items.length - 1].id;
  }
  const result = ticketPage(issues, request, matches);
  const mail = result.rows.filter(isMail);
  if (mail.length) {
    const bodies = await prisma.issue.findMany({
      where: { userId, id: { in: mail.map(row => row.id) } }, select: { id: true, description: true },
    });
    const byId = new Map(bodies.map(row => [row.id, row.description]));
    for (const row of mail) row.authorName = sender({ ...row, description: byId.get(row.id) ?? null });
  }
  return result;
}

export async function loadTicket(userId: string, id: string, timeZone: string) {
  const where = { userId, source: "local", redmineIssueId: null };
  const issue = await prisma.issue.findFirst({
    where: { ...where, id },
    select: { ...summary, description: true, personalFiles: { select: { id: true, filename: true } } },
  });
  if (!issue) return null;
  const plan = issue.personalPlan;
  const linked = [plan?.parentId, plan?.mergedInto, plan?.nextId].filter((key): key is string => !!key);
  const related = await prisma.issue.findMany({
    where: { ...where, OR: [{ id: { in: linked } }, { personalPlan: { parentId: id } }, { personalPlan: { mergedInto: id } }] },
    select: summary,
  });
  return {
    ticket: { ...serialize(issue, timeZone), description: issue.description, personalFiles: issue.personalFiles },
    related: related.map(row => serialize(row, timeZone)),
  };
}

export async function parentChoices(userId: string, search: string) {
  const number = Number(search.replace(/^L-/i, ""));
  return prisma.issue.findMany({
    where: { userId, source: "local", redmineIssueId: null, OR: [
      { subject: { contains: search } },
      ...(Number.isInteger(number) && number > 0 && number <= 2147483647 ? [{ localIssueNumber: number }] : []),
    ] },
    take: 30, orderBy: { createdAt: "desc" }, select: { id: true, subject: true, localIssueNumber: true },
  });
}
