import { toIssueView } from "@/src/lib/issue-shape";
import { Prisma } from "@/src/generated/prisma/client";
import { prisma } from "@/src/lib/db";
import { calendarDay, catalogClosure, defaults, filterTickets, isMail, matchesView, sender, threadKey, type Ticket } from "./tickets";
import { listIds, searchPattern } from "./list-query";
import { metrics, ticketPage, type PageRequest, type TicketPage, type ListRows } from "./pages";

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

export function isDbStatementTimeout(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (typeof error === "object" && error !== null && "code" in error && ["57014", "P2024"].includes(String(error.code)))
    || message.includes("statement timeout") || message.includes("code: \"57014\"") || message.includes("P2024");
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
    if (isDbStatementTimeout(error)) throw error;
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

// calendarDay preserves UTC midnight dates in every time zone.
function zoneSensitive(items: Pick<Summary, "startDate" | "dueDate">[]) {
  return items.some(item => [item.startDate, item.dueDate].some(date => date && date.getTime() % 86400000 !== 0));
}

async function loadListRows(userId: string, request: PageRequest): Promise<(ListRows & { zoneSensitive: boolean }) | null> {
  const page = await listIds(userId, request);
  if (!page) return null;
  const { ids, ...pagination } = page;
  const where = { userId, source: "local" };
  const items = await prisma.issue.findMany({
    where: { ...where, id: { in: ids } }, select: summary,
  });
  const byId = new Map(items.map(item => [item.id, serialize(item, request.timeZone)]));
  const rows = ids.map(id => byId.get(id)).filter((row): row is Ticket => !!row);
  const children = await prisma.issue.findMany({
    where: { ...where, personalPlan: { parentId: { in: ids }, archived: false } }, select: summary,
  });
  const replies: Record<string, number> = {};
  const mail = rows.filter(isMail);
  if (mail.length) {
    const subjects = await prisma.$queryRaw<{ subject: string }[]>`
      SELECT i.subject FROM "Issue" i LEFT JOIN "PersonalPlan" p ON p."issueId" = i.id
      WHERE i."userId" = ${userId} AND i.source = 'local' AND COALESCE(p.archived, FALSE) = FALSE
        AND (p.email OR LOWER(i.subject) LIKE '[email]%')
    `;
    const counts = new Map<string, number>();
    for (const { subject } of subjects) {
      const key = threadKey(subject);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const row of mail) replies[row.id] = counts.get(threadKey(row.subject)) ?? 0;
  }
  return {
    ...pagination, rows, replies, children: children.map(row => serialize(row, request.timeZone)),
    zoneSensitive: zoneSensitive([...items, ...children]),
  };
}

// The rest of the overview for an SQL-paged list. Counts and filter choices are
// aggregates; metrics, reminders and the brief only ever include unarchived,
// awake tickets, so only those are loaded and run through the shared filters.
async function overviewStats(userId: string, { today, timeZone }: PageRequest) {
  const where = { userId, source: "local" };
  // Choices keep the order of first appearance, as when every ticket was loaded.
  const first = { _min: { id: "asc" as const } };
  const [count, statuses, priorities, trackers, tags, items] = await Promise.all([
    prisma.issue.count({ where }),
    prisma.issue.groupBy({ by: ["statusName"], where, orderBy: first }),
    prisma.issue.groupBy({ by: ["priority"], where, orderBy: first }),
    prisma.issue.groupBy({ by: ["tracker"], where, orderBy: first }),
    prisma.personalPlan.groupBy({ by: ["tags"], where: { issue: where }, orderBy: { _min: { issueId: "asc" } } }),
    prisma.issue.findMany({
      where: { ...where, OR: [
        { personalPlan: { is: null } },
        { personalPlan: { archived: false, OR: [{ snooze: null }, { snooze: { lte: today } }] } },
      ] },
      select: summary, orderBy: { id: "asc" },
    }),
  ]);
  const active = items.map(item => serialize(item, timeZone));
  return {
    count, counts: [0, 0, 0], zoneSensitive: zoneSensitive(items),
    choices: {
      statuses: statuses.map(row => row.statusName),
      priorities: [...new Set(priorities.map(row => row.priority || "Normal"))],
      trackers: [...new Set(trackers.map(row => row.tracker || "Ticket"))],
      tags: [...new Set(tags.flatMap(row => row.tags.split(",").map(tag => tag.trim())))],
    },
    metrics: Object.fromEntries(metrics.map(name => [name, active.filter(row => matchesView(row, name, today)).length])),
    reminders: active.filter(row => row.plan.reminder && row.plan.reminder <= today && matchesView(row, "Open", today)),
    briefIds: filterTickets(active, { ...defaults, view: "Open", sort: "Due date" }, today)
      .filter(row => !row.redmineIssueId).slice(0, 50).map(row => row.id),
  };
}

async function overview(userId: string, request: PageRequest) {
  const issues: Ticket[] = [];
  let after = "";
  let sensitive = false;
  for (;;) {
    const items = await batch(userId, after);
    sensitive ||= zoneSensitive(items);
    for (const item of items) issues.push(serialize(item, request.timeZone));
    if (items.length < 250) break;
    after = items[items.length - 1].id;
  }
  const search = request.filters.search.trim();
  const hits = search ? await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Issue" WHERE "userId" = ${userId}
      AND LOWER("description") LIKE ${searchPattern(search)} ESCAPE '!'
  ` : [];
  return { ...ticketPage(issues, request, new Set(hits.map(row => row.id))), zoneSensitive: sensitive };
}

export function loadPersonalTickets(userId: string, request: PageRequest & { rowsOnly?: false }): Promise<TicketPage>;
export function loadPersonalTickets(userId: string, request: PageRequest): Promise<TicketPage | ListRows>;
export async function loadPersonalTickets(userId: string, request: PageRequest) {
  let result: TicketPage | ListRows | null = null;
  try {
    const list = await loadListRows(userId, request);
    if (list && request.rowsOnly) {
      // The client keeps its overview, including whether that depends on the time zone.
      const { zoneSensitive: _, ...rows } = list;
      result = rows;
    } else if (list) {
      const stats = await overviewStats(userId, request);
      result = { ...list, ...stats, zoneSensitive: list.zoneSensitive || stats.zoneSensitive };
    }
  } catch (error) { if (!isLegacyPrismaIssueShapeError(error)) throw error; }
  result ??= await overview(userId, request);
  const mail = result.rows.filter(isMail);
  for (let i = 0; i < mail.length; i += 100) {
    const chunk = mail.slice(i, i + 100);
    const bodies = await prisma.issue.findMany({
      where: { userId, id: { in: chunk.map(row => row.id) } }, select: { id: true, description: true },
    });
    const byId = new Map(bodies.map(row => [row.id, row.description]));
    for (const row of chunk) row.authorName = sender({ ...row, description: byId.get(row.id) ?? null });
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
  const pattern = searchPattern(search);
  const byNumber = Number.isInteger(number) && number > 0 && number <= 2147483647
    ? Prisma.sql`OR "localIssueNumber" = ${number}` : Prisma.empty;
  return prisma.$queryRaw<{ id: string; subject: string; localIssueNumber: number | null }[]>`
    SELECT "id", "subject", "localIssueNumber" FROM "Issue"
    WHERE "userId" = ${userId} AND "source" = 'local' AND "redmineIssueId" IS NULL
      AND (LOWER("subject") LIKE ${pattern} ESCAPE '!' ${byNumber})
    ORDER BY "createdAt" DESC, "id" DESC LIMIT 30
  `;
}
