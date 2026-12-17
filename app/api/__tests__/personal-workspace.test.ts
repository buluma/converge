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
vi.mock("@/src/lib/auth", () => ({ getAuthenticatedUserId: async () => "owner" }));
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
