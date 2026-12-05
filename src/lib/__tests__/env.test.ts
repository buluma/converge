import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("SESSION_SECRET validation", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    "replace-with-random-session-secret",
    "replace-with-another-long-placeholder",
    "a-short-secret",
  ])("rejects %s in production without revealing it in the error", async (secret) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_SECRET", secret);

    const loadEnv = import("@/src/lib/env");
    await expect(loadEnv).rejects.toThrow("SESSION_SECRET");
    await expect(loadEnv).rejects.not.toThrow(secret);
  });

  it("accepts a random 32-character secret in production", async () => {
    const secret = randomBytes(16).toString("hex");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_SECRET", secret);

    const { env } = await import("@/src/lib/env");
    expect(env.sessionSecret).toBe(secret);
  });

  it("accepts a short secret in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SESSION_SECRET", "short");

    const { env } = await import("@/src/lib/env");
    expect(env.sessionSecret).toBe("short");
  });
});
