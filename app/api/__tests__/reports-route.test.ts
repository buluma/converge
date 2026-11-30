import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockJournalGroupBy = vi.fn();
const mockTimeEntryGroupBy = vi.fn().mockResolvedValue([]);

vi.mock("@/src/lib/auth", () => ({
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
      findMany: vi.fn().mockResolvedValue([]),
    },
    timeEntry: {
      groupBy: mockTimeEntryGroupBy,
      aggregate: vi.fn().mockResolvedValue({ _sum: { hours: null }, _count: { id: 0 } }),
      findMany: vi.fn().mockResolvedValue([]),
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
