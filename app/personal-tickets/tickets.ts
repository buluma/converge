import { isDoneStatus, isInProgressStatus } from "@/src/lib/issue-utils";

export const priorities = ["Low", "Normal", "High", "Urgent", "Immediate"];
export const trackers = ["Task", "Ticket", "Subtask", "Bug", "Feature", "Support"];
export const statuses = ["New", "In Progress", "Resolved", "Feedback", "Closed", "Pause", "Hold"];
export const views = ["All", "Inbox", "Today", "Upcoming", "Overdue", "Completed", "Open", "In Progress", "Snoozed", "Archived"] as const;
export type View = typeof views[number];
export type Plan = {
  pinned?: boolean;
  archived?: boolean;
  triaged?: boolean;
  email?: boolean;
  reminder?: string | null;
  snooze?: string | null;
  parentId?: string | null;
  mergedInto?: string | null;
  nextId?: string | null;
  repeat?: string | null;
  tags?: string;
};
export type Ticket = {
  id: string;
  localIssueNumber: number | null;
  redmineIssueId: number | null;
  subject: string;
  description: string | null;
  priority: string | null;
  statusName: string;
  tracker: string | null;
  authorName: string | null;
  startDate: string | null;
  dueDate: string | null;
  estimatedHours: number | null;
  doneRatio: number | null;
  createdAt: string;
  updatedAt: string;
  plan: Plan;
  options?: string[];
  closedStatuses?: string[];
  personalFiles: { id: string; filename: string }[];
};

export function isComplete(ticket: Pick<Ticket, "statusName" | "closedStatuses">, name = ticket.statusName) {
  return ticket.closedStatuses?.includes(name) ?? isDoneStatus(name);
}

export function catalogClosure(options: { name: string; isClosed?: boolean }[]) {
  return options.some(item => item.isClosed !== undefined)
    ? options.filter(item => item.isClosed ?? isDoneStatus(item.name)).map(item => item.name)
    : undefined;
}

// Older forms stored browser-local midnight. Workspace dates use UTC midnight as a date-only value.
export function calendarDay(date: Date | null, timeZone: string) {
  if (!date) return null;
  const iso = date.toISOString();
  if (iso.endsWith("T00:00:00.000Z")) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("sv-SE", { timeZone }).format(date);
}

export function day(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function nextDate(value: string, repeat: string) {
  const date = new Date(value + "T00:00:00Z");
  if (repeat === "monthly") {
    const original = date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth() + 2, 0);
    date.setUTCDate(Math.min(original, date.getUTCDate()));
  } else {
    date.setUTCDate(date.getUTCDate() + (repeat === "weekly" ? 7 : 1));
  }
  return date.toISOString().slice(0, 10);
}

export function quickDraft(value: string, today: string) {
  const matched = value.trim().match(/^(.+?)\s+@(today|tomorrow|next week)$/i);
  if (!matched) return { subject: value.trim() };
  const when = matched[2].toLowerCase();
  return { subject: matched[1].trim(), dueDate: when === "today" ? today : nextDate(today, when === "tomorrow" ? "daily" : "weekly") };
}

export function isMail(ticket: Pick<Ticket, "subject" | "plan">) {
  return ticket.plan.email || /^\[email\]\s*/i.test(ticket.subject);
}

export function title(subject: string) {
  return subject.replace(/^\[email\]\s*/i, "");
}

export function threadKey(subject: string) {
  return title(subject).replace(/^(?:(?:re|fw|fwd):\s*)+/i, "").trim().replace(/\s+/g, " ").toLowerCase();
}

export function sender(ticket: Ticket) {
  return ticket.description?.match(/^(?:from|sender):[ \t]*(.+)$/im)?.[1] || ticket.authorName;
}

export function matchesView(ticket: Ticket, view: View, today: string) {
  const { plan, dueDate, statusName } = ticket;
  if (plan.archived || view === "Archived") return !!plan.archived && view === "Archived";
  const sleeping = !!plan.snooze && plan.snooze > today;
  if (sleeping || view === "Snoozed") return sleeping && view === "Snoozed";
  if (view === "All") return true;
  const done = isComplete(ticket);
  if (done || view === "Completed") return done && view === "Completed";
  switch (view) {
    case "Open": return true;
    case "Inbox": return isMail(ticket) && !plan.triaged;
    case "In Progress": return isInProgressStatus(statusName);
    case "Today": return dueDate === today;
    case "Upcoming": return !!dueDate && dueDate > today;
    case "Overdue": return !!dueDate && dueDate < today;
  }
}

export function dueText(ticket: Ticket, today: string) {
  const due = ticket.dueDate;
  if (!due) return "—";
  if (isComplete(ticket)) return due;
  if (due === today) return "Today";
  if (due === nextDate(today, "daily")) return "Tomorrow";
  if (due < today) return (Date.parse(today) - Date.parse(due)) / 86400000 + "d overdue";
  return due;
}

export const defaults = {
  view: "All" as View, search: "", status: "", tracker: "", priority: "", source: "", tag: "",
  due: "", sort: "Created", group: false,
};
export type Filters = typeof defaults;

export function filterTickets(tickets: Ticket[], filters: Filters, today: string, descriptionMatches?: Set<string>) {
  const { search, status, priority, tracker, due, source, sort, tag, view } = filters;
  return tickets.filter(ticket => {
    if (!matchesView(ticket, view, today)) return false;
    if (status && ticket.statusName !== status) return false;
    if (priority && (ticket.priority || "Normal") !== priority) return false;
    if (tracker && (ticket.tracker || "Ticket") !== tracker) return false;
    if (due && due !== ticket.dueDate) return false;
    if (source && source !== (ticket.redmineIssueId ? "Redmine" : isMail(ticket) ? "Email" : "Manual")) return false;
    if (tag && !ticket.plan.tags?.split(",").map(value => value.trim()).includes(tag)) return false;
    return !search || descriptionMatches?.has(ticket.id) || ["L-" + ticket.localIssueNumber, ticket.subject, ticket.description, ticket.plan.tags, sender(ticket)]
      .some(value => value?.toLowerCase().includes(search.toLowerCase().trim()));
  }).sort((a, b) => {
    if (!!a.plan.pinned !== !!b.plan.pinned) return a.plan.pinned ? -1 : 1;
    if (sort === "Priority") return priorities.indexOf(b.priority || "Normal") - priorities.indexOf(a.priority || "Normal");
    if (sort === "Due date") return (a.dueDate || "z").localeCompare(b.dueDate || "z");
    if (sort === "Activity") return b.updatedAt.localeCompare(a.updatedAt);
    return b.createdAt.localeCompare(a.createdAt);
  });
}
