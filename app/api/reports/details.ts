import type { Prisma } from "@/src/generated/prisma/client";
import { prisma } from "@/src/lib/db";
import { formatReportDateOnly as day, formatUtcReportDateOnly as utcDay } from "@/src/lib/report-date-window";
import { isBlockedStatus, isDoneStatus, isInProgressStatus } from "@/src/lib/report-status";

const dayMs = 86_400_000;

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

export async function getReportDetails(userId: string, where: Prisma.IssueWhereInput, start: Date, end: Date) {
  // Compare calendar days, even when the local UTC offset changes between windows.
  const today = day(new Date());
  const startKey = day(start);
  const endKey = day(end);
  const length = (Date.parse(endKey) - Date.parse(startKey)) / dayMs + 1;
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
  const issues = rows.map(row => {
    const open = !isDoneStatus(row.statusName);
    const due = row.dueDate ? utcDay(row.dueDate) : null;
    const days = due ? (Date.parse(due) - Date.parse(today)) / dayMs : null;
    const updated = day(row.updatedOnRemote);
    const age = (Date.parse(today) - Date.parse(updated)) / dayMs;
    const owner = row.assignedToName?.trim();
    return {
      id: row.id, number: row.redmineIssueId, localNumber: row.localIssueNumber, subject: row.subject,
      project: row.projectName || "No project", priority: row.priority || "Unset", status: row.statusName,
      assignee: !owner || owner === "Nobody" ? "Unassigned" : owner,
      parent: row.parentIssueLabel || (row.parentIssueId ? "#" + row.parentIssueId : "No parent"),
      open, blocked: open && isBlockedStatus(row.statusName), inProgress: open && isInProgressStatus(row.statusName),
      overdue: open && days !== null && days < 0, deadline: deadline(days), due, updated, age,
      progress: progressLabel(row.doneRatio), estimated: row.estimatedHours, spent: row.spentHours,
    };
  });

  const journals = await prisma.issueJournal.findMany({
    where: { issue: where, createdOnRemote: { gte: start, lte: end } },
    select: { id: true, issueId: true, author: true, notes: true, createdOnRemote: true, detailsJson: true },
    orderBy: { createdOnRemote: "desc" },
  });
  const entries = await prisma.timeEntry.findMany({
    where: { userId, issue: where, spentOn: { gte: new Date(startKey), lte: new Date(endKey) } },
    select: { id: true, issueId: true, hours: true, activityName: true, authorName: true, source: true, spentOn: true, comments: true },
    orderBy: { spentOn: "desc" },
  });
  const priorJournals = await prisma.issueJournal.count({
    where: { issue: where, createdOnRemote: { gte: previous, lt: start } },
  });
  const priorTime = await prisma.timeEntry.aggregate({
    where: { userId, issue: where, spentOn: { gte: new Date(day(previous)), lt: new Date(startKey) } },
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
      const change = !notes || fields.length > 0 || /^(Updated |Merged |Auto-closed by recurring ticket automation)/.test(notes);
      const summary = fields.length ? "Changed " + fields.join(", ") : "";
      return { id: j.id, issueId: j.issueId, author: j.author, notes: [summary, notes].filter(Boolean).join(" · "), date: day(j.createdOnRemote),
        at: j.createdOnRemote.toISOString(), kind: change ? "Change" : "Comment" };
    }),
    entries: entries.map(t => ({
      id: t.id, issueId: t.issueId, author: t.authorName?.trim() || null, date: utcDay(t.spentOn),
      hours: t.hours, activity: t.activityName || "Unspecified", notes: t.comments || "",
      source: t.source === "wakatime" ? "WakaTime" : t.source || "Unspecified",
    })),
  };
}

export type ReportData = Awaited<ReturnType<typeof getReportDetails>>;
export type ReportIssue = ReportData["issues"][number];
