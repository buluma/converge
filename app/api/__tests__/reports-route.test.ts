import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockJournalGroupBy = vi.fn();
const mockTimeEntryFindMany = vi.fn().mockResolvedValue([]);
const mockTimeEntryGroupBy = vi.fn().mockResolvedValue([]);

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
      by: ["spentOn"],
      where: expect.objectContaining({
        spentOn: { gte: spentOn, lte: spentOn },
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
  const res = await GET(new Request("http://localhost/api/reports?detail=1&from=2026-12-01&to=2026-12-02"));
  const data = await res.json();
  expect(data.journals.map((item: { kind: string }) => item.kind)).toEqual(["Comment", "Change", "Change"]);
  expect(data.journals[2].notes).toContain("status");
  expect(data.entries).toHaveLength(24);
  expect(data.entries[0]).toMatchObject({ source: "WakaTime", author: null, hours: 0.25 });
  expect(mockTimeEntryFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
    where: { userId: "user-1", issue: { userId: "user-1" }, spentOn: { gte: new Date("2026-12-01"), lte: new Date("2026-12-02") } },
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
