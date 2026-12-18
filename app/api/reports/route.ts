import type { Prisma } from "@/src/generated/prisma/client";
import { prisma } from "@/src/lib/db";
import { personalTimeZoneSchema } from "@/src/lib/schemas";
import { isOverEstimate } from "@/src/lib/report-hours";
import { requireRedmineClient } from "@/src/lib/auth";
import {
  formatReportDateOnly,
  getEffectiveReportDateWindow,
  parseReportDateOnly,
  reportEntryDay,
  reportIssueDates,
  reportPeriod,
  startOfReportDay,
} from "@/src/lib/report-date-window";

import { isDoneStatus, isBlockedStatus, isInProgressStatus } from "@/src/lib/report-status";
import { trackFailure } from "@/src/lib/telemetry";
import { getReportDetails, localLifetimeHours, ReportRequestError } from "@/app/api/reports/details";

function parseDays(value: string | null): number {
  const parsed = Number.parseInt(value ?? "30", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 30;
  }
  return Math.min(parsed, 365);
}

function buildDaySeries(rawEntries: { day: string; value: number }[], windowStart: Date, windowEnd: Date) {
  const map = new Map<string, number>();
  for (const e of rawEntries) {
    map.set(e.day, (map.get(e.day) ?? 0) + e.value);
  }
  const out: { key: string; value: number }[] = [];
  const cursor = startOfReportDay(windowStart);
  const end = startOfReportDay(windowEnd);
  while (cursor.getTime() <= end.getTime()) {
    const key = formatReportDateOnly(cursor);
    out.push({ key, value: map.get(key) ?? 0 });
    cursor.setDate(cursor.getDate() + 1);
  }
  return out;
}

