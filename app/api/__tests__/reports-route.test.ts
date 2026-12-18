import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockJournalGroupBy = vi.fn().mockResolvedValue([]);
const mockTimeEntryFindMany = vi.fn().mockResolvedValue([]);
const mockTimeEntryGroupBy = vi.fn().mockResolvedValue([]);

const mockTrackFailure = vi.fn();
vi.mock("@/src/lib/telemetry", () => ({ trackFailure: mockTrackFailure }));
vi.mock("@/src/lib/auth", () => ({
  requireCurrentUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  requireRedmineClient: vi.fn().mockResolvedValue({ user: { id: "user-1" } }),
}));
vi.mock("@/src/lib/db", () => ({
  prisma: {
    issue: {
      groupBy: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
    },
    issueJournal: {
      groupBy: mockJournalGroupBy,
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
    },
    wakaTimeDailySummary: { findMany: vi.fn().mockResolvedValue([]) },
    timeEntry: {
      groupBy: mockTimeEntryGroupBy,
      aggregate: vi.fn().mockResolvedValue({ _sum: { hours: null }, _count: { id: 0 } }),
      findMany: mockTimeEntryFindMany,
    },
  },
}));

describe("/api/reports day buckets", () => {
  beforeEach(() => {
    vi.stubEnv("TZ", "Africa/Nairobi");
    mockJournalGroupBy.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("includes a noon journal in the selected local day", async () => {
    const createdOnRemote = new Date(2026, 10, 27, 12);
    expect(createdOnRemote.toISOString()).toBe("2026-11-27T09:00:00.000Z");
    mockJournalGroupBy.mockResolvedValue([{ createdOnRemote, _count: { id: 1 } }]);
    const { GET } = await import("@/app/api/reports/route");

    const response = await GET(new Request("http://localhost/api/reports?from=2026-11-27&to=2026-11-27"));

    expect(response.status).toBe(200);
    expect(mockJournalGroupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        createdOnRemote: {
          gte: new Date("2026-11-26T21:00:00.000Z"),
          lte: new Date("2026-11-27T20:59:59.999Z"),
        },
      }),
    }));
    const { trends } = await response.json();
    expect(trends.journalDaySeries).toEqual([{ key: "2026-11-27", value: 1 }]);
  });

  it("returns contiguous local dates across a month boundary", async () => {
    mockJournalGroupBy.mockResolvedValue([
      { createdOnRemote: new Date(2026, 11, 1, 1), _count: { id: 1 } },
    ]);
    const { GET } = await import("@/app/api/reports/route");

    const response = await GET(new Request("http://localhost/api/reports?from=2026-11-30&to=2026-12-02"));

    expect(response.status).toBe(200);
    const { trends } = await response.json();
    expect(trends.journalDaySeries).toEqual([
      { key: "2026-11-30", value: 0 },
      { key: "2026-12-01", value: 1 },
      { key: "2026-12-02", value: 0 },
    ]);
  });

  it("uses the selected calendar date for time entries in a negative-offset timezone", async () => {
    vi.stubEnv("TZ", "America/New_York");
    const spentOn = new Date("2026-11-30");
    const createdOnRemote = new Date(2026, 10, 30, 23);
    mockTimeEntryGroupBy.mockResolvedValueOnce([{ spentOn, _sum: { hours: 2.5 }, _count: { id: 1 } }]);
    mockJournalGroupBy.mockResolvedValue([{ createdOnRemote, _count: { id: 1 } }]);
    const { GET } = await import("@/app/api/reports/route");

    const response = await GET(new Request("http://localhost/api/reports?from=2026-11-30&to=2026-11-30"));

    expect(response.status).toBe(200);
    expect.soft(mockTimeEntryGroupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ["spentOn", "source"],
      where: expect.objectContaining({
        OR: [
          { spentOn: { gte: new Date("2026-11-30T05:00:00Z"), lt: new Date("2026-12-01T05:00:00Z"), not: new Date("2026-12-01") } },
          { spentOn, OR: [{ source: null }, { source: { not: "calendar" } }] },
          { spentOn: new Date("2026-12-01"), source: "calendar" },
        ],
      }),
    }));
    expect(mockJournalGroupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        createdOnRemote: {
          gte: new Date("2026-11-30T05:00:00.000Z"),
          lte: new Date("2026-12-01T04:59:59.999Z"),
        },
      }),
    }));
    const { trends } = await response.json();
    expect.soft(trends.timeDaySeries).toEqual([{ key: "2026-11-30", value: 2.5 }]);
    expect(trends.journalDaySeries).toEqual([{ key: "2026-11-30", value: 1 }]);
  });
});

