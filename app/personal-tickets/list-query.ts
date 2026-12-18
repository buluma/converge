import { Prisma } from "@/src/generated/prisma/client";
import { prisma } from "@/src/lib/db";
import type { PageRequest } from "./pages";

export function searchPattern(text: string) {
  return "%" + text.trim().toLowerCase().replace(/[!%_]/g, "!$&") + "%";
}

// Page ordinary lists in SQL. Local-day comparisons, custom workflows and thread
// grouping need the same normalization as the editor, so those use the shared filter.
export async function listIds(userId: string, { filters, today, page, pageSize, layout }: PageRequest) {
  const { view, search, priority, status, tracker, source, sort, tag, due, group } = filters;
  if (layout && layout !== "List" || group || tag || due || sort === "Due date" ||
    !["All", "Archived", "Snoozed"].includes(view)) return null;
  const conditions = [
    Prisma.sql`i."userId" = ${userId} AND i."source" = 'local'`,
    view === "Archived" ? Prisma.sql`p.archived = TRUE` : Prisma.sql`COALESCE(p.archived, FALSE) = FALSE`,
  ];
  if (view === "All") conditions.push(Prisma.sql`(p.snooze IS NULL OR p.snooze <= ${today})`);
  if (view === "Snoozed") conditions.push(Prisma.sql`p.snooze > ${today}`);
  if (status) conditions.push(Prisma.sql`i."statusName" = ${status}`);
  if (tracker) conditions.push(Prisma.sql`COALESCE(NULLIF(i.tracker, ''), 'Ticket') = ${tracker}`);
  if (priority) conditions.push(Prisma.sql`COALESCE(NULLIF(i.priority, ''), 'Normal') = ${priority}`);
  if (source) conditions.push(Prisma.sql`CASE WHEN i."redmineIssueId" IS NOT NULL THEN 'Redmine'
    WHEN p.email OR LOWER(i.subject) LIKE '[email]%' THEN 'Email' ELSE 'Manual' END = ${source}`);
  if (search.trim()) {
    const pattern = searchPattern(search);
    conditions.push(Prisma.sql`(LOWER(i.subject) LIKE ${pattern} ESCAPE '!'
      OR LOWER(i.description) LIKE ${pattern} ESCAPE '!'
      OR LOWER(i."authorName") LIKE ${pattern} ESCAPE '!'
      OR LOWER(p.tags) LIKE ${pattern} ESCAPE '!'
      OR 'l-' || CAST(i."localIssueNumber" AS TEXT) LIKE ${pattern} ESCAPE '!')`);
  }
  const order = sort === "Activity" ? Prisma.sql`i."updatedAt" DESC` : sort === "Priority"
    ? Prisma.sql`CASE COALESCE(NULLIF(i.priority, ''), 'Normal') WHEN 'Immediate' THEN 5 WHEN 'Urgent' THEN 4
      WHEN 'High' THEN 3 WHEN 'Normal' THEN 2 WHEN 'Low' THEN 1 ELSE 0 END DESC, i."createdAt" DESC`
    : Prisma.sql`i."createdAt" DESC`;
  const from = Prisma.sql`FROM "Issue" i LEFT JOIN "PersonalPlan" p ON i.id = p."issueId"
    WHERE ${Prisma.join(conditions, " AND ")}`;
  const [{ count }] = await prisma.$queryRaw<{ count: bigint }[]>`SELECT COUNT(*) AS count ${from}`;
  const total = Number(count);
  const maxPage = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(page, maxPage);
  const start = (current - 1) * pageSize;
  const items = await prisma.$queryRaw<{ id: string }[]>`
    SELECT i.id ${from} ORDER BY COALESCE(p.pinned, FALSE) DESC, ${order}, i.id ASC
    LIMIT ${pageSize} OFFSET ${start}
  `;
  return { ids: items.map(row => row.id), total, page: current, start, maxPage };
}
