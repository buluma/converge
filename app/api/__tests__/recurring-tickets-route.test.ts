import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { boundUser, externalClientsEnv, testApiKey, TEST_REDMINE_SERVER } from "@/src/lib/__tests__/external-api-clients";

const mockUserFindUnique = vi.fn();
const mockGetDueSeriesForCreate = vi.fn();
const mockGetInstancesDueForClose = vi.fn();
const mockRunRecurringTicketsTick = vi.fn();
const mockAcquireLeaderLock = vi.fn();
const mockRequireRedmineClientForUser = vi.fn();

vi.mock("@/src/lib/db", () => ({
  prisma: { user: { findUnique: mockUserFindUnique } },
}));

vi.mock("@/src/lib/recurring-tickets", () => ({
  computePeriodKey: vi.fn(() => "2026-W29"),
  computeScheduledWindow: vi.fn(() => ({
    createDate: new Date("2026-07-13T00:00:00Z"),
    closeDate: new Date("2026-07-19T00:00:00Z"),
  })),
  getDueSeriesForCreate: mockGetDueSeriesForCreate,
  getInstancesDueForClose: mockGetInstancesDueForClose,
  runRecurringTicketsTick: mockRunRecurringTicketsTick,
}));

vi.mock("@/src/lib/leader-lock", () => ({
  acquireLeaderLock: mockAcquireLeaderLock,
}));

vi.mock("@/src/lib/auth", () => ({
  requireRedmineClientForUser: mockRequireRedmineClientForUser,
}));

vi.mock("@/src/lib/telemetry", () => ({
  trackFailure: vi.fn(),
}));

const CLIENTS = externalClientsEnv([
  { name: "cron", scopes: ["recurring-tickets:read", "recurring-tickets:run"] },
  { name: "reader", scopes: ["tickets:read"] },
]);

function withKey(method: string, key = testApiKey("cron")) {
  return new NextRequest("http://localhost/api/external/recurring-tickets", {
    method,
    headers: { "x-api-key": key },
  });
}

function withoutKey(method: string) {
  return new NextRequest("http://localhost/api/external/recurring-tickets", { method });
}

describe("GET /api/external/recurring-tickets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("EXTERNAL_API_CLIENTS", CLIENTS);
    mockUserFindUnique.mockResolvedValue(boundUser({ id: "user-1" }));
  });

  it("requires a valid API key", async () => {
    const { GET } = await import("@/app/api/external/recurring-tickets/route");
    const res = await GET(withoutKey("GET"));
    expect(res.status).toBe(401);
    expect(mockGetDueSeriesForCreate).not.toHaveBeenCalled();
  });

  it("returns a dry preview of what would be created and closed", async () => {
    mockGetDueSeriesForCreate.mockResolvedValue([
      { key: "team-support", name: "Team Support", cadence: "weekly" },
    ]);
    mockGetInstancesDueForClose.mockResolvedValue([
      {
        id: "instance-1",
        seriesId: "series-1",
        periodKey: "2026-W28",
        subject: "Week 28 Team Support",
        scheduledCloseDate: new Date("2026-07-12T00:00:00Z"),
        status: "open",
        closeAttempts: 0,
      },
    ]);

    const { GET } = await import("@/app/api/external/recurring-tickets/route");
    const res = await GET(withKey("GET"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.dueToCreate).toEqual([
      expect.objectContaining({ seriesKey: "team-support", periodKey: "2026-W29" }),
    ]);
    expect(body.dueToClose).toEqual([
      expect.objectContaining({ instanceId: "instance-1", status: "open" }),
    ]);
  });

  it("returns 503 when the key's target user is not bound", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const { GET } = await import("@/app/api/external/recurring-tickets/route");
    const res = await GET(withKey("GET"));
    expect(res.status).toBe(503);
    expect(mockGetDueSeriesForCreate).not.toHaveBeenCalled();
  });

  it("returns 403 for a key without recurring-tickets:read", async () => {
    const { GET } = await import("@/app/api/external/recurring-tickets/route");
    const res = await GET(withKey("GET", testApiKey("reader")));
    expect(res.status).toBe(403);
    expect(mockGetDueSeriesForCreate).not.toHaveBeenCalled();
  });
});

