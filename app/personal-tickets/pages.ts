import { defaults, filterTickets, isMail, matchesView, threadKey, type Filters, type Ticket } from "./tickets";

export type PageRequest = { rowsOnly?: boolean; layout?: string; filters: Filters; today: string; timeZone: string; page: number; pageSize: number };
export const metrics = ["Open", "In Progress", "Today", "Overdue", "Completed"] as const;
export type TicketPage = ReturnType<typeof ticketPage>;
export type ListRows = Pick<TicketPage, "rows" | "total" | "page" | "maxPage" | "start" | "replies" | "children">;

export function ticketPage(issues: Ticket[], { filters, today, layout = "List", page: requested, pageSize }: PageRequest, descriptionMatches?: Set<string>) {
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
  const rows = layout === "List" ? ordered.slice(start, start + pageSize) : ordered;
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
    rows, total, page, maxPage, start, choices, count: issues.length,
    replies: Object.fromEntries(rows.map(row => [row.id, isMail(row) ? threads.get(threadKey(row.subject)) ?? 0 : 0])),
    children: issues.filter(row => row.plan.parentId && ids.has(row.plan.parentId) && !row.plan.archived),
    metrics: Object.fromEntries(metrics.map(name => [name, issues.filter(row => matchesView(row, name, today)).length])),
    reminders: issues.filter(row => row.plan.reminder && row.plan.reminder <= today && matchesView(row, "Open", today)),
    briefIds: filterTickets(issues, { ...defaults, view: "Open", sort: "Due date" }, today)
      .filter(row => !row.redmineIssueId).slice(0, 50).map(row => row.id),
  };
}
