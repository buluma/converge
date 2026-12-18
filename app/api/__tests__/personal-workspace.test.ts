// @vitest-environment node
import { NextRequest } from "next/server";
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
vi.mock("@/src/lib/session", () => ({ getSessionUserId: async () => "owner" }));
vi.mock("@/app/heimdall/personal-tickets-view", () => ({ PersonalTicketsView: vi.fn() }));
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
  await db.issue.createMany({ data: Array.from({ length: 105 }, (_, i) => ({
    userId: "owner", source: "local", subject: "Page fixture " + i, description: "Details " + i,
    updatedOnRemote: new Date(), statusName: "New", statusId: 1, createdAt: new Date(2025, 1, i + 1),
  })) });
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
  return POST(new NextRequest("http://localhost/", { method: "POST", body: form }));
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
  const download = () => GET(new NextRequest("http://localhost/?file=" + file.id));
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
  return ask(new NextRequest("http://localhost/", { method: "POST", body: JSON.stringify({ ids, daily }) }));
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
  const request = (body: object) => list(new NextRequest("http://localhost/", { method: "POST", body: JSON.stringify(body) }));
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
  const foreign = await db.issue.create({ data: {
    userId: "other", source: "local", subject: "Private", statusId: 1, statusName: "New", updatedOnRemote: new Date(),
  } });
  expect((await request({ ticket: foreign.id, timeZone: page.timeZone })).status).toBe(404);
});

it("advances the editor version when logging time and rejects stale time mutations atomically", async () => {
  const { POST: logTime } = await import("../issues/local/[id]/time/route");
  const id = await create("Time tracking");
  const row = await db.issue.findUniqueOrThrow({ where: { id } });
  const log = () => logTime(new NextRequest("http://localhost/", {
    method: "POST", body: JSON.stringify({ hours: 1, version: row.updatedAt.toISOString() }),
  }), { params: Promise.resolve({ id }) });
  const result = await (await log()).json();
  expect(result.updatedAt).toBeDefined();
  expect((await log()).status).toBe(409);
  expect(await db.timeEntry.count({ where: { issueId: id } })).toBe(1);
  expect((await send({ action: "edit", ids: [id], versions: { [id]: result.updatedAt }, changes: { subject: "Saved" } })).status).toBe(200);
});

it("clears references on both local deletion paths so former children can have children", async () => {
  const { DELETE } = await import("../issues/local/[id]/route");
  for (const fromDetail of [true, false]) {
    const parent = await create("Parent");
    const child = await create("Child");
    const other = await create("Other");
    const dependent = await create("Dependent");
    await db.personalPlan.update({ where: { issueId: child }, data: { parentId: parent, nextId: parent } });
    await db.personalPlan.update({ where: { issueId: other }, data: { mergedInto: parent, archived: true } });
    const response = fromDetail ? await DELETE(new NextRequest("http://localhost/"), { params: Promise.resolve({ id: parent }) })
      : await send({ action: "delete", ids: [parent] });
    expect(response.ok).toBe(true);
    expect((await send({ action: "edit", ids: [dependent], changes: { plan: { parentId: child } } })).ok).toBe(true);
    expect(await db.personalPlan.findUnique({ where: { issueId: child } })).toMatchObject({ parentId: null, nextId: null });
    expect(await db.personalPlan.findUnique({ where: { issueId: other } })).toMatchObject({ mergedInto: null, archived: false });
  }
});

it("pages all planning cards independently of the list page", async () => {
  const { POST: list } = await import("../issues/local/list/route");
  const { defaults } = await import("@/app/personal-tickets/tickets");
  for (const layout of ["Kanban", "Calendar"]) {
    const subjects = new Set<string>();
    for (let offset = 0; offset < 105; offset += 20) {
      const result = await list(new NextRequest("http://localhost/", { method: "POST", body: JSON.stringify({
        offsets: [offset, 0, 0], layout, filters: { ...defaults, search: "Page fixture" }, today: "2026-12-17", timeZone: "UTC", page: 3, pageSize: 20,
      }) }));
      const data = await result.json();
      expect(data.counts[0]).toBe(105);
      expect(data.rows).toHaveLength(Math.min(20, 105 - offset));
      for (const row of data.rows) subjects.add(row.subject);
    }
    expect(subjects.size).toBe(105);
  }
});

