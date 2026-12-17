// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "@/src/generated/prisma/client";

const dir = mkdtempSync(join(tmpdir(), "personal-tickets-"));
const url = "file:" + join(dir, "personal.db");
const db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url }) });
vi.mock("@/src/lib/auth", () => ({ getAuthenticatedUserId: async () => "owner", requireCurrentUser: async () => ({ id: "owner" }) }));
vi.mock("@/src/lib/telemetry", () => ({ trackFailure: vi.fn(), trackSuccess: vi.fn() }));
vi.mock("@/src/lib/db", () => ({ get prisma() { return db; } }));
const chat = vi.fn();
vi.mock("@/src/lib/llm-provider", () => ({ getLLMProviderManager: () => ({ chat }) }));
vi.mock("@/src/lib/env", () => ({ env: { enableAiFeatures: true, aiSummarizeEnabled: true, aiCategorizeEnabled: true } }));
import { POST as ask } from "../issues/local/assistant/route";
import { GET, POST } from "../issues/local/workspace/route";

beforeAll(async () => {
  execFileSync("node_modules/.bin/prisma", ["db", "push", "--schema=prisma/schema.dev.sqlite.prisma"],
    { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
  for (const id of ["owner", "other"]) {
    await db.user.create({ data: { id, emailOrUsername: id, displayName: id } });
  }
}, 30000);
afterAll(async () => {
  await db.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

async function send(command: object, file?: File) {
  const form = new FormData();
  if ("ids" in command && Array.isArray(command.ids) && !("versions" in command)) {
    const rows = await db.issue.findMany({ where: { id: { in: command.ids } } });
    command = { ...command, versions: Object.fromEntries(rows.map(row => [row.id, row.updatedAt.toISOString()])) };
  }
  form.set("command", JSON.stringify(command));
  if (file) form.set("file", file);
  return POST(new Request("http://localhost/", { method: "POST", body: form }));
}

async function create(subject: string) {
  const res = await send({ action: "create", changes: { subject } });
  expect(res.status).toBe(200);
  return (await res.json()).id as string;
}

it("rejects a whole batch containing foreign or mirrored work", async () => {
  const mine = await create("Local");
  for (const userId of ["owner", "other"]) {
    const restricted = await db.issue.create({ data: {
      userId, source: "local", redmineIssueId: userId === "owner" ? 12 : null,
      subject: "Restricted", statusId: 1, statusName: "New", updatedOnRemote: new Date(),
    } });
    expect((await assistant([mine, restricted.id], true)).status).toBe(404);
    expect(chat).not.toHaveBeenCalled();
    expect((await send({ action: "delete", ids: [mine, restricted.id] })).status).toBe(400);
    expect(await db.issue.count({ where: { id: { in: [mine, restricted.id] } } })).toBe(2);
  }
});

it("advances a repeating ticket exactly once and keeps its files private", async () => {
  const res = await send({ action: "create", changes: {
    subject: "Weekly", dueDate: "2026-12-17", plan: { repeat: "weekly", tags: "ops" },
  } }, new File(["test"], "notes.txt"));
  expect(res.status).toBe(200);
  const { id } = await res.json();
  const file = await db.personalFile.findFirstOrThrow({ where: { issueId: id } });
  const download = () => GET(new Request("http://localhost/?file=" + file.id));
  expect(await (await download()).text()).toBe("test");
  for (const statusName of ["Closed", "New", "Closed"]) {
    expect((await send({ action: "edit", ids: [id], changes: { statusName } })).status).toBe(200);
  }
  expect(await db.issue.count({ where: { subject: "Weekly" } })).toBe(2);
  const next = await db.issue.findFirstOrThrow({ where: { subject: "Weekly", statusName: "New" } });
  expect(next.dueDate?.toISOString()).toMatch(/^2026-12-24/);
  await db.issue.update({ where: { id }, data: { userId: "other" } });
  expect((await download()).status).toBe(404);
});

it("rejects parent cycles and merges reversibly without losing source issues", async () => {
  const a = await create("Primary");
  const b = await create("Reply");
  const parent = (child: string, parentId: string) => send({ action: "edit", ids: [child], changes: { plan: { parentId } } });
  expect((await parent(b, a)).status).toBe(200);
  expect((await parent(a, b)).status).toBe(400);
  expect((await send({ action: "merge", ids: [a, b], target: a })).status).toBe(200);
  expect(await db.personalPlan.findUnique({ where: { issueId: b } })).toMatchObject({ mergedInto: a, archived: true });
  expect((await send({ action: "edit", ids: [b], changes: { plan: { archived: false } } })).status).toBe(200);
  expect(await db.personalPlan.findUnique({ where: { issueId: b } })).toMatchObject({ mergedInto: null, archived: false });
});

function assistant(ids: string[], daily: boolean) {
  return ask(new Request("http://localhost/", { method: "POST", body: JSON.stringify({ ids, daily }) }));
}

it("excludes descriptions from daily briefs and rejects invalid assistant proposals", async () => {
  const id = await create("Review requests");
  await db.issue.update({ where: { id }, data: { description: "Private notes" } });
  chat.mockResolvedValueOnce({ content: JSON.stringify({ summary: "Review first" }) });
  expect(await (await assistant([id], true)).json()).toEqual({ summary: "Review first" });
  expect(chat.mock.calls[0][0][1].content).not.toContain("Private notes");
  chat.mockResolvedValueOnce({ content: JSON.stringify({ summary: "Review", priority: "Not valid" }) });
  expect((await assistant([id], false)).status).toBe(502);
  expect(JSON.parse(chat.mock.calls[1][0][1].content).tickets).toEqual([{ subject: "Review requests", description: "Private notes" }]);
  expect((await db.issue.findUniqueOrThrow({ where: { id } })).priority).toBe("Normal");
});

it("uses the account's status catalog for newly created tickets", async () => {
  const baseUrl = "https://example.test";
  await db.userRedmineCredential.create({ data: { userId: "owner", baseUrl, apiKeyEncrypted: "", apiKeyIv: "" } });
  await db.statusCatalog.create({ data: { id: 19, scope: JSON.stringify(["owner", baseUrl]), name: "New", isClosed: false } });
  const id = await create("Account workflow");
  const row = await db.issue.findUniqueOrThrow({ where: { id } });
  expect(row.statusId).toBe(19);
  expect(row.allowedStatusesJson).toEqual([{ id: 19, name: "New", isClosed: false }]);
});

it("rejects stale changes and leaves empty edits out of activity", async () => {
  const id = await create("Versioned");
  const original = await db.issue.findUniqueOrThrow({ where: { id } });
  const versions = { [id]: original.updatedAt.toISOString() };
  const edit = (changes: object) => send({ action: "edit", ids: [id], versions, changes });
  expect((await edit({ plan: {} })).ok).toBe(true);
  expect((await edit({ subject: "Versioned", plan: { pinned: false } })).ok).toBe(true);
  expect(await db.issueJournal.count({ where: { issueId: id } })).toBe(0);
  expect((await edit({ subject: "First change" })).status).toBe(200);
  expect((await edit({ subject: "Stale" })).status).toBe(409);
  expect((await db.issue.findUniqueOrThrow({ where: { id } })).subject).toBe("First change");
});

it("uses custom closure flags for completion and legacy local dates for repeats", async () => {
  const id = await create("Configured schedule");
  await db.issue.update({ where: { id }, data: {
    dueDate: new Date("2026-12-16T21:00:00Z"),
    allowedStatusesJson: [{ id: 19, name: "New", isClosed: false }, { id: 20, name: "Finished", isClosed: true }],
  } });
  const response = await send({ action: "edit", ids: [id], timeZone: "Africa/Nairobi",
    changes: { statusName: "Closed", doneRatio: 100, plan: { repeat: "daily" } } });
  expect(response.status).toBe(200);
  const next = await db.issue.findFirstOrThrow({ where: { subject: "Configured schedule", id: { not: id } } });
  expect(next.dueDate?.toISOString()).toBe("2026-12-18T00:00:00.000Z");
});

it("pages results on the server, searches beyond 100 and loads full details only on demand", async () => {
  const { POST: list } = await import("../issues/local/list/route");
  const { defaults } = await import("@/app/personal-tickets/tickets");
  const request = (body: object) => list(new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }));
  await db.issue.createMany({ data: Array.from({ length: 105 }, (_, i) => ({
    userId: "owner", source: "local", subject: "Page fixture " + i, description: "Details " + i,
    updatedOnRemote: new Date(), statusName: "New", statusId: 1, createdAt: new Date(2025, 1, i + 1),
  })) });
  const page = { filters: { ...defaults, search: "page fixture" }, page: 6, pageSize: 20, today: "2026-12-17", timeZone: "Africa/Nairobi" };
  const data = await (await request(page)).json();
  expect(data.total).toBe(105);
  expect(data.rows).toHaveLength(5);
  expect(data.rows[4].subject).toBe("Page fixture 0");
  expect(data.rows[4].description).toBeNull();
  const found = await (await request({ ...page, filters: { ...defaults, search: "details 0" } })).json();
  expect(found.total).toBe(1);
  const detail = await (await request({ ticket: found.rows[0].id, timeZone: page.timeZone })).json();
  expect(detail.ticket.description).toBe("Details 0");
  const foreign = await db.issue.findFirstOrThrow({ where: { userId: "other" } });
  expect((await request({ ticket: foreign.id, timeZone: page.timeZone })).status).toBe(404);
});

it("advances the editor version when logging time and rejects stale time mutations atomically", async () => {
  const { POST: logTime } = await import("../issues/local/[id]/time/route");
  const id = await create("Time tracking");
  const row = await db.issue.findUniqueOrThrow({ where: { id } });
  const log = () => logTime(new Request("http://localhost/", {
    method: "POST", body: JSON.stringify({ hours: 1, version: row.updatedAt.toISOString() }),
  }), { params: Promise.resolve({ id }) });
  const result = await (await log()).json();
  expect(result.updatedAt).toBeDefined();
  expect((await log()).status).toBe(409);
  expect(await db.timeEntry.count({ where: { issueId: id } })).toBe(1);
  expect((await send({ action: "edit", ids: [id], versions: { [id]: result.updatedAt }, changes: { subject: "Saved" } })).status).toBe(200);
});