it("encodes time report project names and preserves totals and numeric formatting", async () => {
  mockTimeEntryFindMany.mockResolvedValueOnce(
    ["Platform", " +1", 'Team, "North"\nPlatform', "\r=1"].map((projectName, index) => ({
      hours: index === 0 ? -1.25 : 2,
      issue: { projectName, redmineIssueId: index + 1 },
    })),
  );
  const { GET } = await import("@/app/api/reports/time-export/route");

  const response = await GET(new Request("http://localhost/api/reports/time-export?format=csv"));

  expect(response.status).toBe(200);
  expect(await response.text()).toBe([
    "Project,Total Hours,Entries,Issues,Redmine Hours,WakaTime Hours",
    "Platform,-1.25,1,1,-1.25,0.00",
    "' +1,2.00,1,1,2.00,0.00",
    '"Team, ""North""\nPlatform",2.00,1,1,2.00,0.00',
    "\"'\r=1\",2.00,1,1,2.00,0.00",
    "TOTAL,4.75,4,4,4.75,0.00",
  ].join("\n"));
});

it("keeps the current queue independent of activity dates and distinguishes missing progress", async () => {
  const { prisma } = await import("@/src/lib/db");
  const { GET } = await import("@/app/api/reports/route");
  const issue = { id: "local", statusName: "New", assignedToName: "Nobody", dueDate: new Date("2020-01-01"),
    updatedOnRemote: new Date("2020-01-01"), priority: null, doneRatio: null };
  vi.mocked(prisma.issue.findMany).mockResolvedValueOnce([issue, { ...issue, id: "done", statusName: "Resolved" }] as never);
  mockJournalGroupBy.mockResolvedValue([]);
  const response = await GET(new Request("http://localhost/api/reports?detail=1&project=Ops&from=2026-12-01&to=2026-12-02"));
  const data = await response.json();
  expect(data.issues).toEqual([
    expect.objectContaining({ open: true, overdue: true, progress: "Not recorded", priority: "Unset", assignee: "Unassigned" }),
    expect.objectContaining({ open: false, overdue: false }),
  ]);
  expect(prisma.issue.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "user-1", projectName: "Ops" } }));
  expect(data.period).toMatchObject({ previousStart: "2026-11-29", previousEnd: "2026-11-30" });
});

it("scopes both periods to the same owner, keeps all entries and labels changes", async () => {
  const { prisma } = await import("@/src/lib/db");
  const { GET } = await import("@/app/api/reports/route");
  const date = new Date("2026-12-02T12:00:00Z");
  const journal = { id: "j", issueId: "i", createdOnRemote: date, notes: "Reviewed" };
  vi.mocked(prisma.issueJournal.findMany).mockResolvedValueOnce([
    journal, { ...journal, notes: "Updated statusName" }, { ...journal, notes: null, detailsJson: [{ name: "status_id" }] },
  ] as never);
  mockTimeEntryFindMany.mockResolvedValueOnce(Array.from({ length: 24 }, (_, id) => ({
    id: String(id), issueId: "i", spentOn: date, source: "wakatime", hours: 0.25,
  })));
  const res = await GET(new Request("http://localhost/api/reports?detail=1&timeZone=UTC&from=2026-12-01&to=2026-12-02"));
  const data = await res.json();
  expect(data.journals.map((item: { kind: string }) => item.kind)).toEqual(["Comment", "Change", "Change"]);
  expect(data.journals[2].notes).toContain("status");
  expect(data.entries).toHaveLength(24);
  expect(data.entries[0]).toMatchObject({ source: "WakaTime", author: null, hours: 0.25 });
  expect(mockTimeEntryFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
    where: { userId: "user-1", issue: { userId: "user-1" }, spentOn: { gte: new Date("2026-12-01"), lt: new Date("2026-12-03") } },
  }));
  expect(prisma.timeEntry.aggregate).toHaveBeenLastCalledWith(expect.objectContaining({
    where: { userId: "user-1", issue: { userId: "user-1" }, spentOn: { gte: new Date("2026-11-29"), lt: new Date("2026-12-01") } },
  }));
});