function parseAssignees(value: string | null): string[] {
  if (!value || value.trim().length === 0) {
    return [];
  }
  return Array.from(
    new Set(
      value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  );
}

function reportFailure(error: unknown, status: 400 | 401 | 500 | 503) {
  trackFailure({
    event: "reports.fetch.failed",
    error,
    metricName: "reports_fetch_failed",
    metricTags: { status_class: status >= 500 ? "5xx" : "4xx" },
    // Bad filters and expired sessions are expected; only server faults should open Sentry issues.
    level: status >= 500 ? "error" : "warn",
  });

  let message = "Unable to fetch report data";
  if (error instanceof ReportRequestError) message = error.message;
  else if (status === 401) message = "Unauthorized";
  else if (status === 503) message = "Report request timed out. Please try again.";
  return Response.json({ error: message }, { status });
}

export async function GET(request: Request) {
  try {
    const { user } = await requireRedmineClient();
    const { searchParams } = new URL(request.url);
    const days = parseDays(searchParams.get("days"));
    const issueIdRaw = searchParams.get("issueId");
    const fromRaw = searchParams.get("from");
    const toRaw = searchParams.get("to");
    const assignees = parseAssignees(searchParams.get("assignees"));

    let issueId: number | null = null;
    if (issueIdRaw && issueIdRaw.trim().length > 0) {
      const parsed = Number.parseInt(issueIdRaw.trim(), 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return reportFailure(new ReportRequestError("Invalid issueId filter"), 400);
      }
      issueId = parsed;
    }

    const fromDate = parseReportDateOnly(fromRaw);
    const toDate = parseReportDateOnly(toRaw);
    if ((fromRaw && !fromDate) || (toRaw && !toDate)) {
      return reportFailure(new ReportRequestError("Invalid date filter. Expected YYYY-MM-DD."), 400);
    }

    const zone = personalTimeZoneSchema.safeParse(searchParams.get("timeZone") ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (!zone.success) return reportFailure(new ReportRequestError("Invalid time zone."), 400);
    const formatter = new Intl.DateTimeFormat("sv-SE", { timeZone: zone.data });
    const today = formatter.format(new Date());
    const { start: windowStart, end: windowEnd } = getEffectiveReportDateWindow(days, fromDate, toDate, parseReportDateOnly(today)!);

    if (windowStart.getTime() > windowEnd.getTime()) {
      return reportFailure(new ReportRequestError("Invalid date range. 'from' must be before or equal to 'to'."), 400);
    }

    const period = reportPeriod(windowStart, windowEnd, formatter);
    const { journalRange, timeWhere } = period;
    const detail = searchParams.get("detail") === "1";
    const project = searchParams.get("project")?.trim();
    const issueWhere: Prisma.IssueWhereInput = {
      userId: user.id,
      ...(issueId ? { redmineIssueId: issueId } : {}),
      ...(project === "No project"
        ? { AND: [{ OR: [{ projectName: null }, { projectName: "" }, { projectName: project }] }] }
        : project ? { projectName: project } : {}),
      ...(!detail && (fromDate || toDate)
        ? {
            updatedOnRemote: {
              ...(fromDate ? { gte: journalRange.gte } : {}),
              ...(toDate ? { lte: journalRange.lte } : {}),
            },
          }
        : {}),
    };

    if (assignees.length > 0) {
      issueWhere.OR = assignees.map((name) => {
        const normalized = name.toLowerCase();
        if (normalized === "unassigned" || normalized === "nobody") {
          return {
            OR: [
              { assignedToName: null },
              { assignedToName: "" },
              { assignedToName: "Nobody" },
            ],
          };
        }
        return {
          assignedToName: { equals: name },
        };
      });
    }

    // The interactive report compares activity for the same current issue cohort.
    if (detail) {
      return Response.json(await getReportDetails(user.id, issueWhere, windowStart, period, formatter, today));
    }

    const timeEntryWhere: Prisma.TimeEntryWhereInput = {
      issue: issueWhere,
      ...timeWhere,
    };

    // Run heavy report queries in sequence to avoid connection-pool starvation under load.
    const statusDist = await prisma.issue.groupBy({
      by: ["statusName"],
      where: issueWhere,
      _count: { statusName: true },
      orderBy: { _count: { statusName: "desc" } },
    });
    const priorityDist = await prisma.issue.groupBy({
      by: ["priority"],
      where: issueWhere,
      _count: { id: true },
      orderBy: { _count: { id: "desc" } },
    });
    const trackerDist = await prisma.issue.groupBy({
      by: ["tracker"],
      where: issueWhere,
      _count: { id: true },
      orderBy: { _count: { id: "desc" } },
    });
    const categoryDist = await prisma.issue.groupBy({
      by: ["categoryName"],
      where: issueWhere,
      _count: { id: true },
      orderBy: { _count: { id: "desc" } },
    });
    const projectDist = await prisma.issue.groupBy({
      by: ["projectName"],
      where: issueWhere,
      _count: { id: true },
      orderBy: { _count: { id: "desc" } },
    });
    const assigneeDist = await prisma.issue.groupBy({
      by: ["assignedToName"],
      where: issueWhere,
      _count: { id: true },
      orderBy: { _count: { id: "desc" } },
    });
    const totalIssues = await prisma.issue.count({ where: issueWhere });
    const totalWithDueDate = await prisma.issue.count({
      where: {
        ...issueWhere,
        dueDate: { not: null },
      },
    });
    const journalsByDay = await prisma.issueJournal.groupBy({
      by: ["createdOnRemote"],
      where: {
        issue: issueWhere,
        createdOnRemote: journalRange,
      },
      _count: { id: true },
    });
    const timeEntriesByDay = await prisma.timeEntry.groupBy({
      by: ["spentOn", "source"],
      where: timeEntryWhere,
      _sum: { hours: true },
      _count: { id: true },
    });
    const timeEntriesTotal = await prisma.timeEntry.aggregate({
      where: timeEntryWhere,
      _sum: { hours: true },
      _count: { id: true },
    });
    const timeEntriesByActivity = await prisma.timeEntry.groupBy({
      by: ["activityName"],
      where: timeEntryWhere,
      _sum: { hours: true },
      _count: { id: true },
      orderBy: { _sum: { hours: "desc" } },
    });
    const timeEntriesByUser = await prisma.timeEntry.groupBy({
      by: ["authorName"],
      where: timeEntryWhere,
      _sum: { hours: true },
      _count: { id: true },
      orderBy: { _sum: { hours: "desc" } },
    });
    const recentJournals = await prisma.issueJournal.findMany({
      where: {
        issue: issueWhere,
        createdOnRemote: journalRange,
      },
      orderBy: { createdOnRemote: "desc" },
      take: 20,
      select: {
        id: true,
        issue: { select: { redmineIssueId: true, subject: true } },
        author: true,
        notes: true,
        createdOnRemote: true,
      },
    });
    const recentTimeEntries = await prisma.timeEntry.findMany({
      where: timeEntryWhere,
      orderBy: { spentOn: "desc" },
      take: 20,
      select: {
        id: true,
        hours: true,
        activityName: true,
        authorName: true,
        spentOn: true,
        source: true,
        issue: { select: { redmineIssueId: true, subject: true } },
      },
    });
    const issueHealthRows = await prisma.issue.findMany({
      where: issueWhere,
      select: {
        id: true,
        statusName: true,
        parentIssueLabel: true,
        dueDate: true,
        updatedOnRemote: true,
        doneRatio: true,
        assignedToName: true,
        estimatedHours: true,
        spentHours: true,
      },
    });

    const lifetime = await localLifetimeHours(user.id, issueWhere);
    const overdueByParentMap = new Map<string, number>();

    // Helper: group by day
    const journalDayEntries = journalsByDay.map(j => ({
      day: formatter.format(j.createdOnRemote),
      value: j._count.id,
    }));

    const timeDayEntries = timeEntriesByDay.map(t => ({
      day: reportEntryDay(t, formatter),
      value: t._sum.hours ?? 0,
    }));

    const dueBuckets = new Map<string, number>([
      ["Overdue", 0],
      ["Due 0-3d", 0],
      ["Due 4-14d", 0],
      ["Due 15d+", 0],
      ["No due date", 0],
    ]);

    const agingBuckets = new Map<string, number>([
      ["Activity < 7d", 0],
      ["Activity 7-29d", 0],
      ["Activity 30-90d", 0],
      ["Activity > 90d", 0],
    ]);

    const progressBuckets = new Map<string, number>([
      ["Not recorded", 0],
      ["0%", 0],
      ["1-39%", 0],
      ["40-79%", 0],
      ["80-99%", 0],
      ["100%", 0],
    ]);

    let openIssues = 0;
    let closedIssues = 0;
    let blockedOpenIssues = 0;
    let inProgressOpenIssues = 0;
    let overdueOpenIssues = 0;
    let unassignedOpenIssues = 0;
    let staleOpenIssues7d = 0;
    let staleOpenIssues30d = 0;
    let doneRatioSumOpen = 0;
    let openWithDoneRatio = 0;
    let estimatedOpenIssues = 0;
    let spentOpenIssues = 0;
    let overspentOpenIssues = 0;

    for (const issue of issueHealthRows) {
      const done = isDoneStatus(issue.statusName);
      const blocked = isBlockedStatus(issue.statusName);
      const inProgress = isInProgressStatus(issue.statusName);
      const doneRatio = issue.doneRatio;

      if (done) closedIssues += 1;
      else openIssues += 1;

      if (doneRatio == null) progressBuckets.set("Not recorded", (progressBuckets.get("Not recorded") ?? 0) + 1);
      else if (doneRatio === 0) progressBuckets.set("0%", (progressBuckets.get("0%") ?? 0) + 1);
      else if (doneRatio < 40) progressBuckets.set("1-39%", (progressBuckets.get("1-39%") ?? 0) + 1);
      else if (doneRatio < 80) progressBuckets.set("40-79%", (progressBuckets.get("40-79%") ?? 0) + 1);
      else if (doneRatio < 100) progressBuckets.set("80-99%", (progressBuckets.get("80-99%") ?? 0) + 1);
      else progressBuckets.set("100%", (progressBuckets.get("100%") ?? 0) + 1);

      if (done) continue;
      const { days: diffDays, age: staleDays } = reportIssueDates(issue, today, formatter);
      const spent = lifetime.get(issue.id) ?? issue.spentHours ?? 0;
      if (diffDays === null) {
        dueBuckets.set("No due date", (dueBuckets.get("No due date") ?? 0) + 1);
      } else {
        if (diffDays < 0) dueBuckets.set("Overdue", (dueBuckets.get("Overdue") ?? 0) + 1);
        else if (diffDays <= 3) dueBuckets.set("Due 0-3d", (dueBuckets.get("Due 0-3d") ?? 0) + 1);
        else if (diffDays <= 14) dueBuckets.set("Due 4-14d", (dueBuckets.get("Due 4-14d") ?? 0) + 1);
        else dueBuckets.set("Due 15d+", (dueBuckets.get("Due 15d+") ?? 0) + 1);
      }

      if (staleDays < 7) agingBuckets.set("Activity < 7d", (agingBuckets.get("Activity < 7d") ?? 0) + 1);
      else if (staleDays < 30) agingBuckets.set("Activity 7-29d", (agingBuckets.get("Activity 7-29d") ?? 0) + 1);
      else if (staleDays <= 90) agingBuckets.set("Activity 30-90d", (agingBuckets.get("Activity 30-90d") ?? 0) + 1);
      else agingBuckets.set("Activity > 90d", (agingBuckets.get("Activity > 90d") ?? 0) + 1);

      if (blocked) blockedOpenIssues += 1;
      if (inProgress) inProgressOpenIssues += 1;
      if (!issue.assignedToName || issue.assignedToName.trim().length === 0 || issue.assignedToName === "Nobody") {
        unassignedOpenIssues += 1;
      }
      if (diffDays !== null && diffDays < 0) {
        overdueOpenIssues += 1;
        const label = issue.parentIssueLabel || "No parent";
        overdueByParentMap.set(label, (overdueByParentMap.get(label) ?? 0) + 1);
      }
      if (staleDays >= 7) staleOpenIssues7d += 1;
      if (staleDays >= 30) staleOpenIssues30d += 1;

      if (doneRatio != null) {
        doneRatioSumOpen += doneRatio;
        openWithDoneRatio += 1;
      }

      if ((issue.estimatedHours ?? 0) > 0) estimatedOpenIssues += 1;
      if (spent > 0) spentOpenIssues += 1;
      if (isOverEstimate(spent, issue.estimatedHours)) {
        overspentOpenIssues += 1;
      }
    }

    return Response.json({
      aggregates: {
        byStatus: statusDist.map(s => ({ name: s.statusName, count: s._count.statusName })),
        byPriority: priorityDist.map(p => ({ name: p.priority || "Unset", count: p._count.id })),
        byTracker: trackerDist.map(t => ({ name: t.tracker || "Unknown", count: t._count.id })),
        byCategory: categoryDist
          .slice(0, 10)
          .map(c => ({ name: c.categoryName || "Uncategorized", count: c._count.id })),
        byProject: projectDist.slice(0, 10).map(p => ({ name: p.projectName || "Unknown", count: p._count.id })),
        byAssignee: assigneeDist.slice(0, 10).map(a => ({ name: a.assignedToName || "Unassigned", count: a._count.id })),
      },
      stats: {
        totalIssues,
        totalWithDueDate,
        overdueParents: Array.from(overdueByParentMap.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([label, count]) => ({ label, count })),
        totalTimeHours: Number((timeEntriesTotal._sum.hours ?? 0).toFixed(1)),
        totalTimelogs: timeEntriesTotal._count.id,
        openIssues,
        closedIssues,
        blockedOpenIssues,
        inProgressOpenIssues,
        overdueOpenIssues,
        unassignedOpenIssues,
        staleOpenIssues7d,
        staleOpenIssues30d,
        avgDoneRatioOpen: openWithDoneRatio > 0 ? Math.round(doneRatioSumOpen / openWithDoneRatio) : 0,
        estimatedOpenIssues,
        spentOpenIssues,
        overspentOpenIssues,
      },
      trends: {
        journalDaySeries: buildDaySeries(journalDayEntries, windowStart, windowEnd),
        timeDaySeries: buildDaySeries(timeDayEntries, windowStart, windowEnd)
          .map(point => ({ ...point, value: Number(point.value.toFixed(1)) })),
        byActivity: timeEntriesByActivity.slice(0, 8).map(a => ({
          name: a.activityName || "Unknown",
          hours: Number((a._sum.hours ?? 0).toFixed(1)),
          count: a._count.id,
        })),
        byUser: timeEntriesByUser.slice(0, 8).map(u => ({
          name: u.authorName || "Unknown",
          hours: Number((u._sum.hours ?? 0).toFixed(1)),
          count: u._count.id,
        })),
        dueBuckets: Array.from(dueBuckets.entries()).map(([name, count]) => ({ name, count })),
        agingBuckets: Array.from(agingBuckets.entries()).map(([name, count]) => ({ name, count })),
        progressBuckets: Array.from(progressBuckets.entries()).map(([name, count]) => ({ name, count })),
      },
      recent: {
        journals: recentJournals.map(j => ({
          id: j.id,
          issueId: j.issue.redmineIssueId,
          issueSubject: j.issue.subject,
          author: j.author,
          notes: j.notes,
          createdOnRemote: j.createdOnRemote.toISOString(),
        })),
        timeEntries: recentTimeEntries.map(t => ({
          id: t.id,
          issueId: t.issue.redmineIssueId,
          issueSubject: t.issue.subject,
          hours: t.hours,
          activityName: t.activityName,
          authorName: t.authorName,
          spentOn: reportEntryDay(t, formatter),
        })),
      },
    });
  } catch (error) {
    if (error instanceof ReportRequestError) return reportFailure(error, 400);
    const message = error instanceof Error ? error.message : "";
    const timeout = message.includes("statement timeout") || message.includes("code: \"57014\"") || message.includes("P2024");
    return reportFailure(error, message === "Unauthorized" ? 401 : timeout ? 503 : 500);
  }
}
