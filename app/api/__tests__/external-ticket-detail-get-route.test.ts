import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { boundUser, externalClientsEnv, testApiKey, TEST_REDMINE_SERVER } from "@/src/lib/__tests__/external-api-clients";

const mockIssueFindFirst = vi.fn();
const mockUserFindUnique = vi.fn();
const mockGetSessionUserId = vi.fn();
const mockRequireRedmineClientForUser = vi.fn();
const mockSyncSingleIssue = vi.fn();

vi.mock("@/src/lib/db", () => ({
  prisma: { issue: { findFirst: mockIssueFindFirst }, user: { findUnique: mockUserFindUnique } },
}));

vi.mock("@/src/lib/session", () => ({
  getSessionUserId: mockGetSessionUserId,
}));

vi.mock("@/src/lib/auth", () => ({
  requireRedmineClientForUser: mockRequireRedmineClientForUser,
}));

vi.mock("@/src/lib/sync", () => ({
  syncSingleIssue: mockSyncSingleIssue,
}));

vi.mock("@/src/lib/telemetry", () => ({
  trackFailure: vi.fn(),
  trackInfo: vi.fn(),
}));

const CLIENTS = externalClientsEnv([
  { name: "reader", scopes: ["tickets:read"] },
  { name: "editor", scopes: ["tickets:read", "tickets:update"] },
]);

function getRequest(apiKey?: string) {
  return new NextRequest("http://localhost/api/external/tickets/unused", {
    headers: apiKey ? { "x-api-key": apiKey } : undefined,
  });
}