it("keeps overdue parents and due buckets aligned with open issues in the summary response", async () => {
  const { prisma } = await import("@/src/lib/db");
  const { GET } = await import("@/app/api/reports/route");
  const issue = { statusName: "Open", parentIssueLabel: "#42", updatedOnRemote: new Date(),
    dueDate: new Date("2020-01-01"), doneRatio: null };
  vi.mocked(prisma.issue.findMany).mockResolvedValueOnce([issue, { ...issue, statusName: "Closed", doneRatio: 0 }] as never);
  vi.mocked(prisma.issue.groupBy).mockResolvedValueOnce([]).mockResolvedValueOnce([{ priority: null, _count: { id: 2 } }] as never);
  mockJournalGroupBy.mockResolvedValue([]);
  const res = await GET(new Request("http://localhost/api/reports"));
  const { aggregates, stats, trends } = await res.json();
  expect(aggregates.byPriority).toEqual([{ name: "Unset", count: 2 }]);
  expect(stats.overdueOpenIssues).toBe(1);
  expect(stats.overdueParents).toEqual([{ label: "#42", count: 1 }]);
  expect(trends.dueBuckets).toContainEqual({ name: "Overdue", count: 1 });
  expect(trends.progressBuckets).toContainEqual({ name: "Not recorded", count: 1 });
  expect(trends.progressBuckets).toContainEqual({ name: "0%", count: 1 });
});

it("checks interactive window and activity limits without returning partial totals", async () => {
  const { GET } = await import("@/app/api/reports/route");
  const request = (to: string) => GET(new Request("http://localhost/api/reports?detail=1&from=2026-01-01&to=" + to));
  const invalid = await request("2027-01-01");
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ error: "Choose an activity period of 365 days or fewer." });
  // Expected rejections stay logs and metrics; error level would also file a Sentry issue for every bad filter.
  expect(mockTrackFailure).toHaveBeenLastCalledWith(expect.objectContaining({ level: "warn", metricTags: { status_class: "4xx" } }));
  expect((await request("2026-12-31")).status).toBe(200);
  mockTimeEntryFindMany.mockResolvedValueOnce(Array(10001).fill({ spentOn: new Date() }));
  const response = await request("2026-01-01");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ activityError: expect.stringMatching(/shorter/i), entries: [], journals: [] });
  expect(mockTimeEntryFindMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 10001 }));
  const { prisma } = await import("@/src/lib/db");
  vi.mocked(prisma.issueJournal.findMany).mockResolvedValueOnce(Array(10001).fill({}));
  const tooManyJournals = await request("2026-01-01");
  expect(tooManyJournals.status).toBe(200);
  expect(await tooManyJournals.json()).toMatchObject({ activityError: expect.stringMatching(/shorter/i), entries: [], journals: [] });
  expect(prisma.issueJournal.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 10001 }));
});

