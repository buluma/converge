import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@sentry/nextjs", () => ({
  init: vi.fn(),
  browserTracingIntegration: vi.fn(() => ({})),
  browserProfilingIntegration: vi.fn(() => ({})),
  consoleLoggingIntegration: vi.fn(() => ({})),
  captureRouterTransitionStart: vi.fn(),
}));

afterEach(() => {
  z.config({ jitless: undefined });
});

// The enforced CSP has no 'unsafe-eval' (CON-92). Without jitless, Zod probes Function("") before its first object
// parse, which the browser blocks and reports to Sentry on every page that parses.
it("puts Zod in jitless mode in the browser, so it never needs eval", async () => {
  z.config({ jitless: undefined });
  vi.resetModules();
  await import("@/instrumentation-client");
  const { z: loaded } = await import("zod");
  expect(loaded.config().jitless).toBe(true);
});
