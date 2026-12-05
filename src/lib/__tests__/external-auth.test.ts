import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { NextResponse, type NextRequest } from "next/server";
import { boundUser, externalClientsEnv, testApiKey, TEST_REDMINE_SERVER, TEST_REDMINE_USER_ID } from "./external-api-clients";

const { mockUserFindUnique, mockRequireRedmineClientForUser, mockLogEvent } = vi.hoisted(() => ({
  mockUserFindUnique: vi.fn(),
  mockRequireRedmineClientForUser: vi.fn(),
  mockLogEvent: vi.fn(),
}));

vi.mock("@/src/lib/db", () => ({ prisma: { user: { findUnique: mockUserFindUnique } } }));
vi.mock("@/src/lib/auth", () => ({ requireRedmineClientForUser: mockRequireRedmineClientForUser }));
vi.mock("@/src/lib/log", () => ({ logEvent: mockLogEvent }));

import {
  ExternalApiConfigError,
  findExternalApiClient,
  getExternalApiKey,
  parseExternalApiClients,
  requireExternalRedmine,
  requireExternalScope,
  requireExternalUser,
  sameRedmineServer,
} from "@/src/lib/external-auth";

function makeRequest(url: string, headers?: Record<string, string>): NextRequest {
  const req = new Request(url, { headers }) as unknown as NextRequest;
  (req as unknown as { nextUrl: URL }).nextUrl = new URL(url);
  return req;
}

const KEY_A = testApiKey("reader");
const KEY_B = testApiKey("runner");