it("aggregates local lifetime hours and preserves explicit time sources over remote IDs", async () => {
  const { prisma } = await import("@/src/lib/db");
  const { GET } = await import("@/app/api/reports/route");
  const issue = { id: "local", source: "local", redmineIssueId: null, statusName: "New",
    updatedOnRemote: new Date(), estimatedHours: 3, spentHours: 0 };
  const rows = [issue, { ...issue, id: "remote", source: "redmine", redmineIssueId: 5, spentHours: 10 }];
  vi.mocked(prisma.issue.findMany).mockResolvedValueOnce(rows as never).mockResolvedValueOnce(rows as never);
  const totals = [{ issueId: "local", _sum: { hours: 4 } }];
  mockTimeEntryGroupBy.mockResolvedValueOnce(totals);
  mockTimeEntryFindMany.mockResolvedValueOnce([null, "wakatime", "calendar"].map(source => ({
    source, spentOn: new Date(), redmineTimeEntryId: 12,
  })));
  const data = await (await GET(new Request("http://localhost/api/reports?detail=1"))).json();
  expect(data.issues.map((i: { spent: number }) => i.spent)).toEqual([4, 10]);
  expect(mockTimeEntryGroupBy).toHaveBeenLastCalledWith(expect.objectContaining({
    by: ["issueId"], where: { userId: "user-1", issue: { userId: "user-1", source: "local" } },
  }));
  expect(data.entries.map((t: { source: string }) => t.source)).toEqual(["Redmine", "WakaTime", "calendar"]);
  mockTimeEntryGroupBy.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce(totals);
  const summary = await (await GET(new Request("http://localhost/api/reports"))).json();
  expect(summary.stats.overspentOpenIssues).toBe(2);
});

it("preserves human notes with field changes and ordinary Updated or Merged prefixes", async () => {
  const { prisma } = await import("@/src/lib/db");
  const { GET } = await import("@/app/api/reports/route");
  const journal = { id: "j", issueId: "i", createdOnRemote: new Date(), notes: "Updated the schedule" };
  vi.mocked(prisma.issueJournal.findMany).mockResolvedValueOnce([
    journal, { ...journal, notes: "Merged the fix" }, { ...journal, detailsJson: [{ name: "status_id" }] },
    { ...journal, notes: "Merged into L-2" },
  ] as never);
  const data = await (await GET(new Request("http://localhost/api/reports?detail=1"))).json();
  expect(data.journals.map((j: { kind: string }) => j.kind)).toEqual(["Comment", "Comment", "Comment + Change", "Change"]);
  expect(data.journals[2]).toMatchObject({ hasComment: true, hasChange: true });
});

it("uses the same calendar dates for due and stale issues in both views across DST", async () => {
  vi.stubEnv("TZ", "America/New_York");
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-03-20T16:00:00Z"));
    const { prisma } = await import("@/src/lib/db");
    const { GET } = await import("@/app/api/reports/route");
    const rows = [{ statusName: "New", updatedOnRemote: new Date("2026-02-18T20:00:00Z"), dueDate: new Date("2026-03-20") }];
    vi.mocked(prisma.issue.findMany).mockResolvedValueOnce(rows as never).mockResolvedValueOnce(rows as never);
    const details = await (await GET(new Request("http://localhost/api/reports?detail=1"))).json();
    const summary = await (await GET(new Request("http://localhost/api/reports"))).json();
    expect(details.issues[0]).toMatchObject({ overdue: false, age: 30 });
    expect(summary.stats).toMatchObject({ overdueOpenIssues: 0, staleOpenIssues30d: 1 });
    expect(summary.trends.dueBuckets).toContainEqual({ name: "Due 0-3d", count: 1 });
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});

