import { afterEach, describe, expect, it, vi } from "vitest";
import { SETUP_TOKEN_HEADER, setupTokenAccepted, setupTokenRequired } from "@/src/lib/setup-token";

const TOKEN = "deploy-only-setup-token-0123456789";

async function loadRoute({ setupToken, activeCredentials = 0 }: { setupToken?: string; activeCredentials?: number }) {
  vi.resetModules();
  const count = vi.fn().mockResolvedValue(activeCredentials);
  const connectRedmineAccount = vi.fn().mockResolvedValue({ id: "u1", emailOrUsername: "env-user", displayName: "Env User" });
  const setSessionCookie = vi.fn();
  const runSyncJob = vi.fn().mockResolvedValue({ jobId: "job-1" });
  vi.doMock("@/src/lib/db", () => ({ prisma: { userRedmineCredential: { count } } }));
  vi.doMock("@/src/lib/env", () => ({
    env: { redmineBaseUrl: "https://redmine.example.com", redmineApiKey: "env-api-key", setupToken },
  }));
  vi.doMock("@/src/lib/session", () => ({ setSessionCookie }));
  vi.doMock("@/src/lib/redmine-connect", () => ({ connectRedmineAccount }));
  vi.doMock("@/src/lib/sync", () => ({ runSyncJob }));
  vi.doMock("@/src/lib/log", () => ({ logEvent: vi.fn() }));
  const route = await import("@/app/api/redmine/bootstrap/route");
  return { ...route, count, connectRedmineAccount, setSessionCookie };
}

const post = (token?: string) =>
  new Request("http://localhost/api/redmine/bootstrap", {
    method: "POST",
    headers: token === undefined ? {} : { [SETUP_TOKEN_HEADER]: token },
  });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("setup token rules", () => {
  it("requires a token when one is configured, and always in production", () => {
    expect(setupTokenRequired(undefined, false)).toBe(false);
    expect(setupTokenRequired(TOKEN, false)).toBe(true);
    expect(setupTokenRequired(undefined, true)).toBe(true);
  });

  it("accepts only the configured token", () => {
    expect(setupTokenAccepted(TOKEN, TOKEN)).toBe(true);
    expect(setupTokenAccepted(TOKEN, `${TOKEN}x`)).toBe(false);
    expect(setupTokenAccepted(TOKEN, "")).toBe(false);
    expect(setupTokenAccepted(TOKEN, null)).toBe(false);
    expect(setupTokenAccepted(undefined, TOKEN)).toBe(false);
  });
});

describe("POST /api/redmine/bootstrap", () => {
  it.each([
    ["no token", undefined],
    ["a wrong token", "not-the-token"],
  ])("with %s on an empty database connects nothing and signs no one in", async (_case, token) => {
    const { POST, count, connectRedmineAccount, setSessionCookie } = await loadRoute({ setupToken: TOKEN });
    const res = await POST(post(token));
    expect(res.status).toBe(403);
    expect(connectRedmineAccount).not.toHaveBeenCalled();
    expect(setSessionCookie).not.toHaveBeenCalled();
    expect(count).not.toHaveBeenCalled();
  });

  it("with the right token bootstraps the first account", async () => {
    const { POST, connectRedmineAccount, setSessionCookie } = await loadRoute({ setupToken: TOKEN });
    const res = await POST(post(TOKEN));
    expect(res.status).toBe(200);
    expect(connectRedmineAccount).toHaveBeenCalledWith("https://redmine.example.com", "env-api-key");
    expect(setSessionCookie).toHaveBeenCalledWith("u1");
  });

  it("with the right token still refuses once an account exists", async () => {
    const { POST, connectRedmineAccount, setSessionCookie } = await loadRoute({ setupToken: TOKEN, activeCredentials: 1 });
    const res = await POST(post(TOKEN));
    expect(res.status).toBe(409);
    expect(connectRedmineAccount).not.toHaveBeenCalled();
    expect(setSessionCookie).not.toHaveBeenCalled();
  });

  it("in production without SETUP_TOKEN is refused", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { POST, connectRedmineAccount, setSessionCookie } = await loadRoute({});
    const res = await POST(post());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/SETUP_TOKEN/);
    expect(connectRedmineAccount).not.toHaveBeenCalled();
    expect(setSessionCookie).not.toHaveBeenCalled();
  });

  it("outside production without SETUP_TOKEN keeps the one-click bootstrap", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { POST, setSessionCookie } = await loadRoute({});
    const res = await POST(post());
    expect(res.status).toBe(200);
    expect(setSessionCookie).toHaveBeenCalledWith("u1");
  });
});

describe("GET /api/redmine/bootstrap", () => {
  it("tells the login screen whether to ask for a setup token", async () => {
    vi.stubEnv("NODE_ENV", "development");
    expect((await (await (await loadRoute({ setupToken: TOKEN })).GET()).json()).requiresSetupToken).toBe(true);
    expect((await (await (await loadRoute({})).GET()).json()).requiresSetupToken).toBe(false);
    vi.stubEnv("NODE_ENV", "production");
    expect((await (await (await loadRoute({})).GET()).json()).requiresSetupToken).toBe(true);
  });
});