it("matches literal parent searches without case or wildcard surprises", async () => {
  const { parentChoices } = await import("@/app/personal-tickets/queries");
  const id = await create("Deploy Caddy 90%_");
  expect(await parentChoices("owner", "deploy caddy")).toMatchObject([{ id }]);
  expect(await parentChoices("owner", "90%_")).toMatchObject([{ id }]);
  expect(await parentChoices("owner", "%_")).toHaveLength(1);
});

it("records operation timings and reports provider outages without logging ticket content", async () => {
  const { trackFailure, trackSuccess } = await import("@/src/lib/telemetry");
  const id = await create("Private title");
  expect(trackSuccess).toHaveBeenLastCalledWith(expect.objectContaining({
    event: "personal.workspace.succeeded", metricName: "personal_workspace_succeeded",
    durationMetricName: "personal_workspace_duration", durationMs: expect.any(Number),
  }));
  chat.mockRejectedValueOnce(new Error("OpenAI API error: 401 - Private title"));
  expect((await assistant([id], false)).status).toBe(503);
  expect(trackFailure).toHaveBeenLastCalledWith(expect.objectContaining({
    event: "personal.assistant.failed", metricTags: { operation: "suggest", error_class: "Error", status_class: "4xx" },
  }));
  expect(String(vi.mocked(trackFailure).mock.calls.at(-1)?.[0].error)).not.toContain("Private title");
});

it("only hydrates the requested list rows for a filtered search", async () => {
  const { loadPersonalTickets } = await import("@/app/personal-tickets/queries");
  const { defaults } = await import("@/app/personal-tickets/tickets");
  const reads = vi.spyOn(db.issue, "findMany");
  try {
    const page = await loadPersonalTickets("owner", {
      rowsOnly: true, filters: { ...defaults, search: "Page fixture" }, page: 2, pageSize: 20, today: "2026-12-17", timeZone: "UTC",
    });
    expect(page.total).toBe(105);
    expect(page.rows[0].subject).toBe("Page fixture 84");
    const sorted = await loadPersonalTickets("owner", {
      rowsOnly: true, filters: { ...defaults, search: "Details 104", sort: "Priority", tracker: "Ticket", source: "Manual" },
      page: 1, pageSize: 20, today: "2026-12-17", timeZone: "UTC",
    });
    expect(sorted.rows.map(row => row.subject)).toEqual(["Page fixture 104"]);
    for (const result of reads.mock.results) expect((await result.value).length).toBeLessThanOrEqual(20);
  } finally { reads.mockRestore(); }
});

it("returns a retryable error instead of an empty inbox after a database timeout", async () => {
  const { POST: list } = await import("../issues/local/list/route");
  const { defaults } = await import("@/app/personal-tickets/tickets");
  const read = vi.spyOn(db, "$queryRaw").mockRejectedValueOnce(new Error("statement timeout"));
  try {
    const response = await list(new NextRequest("http://localhost/", { method: "POST", body: JSON.stringify({
      rowsOnly: true, filters: defaults, today: "2026-12-17", timeZone: "UTC", page: 1, pageSize: 20,
    }) }));
    expect(response.status).toBe(503);
  } finally { read.mockRestore(); }
});

it("sorts blank priorities as Normal in both list loaders", async () => {
  const { loadPersonalTickets } = await import("@/app/personal-tickets/queries");
  const { defaults } = await import("@/app/personal-tickets/tickets");
  const blank = await create("Rank blank");
  const low = await create("Rank low");
  await db.issue.update({ where: { id: blank }, data: { priority: "" } });
  await db.issue.update({ where: { id: low }, data: { priority: "Low" } });
  // All is paged in SQL with or without the overview; Open is filtered in memory.
  for (const [rowsOnly, view] of [[false, "All"], [true, "All"], [false, "Open"]] as const) {
    const page = await loadPersonalTickets("owner", {
      rowsOnly, filters: { ...defaults, view, search: "Rank ", sort: "Priority" },
      page: 1, pageSize: 20, today: "2026-12-17", timeZone: "UTC",
    });
    expect(page.rows.map(row => row.id)).toEqual([blank, low]);
  }
});