it("uses the browser day for legacy deadlines while preserving UTC date-only values", async () => {
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-16T22:00:00Z"));
    const { prisma } = await import("@/src/lib/db");
    const { GET } = await import("@/app/api/reports/route");
    const rows = ["2026-12-16T21:00:00Z", "2026-12-17T00:00:00Z"].map(due => ({
      statusName: "New", updatedOnRemote: new Date(), dueDate: new Date(due),
    }));
    vi.mocked(prisma.issue.findMany).mockResolvedValueOnce(rows as never).mockResolvedValueOnce(rows as never);
    const url = "http://localhost/api/reports?timeZone=Africa%2FNairobi";
    const details = await (await GET(new Request(url + "&detail=1"))).json();
    const summary = await (await GET(new Request(url))).json();
    expect(details.today).toBe("2026-12-17");
    for (const issue of details.issues) {
      expect(issue).toMatchObject({ due: "2026-12-17", overdue: false, age: 0 });
    }
    expect(summary.trends.dueBuckets).toContainEqual({ name: "Due 0-3d", count: 2 });
    expect((await GET(new Request("http://localhost/api/reports?timeZone=Invalid"))).status).toBe(400);
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});

it("distinguishes floating point noise from real overruns in the summary", async () => {
  const { prisma } = await import("@/src/lib/db");
  const { GET } = await import("@/app/api/reports/route");
  const rows = [0.1 + 0.2, 0.31].map(spentHours => ({
    statusName: "Open", updatedOnRemote: new Date(), estimatedHours: 0.3, spentHours,
  }));
  vi.mocked(prisma.issue.findMany).mockResolvedValueOnce(rows as never);
  const summary = await (await GET(new Request("http://localhost/api/reports"))).json();
  expect(summary.stats.overspentOpenIssues).toBe(1);
});

it("aligns daily keys, current and previous periods with the requested zone across midnight", async () => {
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers();
  try {
    const { prisma } = await import("@/src/lib/db");
    const { GET } = await import("@/app/api/reports/route");
    const at = new Date("2026-12-09T22:30:00Z");
    vi.setSystemTime(at);
    vi.mocked(prisma.issueJournal.findMany).mockResolvedValueOnce([{ createdOnRemote: at }] as never);
    mockTimeEntryFindMany.mockResolvedValueOnce([{ spentOn: at }]);
    const data = await (await GET(new Request("http://localhost/api/reports?detail=1&days=1&timeZone=Africa%2FNairobi"))).json();
    expect(data.period).toMatchObject({ start: "2026-12-10", end: "2026-12-10", previousStart: "2026-12-09", previousEnd: "2026-12-09" });
    expect(data.journals[0].date).toBe("2026-12-10");
    expect(data.entries[0].date).toBe("2026-12-10");
    const gte = new Date("2026-12-09T21:00:00Z");
    const lt = new Date("2026-12-10T21:00:00Z");
    expect(mockTimeEntryFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ spentOn: { gte, lt } }),
    }));
    expect(prisma.issueJournal.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ createdOnRemote: { gte, lte: new Date(lt.getTime() - 1) } }),
    }));
    expect(prisma.issueJournal.count).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ createdOnRemote: { gte: new Date("2026-12-08T21:00:00Z"), lt: gte } }),
    }));
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});

it("ranks nullable breakdowns by row count before truncation", async () => {
  const { prisma } = await import("@/src/lib/db");
  const { GET } = await import("@/app/api/reports/route");
  await GET(new Request("http://localhost/api/reports"));
  for (const field of ["priority", "tracker", "categoryName", "projectName", "assignedToName"]) {
    expect(prisma.issue.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: [field], _count: { id: true }, orderBy: { _count: { id: "desc" } },
    }));
  }
});

it("bounds issue retrieval and asks for narrower filters instead of partial backlog totals", async () => {
  const { prisma } = await import("@/src/lib/db");
  const { GET } = await import("@/app/api/reports/route");
  vi.mocked(prisma.issue.findMany).mockResolvedValueOnce(Array(10001).fill({}));
  const response = await GET(new Request("http://localhost/api/reports?detail=1"));
  expect(response.status).toBe(400);
  expect((await response.json()).error).toMatch(/10,000 issues/);
  expect(prisma.issue.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 10001 }));
});