describe("POST /api/external/recurring-tickets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("EXTERNAL_API_CLIENTS", CLIENTS);
    mockUserFindUnique.mockResolvedValue(boundUser({ id: "user-1" }));
    mockAcquireLeaderLock.mockResolvedValue(true);
    mockRequireRedmineClientForUser.mockResolvedValue({ cred: { baseUrl: TEST_REDMINE_SERVER }, client: {} });
    mockRunRecurringTicketsTick.mockResolvedValue({
      created: [],
      createFailures: [],
      closed: [],
      closeFailures: [],
    });
  });

  it("requires a valid API key", async () => {
    const { POST } = await import("@/app/api/external/recurring-tickets/route");
    const res = await POST(withoutKey("POST"));
    expect(res.status).toBe(401);
    expect(mockAcquireLeaderLock).not.toHaveBeenCalled();
  });

  it("returns locked:true and skips the tick when another run holds the lock", async () => {
    mockAcquireLeaderLock.mockResolvedValue(false);

    const { POST } = await import("@/app/api/external/recurring-tickets/route");
    const res = await POST(withKey("POST"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.locked).toBe(true);
    // CON-68: the credential's server is checked before the lock is taken, so a refused key never holds it.
    expect(mockRequireRedmineClientForUser.mock.invocationCallOrder[0]).toBeLessThan(mockAcquireLeaderLock.mock.invocationCallOrder[0]);
    expect(mockRunRecurringTicketsTick).not.toHaveBeenCalled();
  });

  it("runs the tick and returns its result when it acquires the lock", async () => {
    mockRunRecurringTicketsTick.mockResolvedValue({
      created: [{ seriesKey: "team-support", periodKey: "2026-W29", issueId: "issue-1", redmineIssueId: 9001 }],
      createFailures: [],
      closed: [],
      closeFailures: [],
    });

    const { POST } = await import("@/app/api/external/recurring-tickets/route");
    const res = await POST(withKey("POST"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.locked).toBe(false);
    expect(body.created).toHaveLength(1);
    expect(mockRunRecurringTicketsTick).toHaveBeenCalledWith("user-1", {});
  });

  it("returns 503 when the key's target user is not bound", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const { POST } = await import("@/app/api/external/recurring-tickets/route");
    const res = await POST(withKey("POST"));
    expect(res.status).toBe(503);
    expect(mockAcquireLeaderLock).not.toHaveBeenCalled();
  });

  it("returns 503 without taking the lock when the Redmine credential is missing", async () => {
    mockRequireRedmineClientForUser.mockRejectedValue(new Error("Redmine account not connected"));

    const { POST } = await import("@/app/api/external/recurring-tickets/route");
    const res = await POST(withKey("POST"));
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.error).toMatch(/no active Redmine connection/);
    expect(mockAcquireLeaderLock).not.toHaveBeenCalled();
    expect(mockRunRecurringTicketsTick).not.toHaveBeenCalled();
  });

  it("returns 403 for a key without recurring-tickets:run", async () => {
    const { POST } = await import("@/app/api/external/recurring-tickets/route");
    const res = await POST(withKey("POST", testApiKey("reader")));
    expect(res.status).toBe(403);
    expect(mockAcquireLeaderLock).not.toHaveBeenCalled();
    expect(mockRunRecurringTicketsTick).not.toHaveBeenCalled();
  });

  it("returns 403 when the user's Redmine credential is on another server", async () => {
    mockRequireRedmineClientForUser.mockResolvedValue({ cred: { baseUrl: "https://other-redmine.example.com" }, client: {} });

    const { POST } = await import("@/app/api/external/recurring-tickets/route");
    const res = await POST(withKey("POST"));
    expect(res.status).toBe(403);
    expect(mockRunRecurringTicketsTick).not.toHaveBeenCalled();
  });
});
