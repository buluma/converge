import { isInProgressStatus } from "@/src/lib/issue-utils";
import { isComplete, defaults, filterTickets, isMail, matchesView, threadKey, type Filters, type Ticket } from "./tickets";

export function laneIndex(ticket: Ticket) {
  return isComplete(ticket) ? 2 : isInProgressStatus(ticket.statusName) ? 1 : 0;
}

export function calendarMonth(today: string, offset: number) {
  const month = new Date(today + "T00:00:00Z");
  month.setUTCMonth(month.getUTCMonth() + offset, 1);
  return month;
}

export type PageRequest = { offsets?: number[]; monthOffset?: number; rowsOnly?: boolean; layout?: string; filters: Filters; today: string; timeZone: string; page: number; pageSize: number };
export const metrics = ["Open", "In Progress", "Today", "Overdue", "Completed"] as const;
export type TicketPage = ReturnType<typeof ticketPage> & { timedOut?: boolean; zoneSensitive?: boolean };
export type ListRows = Pick<TicketPage, "rows" | "total" | "page" | "maxPage" | "start" | "replies" | "children">;

export function ticketPage(issues: Ticket[], { filters, today, offsets = [], monthOffset = 0, layout = "List", page: requested, pageSize }: PageRequest, descriptionMatches?: Set<string>) {
  const filtered = filterTickets(issues, filters, today, descriptionMatches);
  const groups = new Map<string, Ticket[]>();
  if (filters.group) {
    for (const ticket of filtered) {
      const key = isMail(ticket) ? "mail:" + threadKey(ticket.subject) : ticket.id;
      const group = groups.get(key) || [];
      group.push(ticket);
      groups.set(key, group);
    }
  }
  const ordered = filters.group ? [...groups.values()].flat() : filtered;
  const total = ordered.length;
  const maxPage = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, requested), maxPage);
  const start = (page - 1) * pageSize;
  const counts = [0, 0, 0];
  let rows: Ticket[];
  if (layout === "Kanban") {
    rows = ordered.filter(ticket => {
      const index = laneIndex(ticket);
      const position = counts[index]++ - (offsets[index] ?? 0);
      return position >= 0 && position < pageSize;
    });
  } else if (layout === "Calendar") {
    const from = calendarMonth(today, monthOffset);
    const until = calendarMonth(today, monthOffset + 1);
    from.setUTCDate(1 - 7);
    until.setUTCDate(1 + 7);
    const first = from.toISOString().slice(0, 10);
    const end = until.toISOString().slice(0, 10);
    rows = ordered.filter(ticket => {
      if (ticket.dueDate) return ticket.dueDate >= first && ticket.dueDate < end;
      const position = counts[0]++ - (offsets[0] ?? 0);
      return position >= 0 && position < pageSize;
    });
  } else {
    rows = ordered.slice(start, start + pageSize);
  }
  const ids = new Set(rows.map(row => row.id));
  const threads = new Map<string, number>();
  for (const issue of issues) {
    if (issue.plan.archived || !isMail(issue)) continue;
    const key = threadKey(issue.subject);
    threads.set(key, (threads.get(key) ?? 0) + 1);
  }
  const choices = {
    statuses: [...new Set(issues.map(row => row.statusName))],
    priorities: [...new Set(issues.map(row => row.priority || "Normal"))],
    trackers: [...new Set(issues.map(row => row.tracker || "Ticket"))],
    tags: [...new Set(issues.flatMap(row => row.plan.tags?.split(",").map(tag => tag.trim()) ?? []))],
  };
  return {
    rows, counts, total, page, maxPage, start, choices, count: issues.length,
    replies: Object.fromEntries(rows.map(row => [row.id, isMail(row) ? threads.get(threadKey(row.subject)) ?? 0 : 0])),
    children: layout !== "List" ? [] : issues.filter(row => row.plan.parentId && ids.has(row.plan.parentId) && !row.plan.archived),
    metrics: Object.fromEntries(metrics.map(name => [name, issues.filter(row => matchesView(row, name, today)).length])),
    reminders: issues.filter(row => row.plan.reminder && row.plan.reminder <= today && matchesView(row, "Open", today)),
    briefIds: filterTickets(issues, { ...defaults, view: "Open", sort: "Due date" }, today)
      .filter(row => !row.redmineIssueId).slice(0, 50).map(row => row.id),
  };
}