function patchRequest(body: Record<string, unknown>, apiKey = testApiKey("editor")) {
  return new NextRequest("http://localhost/api/external/tickets/unused", {
    method: "PATCH",
    headers: { "x-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function redmineIssue(overrides: Record<string, unknown> = {}) {
  return {
    id: "issue-1",
    userId: "u1",
    source: "redmine",
    redmineIssueId: 4242,
    redmineBaseUrl: TEST_REDMINE_SERVER,
    statusName: "New",
    priority: null,
    assignedToName: null,
    doneRatio: 0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EXTERNAL_API_CLIENTS", CLIENTS);
  mockIssueFindFirst.mockResolvedValue(null);
  mockUserFindUnique.mockResolvedValue(boundUser());
  mockGetSessionUserId.mockResolvedValue("user-1");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/external/tickets/[id] ownership", () => {
  it.each([
    ["cuid-foreign", [{ id: "cuid-foreign" }]],
    ["42", [{ id: "42" }, { redmineIssueId: 42 }]],
    ["L-7", [{ id: "L-7" }, { source: "local", localIssueNumber: 7 }]],
  ])("scopes session lookup for %s to its owner", async (id, alternatives) => {
    const { GET } = await import("@/app/api/external/tickets/[id]/route");
    const response = await GET(getRequest(), { params: Promise.resolve({ id }) });

    expect(response.status).toBe(404);
    expect(mockIssueFindFirst).toHaveBeenCalledWith({
      where: { userId: "user-1", OR: alternatives },
    });
  });

  it("scopes API-key reads to the user the key acts for", async () => {
    const { GET } = await import("@/app/api/external/tickets/[id]/route");
    const response = await GET(getRequest(testApiKey("reader")), {
      params: Promise.resolve({ id: "cuid-foreign" }),
    });

    expect(response.status).toBe(404);
    expect(mockIssueFindFirst).toHaveBeenCalledWith({ where: { userId: "u1", OR: [{ id: "cuid-foreign" }] } });
    expect(mockGetSessionUserId).not.toHaveBeenCalled();
  });

  it("rejects an unknown API key without falling back to the session", async () => {
    const { GET } = await import("@/app/api/external/tickets/[id]/route");
    const response = await GET(getRequest(testApiKey("intruder")), { params: Promise.resolve({ id: "cuid-foreign" }) });

    expect(response.status).toBe(401);
    expect(mockIssueFindFirst).not.toHaveBeenCalled();
    expect(mockGetSessionUserId).not.toHaveBeenCalled();
  });

  it("returns 503 when the key's target user is not bound", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const { GET } = await import("@/app/api/external/tickets/[id]/route");
    const response = await GET(getRequest(testApiKey("reader")), { params: Promise.resolve({ id: "cuid-foreign" }) });

    expect(response.status).toBe(503);
    expect(mockIssueFindFirst).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/external/tickets/[id] (CON-68)", () => {
  it("returns 403 for a key without tickets:update", async () => {
    const { PATCH } = await import("@/app/api/external/tickets/[id]/route");
    const response = await PATCH(patchRequest({ doneRatio: 50 }, testApiKey("reader")), { params: Promise.resolve({ id: "4242" }) });

    expect(response.status).toBe(403);
    expect(mockIssueFindFirst).not.toHaveBeenCalled();
  });

  it("only looks up tickets of the key's user, so another user's ticket is not found", async () => {
    const { PATCH } = await import("@/app/api/external/tickets/[id]/route");
    const response = await PATCH(patchRequest({ doneRatio: 50 }), { params: Promise.resolve({ id: "4242" }) });

    expect(response.status).toBe(404);
    expect(mockIssueFindFirst).toHaveBeenCalledWith({
      where: { userId: "u1", OR: [{ id: "4242" }, { redmineIssueId: 4242 }] },
    });
    expect(mockRequireRedmineClientForUser).not.toHaveBeenCalled();
  });

  it("refuses when the ticket is on another Redmine server than the key", async () => {
    const updateIssue = vi.fn();
    mockIssueFindFirst.mockResolvedValue(redmineIssue({ redmineBaseUrl: "https://other-redmine.example.com" }));
    mockRequireRedmineClientForUser.mockResolvedValue({ cred: { baseUrl: TEST_REDMINE_SERVER }, client: { updateIssue } });

    const { PATCH } = await import("@/app/api/external/tickets/[id]/route");
    const response = await PATCH(patchRequest({ doneRatio: 50 }), { params: Promise.resolve({ id: "4242" }) });

    expect(response.status).toBe(403);
    expect(updateIssue).not.toHaveBeenCalled();
  });

  it("refuses when the user's credential is on another Redmine server than the key", async () => {
    const updateIssue = vi.fn();
    mockIssueFindFirst.mockResolvedValue(redmineIssue({ redmineBaseUrl: "https://other-redmine.example.com" }));
    mockRequireRedmineClientForUser.mockResolvedValue({
      cred: { baseUrl: "https://other-redmine.example.com" },
      client: { updateIssue },
    });

    const { PATCH } = await import("@/app/api/external/tickets/[id]/route");
    const response = await PATCH(patchRequest({ doneRatio: 50 }), { params: Promise.resolve({ id: "4242" }) });

    expect(response.status).toBe(403);
    expect(updateIssue).not.toHaveBeenCalled();
  });

  it("updates the ticket in Redmine when the ticket, credential and key name one server", async () => {
    const updateIssue = vi.fn().mockResolvedValue(undefined);
    const client = { updateIssue };
    mockIssueFindFirst.mockResolvedValue(redmineIssue());
    mockRequireRedmineClientForUser.mockResolvedValue({ cred: { baseUrl: `${TEST_REDMINE_SERVER}/` }, client });
    mockSyncSingleIssue.mockResolvedValue({ statusName: "In Progress" });

    const { PATCH } = await import("@/app/api/external/tickets/[id]/route");
    const response = await PATCH(patchRequest({ doneRatio: 50 }), { params: Promise.resolve({ id: "4242" }) });

    expect(response.status).toBe(200);
    expect(mockRequireRedmineClientForUser).toHaveBeenCalledWith("u1");
    expect(updateIssue).toHaveBeenCalledWith(4242, { doneRatio: 50 });
    expect(mockSyncSingleIssue).toHaveBeenCalledWith("u1", client, 4242, expect.anything());
  });
});
