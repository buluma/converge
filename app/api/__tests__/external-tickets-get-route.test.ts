import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { boundUser, externalClientsEnv, testApiKey } from "@/src/lib/__tests__/external-api-clients";

const mockIssueFindMany = vi.fn();
const mockIssueFindFirst = vi.fn();
const mockIssueCount = vi.fn();
const mockGetSessionUserId = vi.fn();
const mockUserFindUnique = vi.fn();

vi.mock("@/src/lib/db", () => ({
  prisma: {
    issue: {
      findMany: mockIssueFindMany,
      findFirst: mockIssueFindFirst,
      count: mockIssueCount,
    },
    user: { findUnique: mockUserFindUnique },
  },
}));

vi.mock("@/src/lib/telemetry", () => ({
  trackFailure: vi.fn(),
}));

vi.mock("@/src/lib/session", () => ({
  getSessionUserId: mockGetSessionUserId,
}));

function getRequest(query: string, apiKey?: string) {
  const url = new URL(`http://localhost/api/external/tickets${query}`);
  return new NextRequest(url, {
    headers: apiKey ? { "x-api-key": apiKey } : undefined,
  });
}

describe("GET /api/external/tickets authentication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv(
      "EXTERNAL_API_CLIENTS",
      externalClientsEnv([
        { name: "reader", scopes: ["tickets:read"] },
        { name: "creator", scopes: ["tickets:create"] },
      ]),
    );
    mockUserFindUnique.mockResolvedValue(boundUser());
    vi.stubEnv("AI_SUMMARY_API_KEY", "");
    mockIssueFindMany.mockResolvedValue([]);
    mockIssueFindFirst.mockResolvedValue(null);
    mockIssueCount.mockResolvedValue(0);
    mockGetSessionUserId.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects anonymous search when the AI key is unset", async () => {
    const { GET } = await import("@/app/api/external/tickets/route");
    const response = await GET(getRequest("?search=login"));

    expect(response.status).toBe(401);
    expect(mockIssueFindMany).not.toHaveBeenCalled();
  });

  it("rejects an invalid supplied key when the AI key is unset", async () => {
    const { GET } = await import("@/app/api/external/tickets/route");
    const response = await GET(getRequest("?search=login", "invalid-key"));

    expect(response.status).toBe(401);
    expect(mockIssueFindMany).not.toHaveBeenCalled();
  });

  it("rejects an invalid key when the AI key is still the placeholder", async () => {
    vi.stubEnv("AI_SUMMARY_API_KEY", "your-ai-summary-api-key");
    const { GET } = await import("@/app/api/external/tickets/route");
    const response = await GET(getRequest("?search=login", "invalid-key"));

    expect(response.status).toBe(401);
    expect(mockIssueFindMany).not.toHaveBeenCalled();
  });

  it("accepts a configured external API key for search, scoped to the user the key acts for", async () => {
    const { GET } = await import("@/app/api/external/tickets/route");
    const response = await GET(getRequest("?search=login", testApiKey("reader")));

    expect(response.status).toBe(200);
    expect(mockIssueFindMany).toHaveBeenCalledOnce();
    expect(mockIssueFindMany.mock.calls[0][0].where).toMatchObject({ userId: "u1" });
    expect(mockIssueCount.mock.calls[0][0].where).toMatchObject({ userId: "u1" });
    expect(mockGetSessionUserId).not.toHaveBeenCalled();
  });

  it("scopes API-key lists and Redmine-ID lookups to the key's user", async () => {
    const { GET } = await import("@/app/api/external/tickets/route");
    const list = await GET(getRequest("?status=New", testApiKey("reader")));
    expect(list.status).toBe(200);
    expect(mockIssueFindMany.mock.calls[0][0].where).toMatchObject({ userId: "u1", statusName: { equals: "New" } });

    const byId = await GET(getRequest("?redmineId=42", testApiKey("reader")));
    expect(byId.status).toBe(404);
    expect(mockIssueFindFirst).toHaveBeenCalledWith({ where: { redmineIssueId: 42, userId: "u1" } });
  });

  it("returns 403 for a key without tickets:read", async () => {
    const { GET } = await import("@/app/api/external/tickets/route");
    const response = await GET(getRequest("?status=New", testApiKey("creator")));

    expect(response.status).toBe(403);
    expect(mockIssueFindMany).not.toHaveBeenCalled();
  });

  it("returns 503 when the key's target user is not bound", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const { GET } = await import("@/app/api/external/tickets/route");
    const response = await GET(getRequest("?status=New", testApiKey("reader")));

    expect(response.status).toBe(503);
    expect(mockIssueFindMany).not.toHaveBeenCalled();
  });

  it("accepts the configured AI summary key for search", async () => {
    vi.stubEnv("AI_SUMMARY_API_KEY", "ai-search-key");
    const { GET } = await import("@/app/api/external/tickets/route");
    const response = await GET(getRequest("?search=login", "ai-search-key"));

    expect(response.status).toBe(200);
    expect(mockIssueFindMany).toHaveBeenCalledOnce();
    expect(mockIssueFindMany.mock.calls[0][0].where).not.toHaveProperty("userId");
  });

  it("accepts an authenticated session when no API key is supplied", async () => {
    vi.stubEnv("AI_SUMMARY_API_KEY", "ai-search-key");
    mockGetSessionUserId.mockResolvedValue("user-1");
    const { GET } = await import("@/app/api/external/tickets/route");
    const response = await GET(getRequest("?search=login"));

    expect(response.status).toBe(200);
    expect(mockIssueFindMany).toHaveBeenCalledOnce();
    expect(mockIssueFindMany.mock.calls[0][0].where).toMatchObject({ userId: "user-1" });
    expect(mockIssueCount.mock.calls[0][0].where).toMatchObject({ userId: "user-1" });
  });

  it("scopes Redmine-ID lookups to the authenticated session", async () => {
    mockGetSessionUserId.mockResolvedValue("user-1");
    const { GET } = await import("@/app/api/external/tickets/route");
    const response = await GET(getRequest("?redmineId=42"));

    expect(response.status).toBe(404);
    expect(mockIssueFindFirst).toHaveBeenCalledWith({
      where: { redmineIssueId: 42, userId: "user-1" },
    });
  });

  it("scopes filtered lists and counts to the authenticated session", async () => {
    mockGetSessionUserId.mockResolvedValue("user-1");
    const { GET } = await import("@/app/api/external/tickets/route");
    const response = await GET(getRequest("?status=New"));

    expect(response.status).toBe(200);
    expect(mockIssueFindMany.mock.calls[0][0].where).toMatchObject({
      userId: "user-1",
      statusName: { equals: "New" },
    });
    expect(mockIssueCount.mock.calls[0][0].where).toMatchObject({
      userId: "user-1",
      statusName: { equals: "New" },
    });
  });
});
