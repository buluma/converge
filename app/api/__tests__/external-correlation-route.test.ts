import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { boundUser, externalClientsEnv, testApiKey, TEST_REDMINE_SERVER } from "@/src/lib/__tests__/external-api-clients";

const mockUserFindUnique = vi.fn();
const mockCorrelateWakaTime = vi.fn();
const mockApplyTimeEntries = vi.fn();
const mockRequireRedmineClientForUser = vi.fn();
const mockTrackFailure = vi.fn();

vi.mock("@/src/lib/db", () => ({ prisma: { user: { findUnique: mockUserFindUnique } } }));
vi.mock("@/src/lib/correlation", () => ({
  correlateWakaTime: mockCorrelateWakaTime,
  applyTimeEntries: mockApplyTimeEntries,
  getAutoCreateOptionsFromEnv: vi.fn(() => undefined),
}));
vi.mock("@/src/lib/auth", () => ({ requireRedmineClientForUser: mockRequireRedmineClientForUser }));
vi.mock("@/src/lib/telemetry", () => ({ trackFailure: mockTrackFailure }));
vi.mock("@/src/lib/log", () => ({ logEvent: vi.fn() }));

const CLIENTS = externalClientsEnv([
  { name: "timelogs", scopes: ["correlation:read", "correlation:run"] },
  { name: "reader", scopes: ["tickets:read"] },
]);

function getRequest(key = testApiKey("timelogs")) {
  return new NextRequest("http://localhost/api/external/correlation?start=2026-12-01&end=2026-12-05", {
    headers: { "x-api-key": key },
  });
}

function postRequest(key = testApiKey("timelogs")) {
  return new NextRequest("http://localhost/api/external/correlation", {
    method: "POST",
    headers: { "x-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({ start: "2026-12-01", end: "2026-12-05" }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EXTERNAL_API_CLIENTS", CLIENTS);
  mockUserFindUnique.mockResolvedValue(boundUser());
  mockCorrelateWakaTime.mockResolvedValue({ entries: [] });
  mockApplyTimeEntries.mockResolvedValue({ created: 0, updated: 0, skipped: 0, totalHours: 0, entries: [] });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/external/correlation (CON-68)", () => {
  it("correlates for the user the key acts for", async () => {
    const { GET } = await import("@/app/api/external/correlation/route");
    const res = await GET(getRequest());

    expect(res.status).toBe(200);
    expect(mockCorrelateWakaTime).toHaveBeenCalledWith("u1", expect.objectContaining({ start: "2026-12-01", end: "2026-12-05" }));
  });

  it("returns 403 for a key without correlation:read", async () => {
    const { GET } = await import("@/app/api/external/correlation/route");
    const res = await GET(getRequest(testApiKey("reader")));

    expect(res.status).toBe(403);
    expect(mockCorrelateWakaTime).not.toHaveBeenCalled();
  });
});

describe("POST /api/external/correlation (CON-68)", () => {
  it("applies entries with the user's Redmine client when its credential is on the key's server", async () => {
    const client = { name: "redmine" };
    mockRequireRedmineClientForUser.mockResolvedValue({ cred: { baseUrl: `${TEST_REDMINE_SERVER}/` }, client });

    const { POST } = await import("@/app/api/external/correlation/route");
    const res = await POST(postRequest());

    expect(res.status).toBe(200);
    expect(mockApplyTimeEntries).toHaveBeenCalledWith("u1", expect.objectContaining({ client }));
  });

  it("returns 403 and applies nothing when the user's credential is on another server", async () => {
    mockRequireRedmineClientForUser.mockResolvedValue({ cred: { baseUrl: "https://other-redmine.example.com" }, client: {} });

    const { POST } = await import("@/app/api/external/correlation/route");
    const res = await POST(postRequest());

    expect(res.status).toBe(403);
    expect(mockApplyTimeEntries).not.toHaveBeenCalled();
  });

  it("still applies local-only entries for a user without a Redmine connection", async () => {
    mockRequireRedmineClientForUser.mockRejectedValue(new Error("Redmine account not connected"));

    const { POST } = await import("@/app/api/external/correlation/route");
    const res = await POST(postRequest());

    expect(res.status).toBe(200);
    expect(mockApplyTimeEntries).toHaveBeenCalledWith("u1", expect.objectContaining({ client: undefined }));
    expect(mockTrackFailure).not.toHaveBeenCalled();
  });

  it("returns 403 for a key without correlation:run", async () => {
    const { POST } = await import("@/app/api/external/correlation/route");
    const res = await POST(postRequest(testApiKey("reader")));

    expect(res.status).toBe(403);
    expect(mockApplyTimeEntries).not.toHaveBeenCalled();
  });

  it("returns 503 when the key's target user is not bound", async () => {
    mockUserFindUnique.mockResolvedValue(null);

    const { POST } = await import("@/app/api/external/correlation/route");
    const res = await POST(postRequest());

    expect(res.status).toBe(503);
    expect(mockApplyTimeEntries).not.toHaveBeenCalled();
  });
});