function client(overrides: Record<string, unknown> = {}) {
  return {
    name: "reader",
    keys: [KEY_A],
    scopes: ["tickets:read"],
    redmineBaseUrl: TEST_REDMINE_SERVER,
    redmineUserId: TEST_REDMINE_USER_ID,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EXTERNAL_API_KEYS", "");
  vi.stubEnv(
    "EXTERNAL_API_CLIENTS",
    externalClientsEnv([
      { name: "reader", scopes: ["tickets:read"] },
      { name: "runner", scopes: ["recurring-tickets:run", "sync:run"] },
    ]),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getExternalApiKey", () => {
  it("reads the x-api-key header", () => {
    const req = makeRequest("http://localhost/api/external/sync", { "x-api-key": "abc" });
    expect(getExternalApiKey(req)).toBe("abc");
  });

  it("does not accept a key in the api_key query param", () => {
    const req = makeRequest(`http://localhost/api/external/sync?api_key=${KEY_A}`);
    expect(getExternalApiKey(req)).toBeNull();
  });

  it("returns null when no key is supplied", () => {
    const req = makeRequest("http://localhost/api/external/sync");
    expect(getExternalApiKey(req)).toBeNull();
  });
});

describe("parseExternalApiClients", () => {
  it("returns no clients when unset or blank", () => {
    expect(parseExternalApiClients(undefined)).toEqual([]);
    expect(parseExternalApiClients("  ")).toEqual([]);
  });

  it("parses a valid client and canonicalises its server", () => {
    const [parsed] = parseExternalApiClients(JSON.stringify([client({ redmineBaseUrl: "https://Redmine.Example.com/" })]));
    expect(parsed).toEqual({
      name: "reader",
      keys: [KEY_A],
      scopes: ["tickets:read"],
      redmineBaseUrl: TEST_REDMINE_SERVER,
      redmineUserId: TEST_REDMINE_USER_ID,
    });
  });

  it("rejects JSON that does not parse", () => {
    expect(() => parseExternalApiClients("{not json")).toThrow(/not valid JSON/);
  });

  it("rejects a value that is not an array", () => {
    expect(() => parseExternalApiClients(JSON.stringify(client()))).toThrow(/JSON array/);
  });

  it("rejects a missing or blank name", () => {
    expect(() => parseExternalApiClients(JSON.stringify([client({ name: undefined })]))).toThrow(/name/);
    expect(() => parseExternalApiClients(JSON.stringify([client({ name: " " })]))).toThrow(/name/);
  });

  it("rejects a name used twice", () => {
    const raw = JSON.stringify([client(), client({ keys: [KEY_B] })]);
    expect(() => parseExternalApiClients(raw)).toThrow(/used twice/);
  });

  it("rejects a key shorter than 32 characters", () => {
    expect(() => parseExternalApiClients(JSON.stringify([client({ keys: ["short-key"] })]))).toThrow(/at least 32/);
  });

  it("rejects a client without keys", () => {
    expect(() => parseExternalApiClients(JSON.stringify([client({ keys: [] })]))).toThrow(/at least one key/);
  });

  it("rejects the same key on two clients", () => {
    const raw = JSON.stringify([client(), client({ name: "other" })]);
    expect(() => parseExternalApiClients(raw)).toThrow(/more than once/);
  });

  it("rejects an unknown scope", () => {
    expect(() => parseExternalApiClients(JSON.stringify([client({ scopes: ["tickets:delete"] })]))).toThrow(/unknown scope/);
  });

  it("rejects a client without scopes", () => {
    expect(() => parseExternalApiClients(JSON.stringify([client({ scopes: [] })]))).toThrow(/at least one scope/);
  });

  it("rejects a Redmine base URL that is not a plain http(s) URL", () => {
    for (const url of ["ftp://redmine.example.com", "https://user:pw@redmine.example.com", "not a url", 42]) {
      expect(() => parseExternalApiClients(JSON.stringify([client({ redmineBaseUrl: url })])), String(url)).toThrow(/redmineBaseUrl/);
    }
  });

  it("rejects a Redmine user id that is not a positive integer", () => {
    for (const id of [0, -1, 1.5, "42", undefined]) {
      expect(() => parseExternalApiClients(JSON.stringify([client({ redmineUserId: id })])), String(id)).toThrow(/redmineUserId/);
    }
  });

  it("throws ExternalApiConfigError", () => {
    expect(() => parseExternalApiClients("[1]")).toThrow(ExternalApiConfigError);
  });
});

describe("findExternalApiClient", () => {
  const clients = parseExternalApiClients(JSON.stringify([client(), client({ name: "runner", keys: [KEY_B, testApiKey("runner-next")] })]));

  it("finds the client a key belongs to, including a second key kept for rotation", () => {
    expect(findExternalApiClient(KEY_A, clients)?.name).toBe("reader");
    expect(findExternalApiClient(testApiKey("runner-next"), clients)?.name).toBe("runner");
  });

  it("returns null for an unknown key, a prefix or an empty key", () => {
    expect(findExternalApiClient(testApiKey("intruder"), clients)).toBeNull();
    expect(findExternalApiClient(KEY_A.slice(0, 20), clients)).toBeNull();
    expect(findExternalApiClient("", clients)).toBeNull();
  });
});

describe("requireExternalScope", () => {
  it("returns the client for a key holding the scope", () => {
    const req = makeRequest("http://localhost/api/external/tickets", { "x-api-key": KEY_A });
    const result = requireExternalScope(req, "tickets:read");
    expect(result).not.toBeInstanceOf(NextResponse);
    expect((result as { name: string }).name).toBe("reader");
  });

  it("returns 401 when the key is missing", () => {
    const req = makeRequest("http://localhost/api/external/tickets");
    expect((requireExternalScope(req, "tickets:read") as NextResponse).status).toBe(401);
  });

  it("returns 401 for an unknown key", () => {
    const req = makeRequest("http://localhost/api/external/tickets", { "x-api-key": testApiKey("intruder") });
    expect((requireExternalScope(req, "tickets:read") as NextResponse).status).toBe(401);
  });

  it("returns 401 for a valid key sent only as a query param", () => {
    const req = makeRequest(`http://localhost/api/external/tickets?api_key=${KEY_A}`);
    expect((requireExternalScope(req, "tickets:read") as NextResponse).status).toBe(401);
  });

  it("returns 403 for a valid key without the scope", async () => {
    const req = makeRequest("http://localhost/api/external/sync", { "x-api-key": KEY_A });
    const result = requireExternalScope(req, "sync:run") as NextResponse;
    expect(result.status).toBe(403);
    expect((await result.json()).error).toMatch(/sync:run/);
  });

  it("fails closed: legacy EXTERNAL_API_KEYS alone accepts nothing", () => {
    vi.stubEnv("EXTERNAL_API_CLIENTS", "");
    vi.stubEnv("EXTERNAL_API_KEYS", KEY_A);
    const req = makeRequest("http://localhost/api/external/tickets", { "x-api-key": KEY_A });
    expect((requireExternalScope(req, "tickets:read") as NextResponse).status).toBe(401);
    expect(mockLogEvent).toHaveBeenCalledWith("external_api.legacy_keys_ignored", expect.anything(), "warn");
  });

  it("fails closed: an invalid EXTERNAL_API_CLIENTS accepts nothing and logs why", () => {
    vi.stubEnv("EXTERNAL_API_CLIENTS", "{broken");
    const req = makeRequest("http://localhost/api/external/tickets", { "x-api-key": KEY_A });
    expect((requireExternalScope(req, "tickets:read") as NextResponse).status).toBe(401);
    expect(mockLogEvent).toHaveBeenCalledWith("external_api.config_invalid", expect.anything(), "error");
  });
});

describe("requireExternalUser", () => {
  it("resolves the user bound to the key's Redmine server and user id", async () => {
    mockUserFindUnique.mockResolvedValue(boundUser());
    const req = makeRequest("http://localhost/api/external/tickets", { "x-api-key": KEY_A });

    const result = await requireExternalUser(req, "tickets:read");

    expect(result).not.toBeInstanceOf(NextResponse);
    expect((result as { user: { id: string } }).user.id).toBe("u1");
    expect(mockUserFindUnique).toHaveBeenCalledWith({
      where: { redmineBaseUrl_redmineUserId: { redmineBaseUrl: TEST_REDMINE_SERVER, redmineUserId: TEST_REDMINE_USER_ID } },
    });
  });

  it("returns 503 when no user is bound to that identity yet", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const req = makeRequest("http://localhost/api/external/tickets", { "x-api-key": KEY_A });
    expect(((await requireExternalUser(req, "tickets:read")) as NextResponse).status).toBe(503);
  });

  it("checks the scope before looking up the user", async () => {
    const req = makeRequest("http://localhost/api/external/sync", { "x-api-key": KEY_A });
    expect(((await requireExternalUser(req, "sync:run")) as NextResponse).status).toBe(403);
    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });
});