it("renders an empty retryable dashboard on statement timeout", async () => {
  const { PersonalTicketsDashboard } = await import("@/app/heimdall/personal-tickets-activity");
  const read = vi.spyOn(db.issue, "findMany").mockRejectedValueOnce(new Error("statement timeout"));
  try {
    const dashboard = await PersonalTicketsDashboard();
    expect(dashboard?.props.initial).toMatchObject({ rows: [], timedOut: true });
  } finally { read.mockRestore(); }
});

it("builds the list overview from aggregates and active tickets with the full scan's results", async () => {
  const { loadPersonalTickets } = await import("@/app/personal-tickets/queries");
  const { defaults } = await import("@/app/personal-tickets/tickets");
  const day = (value: string) => new Date(value + "T00:00:00Z");
  const fixtures = [
    { subject: "Stats archived", dueDate: day("2026-12-17"), plan: { archived: true, tags: "archived-only", reminder: "2026-12-01" } },
    { subject: "Stats snoozed", dueDate: day("2026-12-10"), plan: { snooze: "2026-12-30", reminder: "2026-12-01" } },
    { subject: "Stats awake", plan: { snooze: "2026-12-17", reminder: "" } },
    { subject: "Stats shipped", statusName: "Shipped", dueDate: day("2026-12-01"),
      allowedStatusesJson: [{ id: 1, name: "New", isClosed: false }, { id: 2, name: "Shipped", isClosed: true }] },
    { subject: "Stats due today", priority: "", tracker: "", dueDate: day("2026-12-17"), plan: { tags: "b, a", reminder: "2026-12-17", pinned: true } },
    { subject: "Stats overdue", statusName: "In Progress", dueDate: day("2026-12-16"), plan: { tags: "a,c" } },
    { subject: "Stats mirrored", redmineIssueId: 990001, dueDate: day("2026-12-15") },
  ];
  for (const { plan, ...issue } of fixtures) {
    await db.issue.create({ data: {
      userId: "owner", source: "local", statusName: "New", statusId: 1, updatedOnRemote: new Date(), ...issue,
      ...(plan ? { personalPlan: { create: plan } } : {}),
    } });
  }
  const request = { page: 1, pageSize: 20, today: "2026-12-17", timeZone: "Africa/Nairobi" };
  const reads = vi.spyOn(db.issue, "findMany");
  let paged;
  try {
    paged = await loadPersonalTickets("owner", { ...request, filters: defaults });
    expect(reads.mock.calls.some(([args]) => args?.take === 250)).toBe(false);
  } finally { reads.mockRestore(); }
  // Open is filtered in memory, so it still takes the full scan.
  const scanned = await loadPersonalTickets("owner", { ...request, filters: { ...defaults, view: "Open" } });
  for (const key of ["count", "counts", "choices", "metrics", "briefIds", "zoneSensitive"] as const) {
    expect(paged[key], key).toEqual(scanned[key]);
  }
  expect(paged.reminders.map(row => row.id)).toEqual(scanned.reminders.map(row => row.id));
  expect(paged.reminders.map(row => row.subject)).toEqual(["Stats due today"]);
  expect(paged.choices.tags).toEqual(expect.arrayContaining(["archived-only", "b", "a", "c"]));
  // The mirrored ticket counts as overdue but stays out of the brief.
  expect(paged.metrics).toMatchObject({ Today: 1, Overdue: 2, "In Progress": 1 });
  const mirrored = await db.issue.findFirstOrThrow({ where: { subject: "Stats mirrored" } });
  const pinned = await db.issue.findFirstOrThrow({ where: { subject: "Stats due today" } });
  expect(paged.briefIds).not.toContain(mirrored.id);
  expect(paged.briefIds[0]).toBe(pinned.id);
  expect(paged.metrics.Completed).toBeGreaterThanOrEqual(1);
});
