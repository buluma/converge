import type { Prisma } from "@/src/generated/prisma/client";
import { prisma } from "@/src/lib/db";
import { formatReportDateOnly as day, formatUtcReportDateOnly as utcDay, reportDayDifference, reportIssueDates, reportTimeRange } from "@/src/lib/report-date-window";
import { isBlockedStatus, isDoneStatus, isInProgressStatus } from "@/src/lib/report-status";

const activityLimit = 10_000;
const limitMessage = "More than 10,000 journal updates or time entries. Choose a shorter period or narrow the issue filters.";

// Local logs are not consistently reflected in Issue.spentHours. Sum all dates
// for local tickets only, retaining Redmine's lifetime total for remote issues.
export async function localLifetimeHours(userId: string, where: Prisma.IssueWhereInput) {
  const totals = await prisma.timeEntry.groupBy({
    by: ["issueId"],
    where: { userId, issue: { ...where, source: "local" } },
    _sum: { hours: true },
  });
  return new Map(totals.map(row => [row.issueId, row._sum.hours ?? 0]));
}

function isGeneratedNote(notes: string, author: string | null) {
  if (notes.startsWith("Auto-closed by recurring ticket automation.")) return true;
  if (author) return false;
  if (/^Merged (?:into )?L-\d+(?:, L-\d+)*$/.test(notes)) return true;
  // The workspace writes a comma-separated list of changed field names.
  return notes.startsWith("Updated ") && notes.slice(8).split(", ").every(field =>
    /^(subject|description|priority|tracker|statusName|doneRatio|estimatedHours|startDate|dueDate|tags|pinned|archived|triaged|snooze|reminder|parentId|repeat|attachment)$/.test(field));
}

function progressLabel(value: number | null) {
  if (value == null) return "Not recorded";
  if (value === 0 || value === 100) return value + "%";
  return value < 40 ? "1–39%" : value < 80 ? "40–79%" : "80–99%";
}

function deadline(days: number | null) {
  if (days === null) return "No due date";
  if (days < 0) return "Overdue";
  if (days <= 3) return "Due in 0–3 days";
  return days <= 14 ? "Due in 4–14 days" : "Due in 15+ days";
}

export async function getReportDetails(userId: string, where: Prisma.IssueWhereInput, start: Date, end: Date, formatter: Intl.DateTimeFormat) {
  // Compare calendar days, even when the local UTC offset changes between windows.
  const today = formatter.format(new Date());
  const startKey = day(start);
  const endKey = day(end);
  const length = reportDayDifference(endKey, startKey) + 1;
  if (length > 365) throw new Error("Choose an activity period of 365 days or fewer.");
  const previous = new Date(start);
  previous.setDate(previous.getDate() - length);
  const previousEnd = new Date(start.getTime() - 1);
  const rows = await prisma.issue.findMany({
    where,
    select: {
      id: true, redmineIssueId: true, localIssueNumber: true, subject: true, projectName: true,
      statusName: true, priority: true, assignedToName: true, parentIssueLabel: true, parentIssueId: true,
      updatedOnRemote: true, dueDate: true, doneRatio: true, estimatedHours: true, spentHours: true,
    },
  });
  const lifetime = await localLifetimeHours(userId, where);
  const issues = rows.map(row => {
    const open = !isDoneStatus(row.statusName);
    const { due, days, updated, age } = reportIssueDates(row, today, formatter);
    const owner = row.assignedToName?.trim();
    return {
      id: row.id, number: row.redmineIssueId, localNumber: row.localIssueNumber, subject: row.subject,
      project: row.projectName || "No project", priority: row.priority || "Unset", status: row.statusName,
      assignee: !owner || owner === "Nobody" ? "Unassigned" : owner,
      parent: row.parentIssueLabel || (row.parentIssueId ? "#" + row.parentIssueId : "No parent"),
      open, blocked: open && isBlockedStatus(row.statusName), inProgress: open && isInProgressStatus(row.statusName),
      overdue: open && days !== null && days < 0, deadline: deadline(days), due, updated, age,
      progress: progressLabel(row.doneRatio), estimated: row.estimatedHours, spent: lifetime.get(row.id) ?? row.spentHours,
    };
  });

  const journals = await prisma.issueJournal.findMany({
    where: { issue: where, createdOnRemote: { gte: start, lte: end } },
    select: { id: true, issueId: true, author: true, notes: true, createdOnRemote: true, detailsJson: true },
    take: activityLimit + 1,
    orderBy: { createdOnRemote: "desc" },
  });
  if (journals.length > activityLimit) throw new Error(limitMessage);
  const entries = await prisma.timeEntry.findMany({
    where: { userId, issue: where, spentOn: reportTimeRange(start, end) },
    select: { id: true, issueId: true, redmineTimeEntryId: true, hours: true, activityName: true, authorName: true, source: true, spentOn: true, comments: true },
    take: activityLimit + 1,
    orderBy: { spentOn: "desc" },
  });
  if (entries.length > activityLimit) throw new Error(limitMessage);
  const priorJournals = await prisma.issueJournal.count({
    where: { issue: where, createdOnRemote: { gte: previous, lt: start } },
  });
  const priorTime = await prisma.timeEntry.aggregate({
    where: { userId, issue: where, spentOn: reportTimeRange(previous, previousEnd) },
    _sum: { hours: true }, _count: { id: true },
  });

  return {
    userId, today, issues,
    period: { start: startKey, end: endKey, previousStart: day(previous), previousEnd: day(previousEnd),
      hours: priorTime._sum.hours ?? 0, entries: priorTime._count.id,
      updates: priorJournals },
    journals: journals.map(j => {
      const notes = j.notes?.trim() || "";
      const fields = Array.isArray(j.detailsJson) ? j.detailsJson.flatMap(field => {
        if (!field || typeof field !== "object" || !("name" in field) || typeof field.name !== "string") return [];
        return [field.name.replace(/_id$/, "").replaceAll("_", " ")];
      }) : [];
      const hasComment = Boolean(notes) && !isGeneratedNote(notes, j.author);
      const hasChange = !hasComment || fields.length > 0;
      const kind = !hasComment ? "Change" : hasChange ? "Comment + Change" : "Comment";
      const summary = fields.length ? "Changed " + fields.join(", ") : "";
      return { id: j.id, issueId: j.issueId, author: j.author, notes: [summary, notes].filter(Boolean).join(" · "), date: day(j.createdOnRemote),
        at: j.createdOnRemote.toISOString(), kind, hasComment, hasChange };
    }),
    entries: entries.map(t => ({
      id: t.id, issueId: t.issueId, author: t.authorName?.trim() || null, date: utcDay(t.spentOn),
      hours: t.hours, activity: t.activityName || "Unspecified", notes: t.comments || "",
      source: t.source === "wakatime" ? "WakaTime" : t.source || (t.redmineTimeEntryId != null ? "Redmine" : "Unspecified"),
    })),
  };
}

export type ReportData = Awaited<ReturnType<typeof getReportDetails>>;
export type ReportIssue = ReportData["issues"][number];