describe("requireExternalRedmine", () => {
  const runnerRequest = () => makeRequest("http://localhost/api/external/recurring-tickets", { "x-api-key": KEY_B });

  beforeEach(() => {
    mockUserFindUnique.mockResolvedValue(boundUser());
  });

  it("returns the user's Redmine client when the credential is on the key's server", async () => {
    const redmine = { name: "client" };
    mockRequireRedmineClientForUser.mockResolvedValue({ cred: { baseUrl: `${TEST_REDMINE_SERVER}/` }, client: redmine });

    const result = await requireExternalRedmine(runnerRequest(), "recurring-tickets:run");

    expect(result).not.toBeInstanceOf(NextResponse);
    expect((result as { redmine: unknown }).redmine).toBe(redmine);
    expect(mockRequireRedmineClientForUser).toHaveBeenCalledWith("u1");
  });

  it("returns 503 when the user has no active Redmine credential", async () => {
    mockRequireRedmineClientForUser.mockRejectedValue(new Error("Redmine account not connected"));
    expect(((await requireExternalRedmine(runnerRequest(), "recurring-tickets:run")) as NextResponse).status).toBe(503);
  });

  it("returns 403 when the credential is for another server", async () => {
    mockRequireRedmineClientForUser.mockResolvedValue({ cred: { baseUrl: "https://other-redmine.example.com" }, client: {} });
    expect(((await requireExternalRedmine(runnerRequest(), "recurring-tickets:run")) as NextResponse).status).toBe(403);
  });
});

describe("sameRedmineServer", () => {
  it("compares canonical forms and treats missing values as different", () => {
    expect(sameRedmineServer("https://Redmine.example.com/", TEST_REDMINE_SERVER)).toBe(true);
    expect(sameRedmineServer("https://redmine.example.com:8443", TEST_REDMINE_SERVER)).toBe(false);
    expect(sameRedmineServer(null, TEST_REDMINE_SERVER)).toBe(false);
    expect(sameRedmineServer(TEST_REDMINE_SERVER, undefined)).toBe(false);
  });
});
