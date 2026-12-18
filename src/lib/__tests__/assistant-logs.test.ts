import { expect, it, vi } from "vitest";
const lookup = vi.hoisted(() => vi.fn());
const allowed = vi.hoisted(() => vi.fn());
vi.mock("../db", () => ({ prisma: { trace: { findMany: lookup } } }));
vi.mock("../rbac", () => ({ hasPermission: allowed }));
import { searchLogs } from "../assistant/logs";

it("checks ops permission before accessing any log rows", async () => {
  allowed.mockResolvedValueOnce(false);
  await expect(searchLogs("viewer", { source: "trace" })).rejects.toThrow("Forbidden");
  expect(allowed).toHaveBeenCalledWith("viewer", "ops:view");
  expect(lookup).not.toHaveBeenCalled();
});
it("uses exact bigint IDs and keeps exception bodies out of the model context", async () => {
  allowed.mockResolvedValueOnce(true);
  const id = "9007199254740993";
  lookup.mockResolvedValueOnce([{ id: BigInt(id), createdAt: new Date(), logLevel: "ERROR", backtrace: "TypeError: private payload" }]);
  const rows = await searchLogs("editor", { source: "trace", id });
  expect(lookup.mock.calls[0][0].where).toEqual({ id: BigInt(id) });
  expect(rows[0]).toMatchObject({ id, category: "TypeError" });
  expect(JSON.stringify(rows)).not.toContain("private payload");
});

it("uses insensitive matching on Postgres and SQLite-compatible keyword filters locally", async () => {
  const { env } = await import("../env");
  const original = env.databaseUrl;
  try {
    for (const postgres of [true, false]) {
      env.databaseUrl = postgres ? "postgresql://localhost/test" : "file:test.db";
      allowed.mockResolvedValueOnce(true);
      lookup.mockResolvedValueOnce([]);
      await searchLogs("editor", { source: "trace", query: "error" });
      const filters = lookup.mock.calls.at(-1)![0].where.OR;
      expect(filters[0].backtrace).toEqual(postgres ? {contains:"error",mode:"insensitive"} : {contains:"error"});
      expect(filters[2].logLevel.contains).toBe("ERROR");
    }
  } finally { env.databaseUrl = original; }
});