it("labels journal details using cached custom field names and property-specific descriptions", async () => {
  const { prisma } = await import("@/src/lib/db");
  const { GET } = await import("@/app/api/reports/route");
  vi.mocked(prisma.issue.findMany).mockResolvedValueOnce([{ id: "i", statusName: "New", updatedOnRemote: new Date(),
    customFieldsJson: [{ id: 12, name: "Customer", value: "private" }] }] as never);
  vi.mocked(prisma.issueJournal.findMany).mockResolvedValueOnce([{ issueId: "i", createdOnRemote: new Date(), detailsJson: [
    { property: "cf", name: "12" }, { property: "cf", name: "13" }, { property: "attachment", name: "345" },
    { property: "relation", name: "relates" }, { property: "attr", name: "assigned_to_id" },
  ] }] as never);
  const data = await (await GET(new Request("http://localhost/api/reports?detail=1"))).json();
  expect(data.journals[0].notes).toBe("Changed Customer, custom field #13, attachment, relation (relates), assigned to");
  expect(JSON.stringify(data)).not.toContain("private");
});

it("distinguishes timestamped meetings from date-only imports at UTC midnight on a DST day", async () => {
  const { GET } = await import("@/app/api/reports/route");
  const first = new Date("2026-03-08");
  const next = new Date("2026-03-09");
  mockTimeEntryFindMany.mockResolvedValueOnce([
    { source: "wakatime", spentOn: first }, { source: "calendar", spentOn: next },
  ]);
  const url = "http://localhost/api/reports?timeZone=America%2FNew_York&detail=1&from=2026-03-08&to=2026-03-08";
  const data = await (await GET(new Request(url))).json();
  expect(data.entries.map((entry: { date: string }) => entry.date)).toEqual(["2026-03-08", "2026-03-08"]);
  expect(mockTimeEntryFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
    where: expect.objectContaining({ OR: [
      { spentOn: { gte: new Date("2026-03-08T05:00Z"), lt: new Date("2026-03-09T04:00Z"), not: next } },
      { spentOn: first, OR: [{ source: null }, { source: { not: "calendar" } }] },
      { spentOn: next, source: "calendar" },
    ] }),
  }));
});

it("rounds daily hours after combining source groups on the same report date", async () => {
  const { GET } = await import("@/app/api/reports/route");
  mockTimeEntryGroupBy.mockResolvedValueOnce(["wakatime", null].map(source => ({
    spentOn: new Date("2026-03-08"), source, _sum: { hours: 0.04 },
  })));
  const res = await GET(new Request("http://localhost/api/reports?from=2026-03-08&to=2026-03-08"));
  expect((await res.json()).trends.timeDaySeries).toEqual([{ key: "2026-03-08", value: 0.1 }]);
});

it.each([
  ["Invalid prisma.issue.findMany invocation: missing column", 500, "Unable to fetch report data"],
  ["statement timeout on private query", 503, "Report request timed out. Please try again."],
  ['Database error code: "57014"', 503, "Report request timed out. Please try again."],
  ["P2024 connection pool details", 503, "Report request timed out. Please try again."],
  ["Unauthorized", 401, "Unauthorized"],
] as const)("handles %s and records the original failure", async (message, status, expected) => {
  const { requireRedmineClient } = await import("@/src/lib/auth");
  const { prisma } = await import("@/src/lib/db");
  const { GET } = await import("@/app/api/reports/route");
  const error = new Error(message);
  if (status === 401) vi.mocked(requireRedmineClient).mockRejectedValueOnce(error);
  else vi.mocked(prisma.issue.findMany).mockRejectedValueOnce(error);

  const response = await GET(new Request("http://localhost/api/reports?detail=1"));

  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: expected });
  expect(mockTrackFailure).toHaveBeenLastCalledWith({
    event: "reports.fetch.failed",
    error,
    metricName: "reports_fetch_failed",
    metricTags: { status_class: status === 401 ? "4xx" : "5xx" },
    level: status === 401 ? "warn" : "error",
  });
});
