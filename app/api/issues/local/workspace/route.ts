import { z } from "zod";
import { prisma } from "@/src/lib/db";
import type { Prisma } from "@/src/generated/prisma/client";
import { getAuthenticatedUserId } from "@/src/lib/auth";
import { jsonError } from "@/src/lib/http";
import { isRateLimited } from "@/src/lib/rate-limit";
import { trackFailure, trackSuccess } from "@/src/lib/telemetry";
import { isDoneStatus } from "@/src/lib/issue-utils";
import { redmineCatalogScope } from "@/src/lib/redmine-scope";
import { toIssueView } from "@/src/lib/issue-shape";
import { nextDate, statuses } from "@/app/personal-tickets/tickets";

const id = z.string().min(1).max(128);
const date = z.string().date().nullable();
const planSchema = z.object({
  tags: z.string().max(500), pinned: z.boolean(), archived: z.boolean(), triaged: z.boolean(),
  snooze: date, reminder: date, parentId: id.nullable(),
  repeat: z.enum(["daily", "weekly", "monthly"]).nullable(),
}).partial().strict();
const fields = z.object({
  subject: z.string().trim().min(1).max(500), description: z.string().max(100000).nullable(),
  priority: z.string().min(1).max(80), tracker: z.string().min(1).max(80),
  statusName: z.string().min(1).max(80), doneRatio: z.number().int().min(0).max(100),
  estimatedHours: z.number().min(0).max(100000).nullable(), startDate: date, dueDate: date,
  plan: planSchema,
}).partial().strict();
const ids = z.array(id).min(1).max(100);
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), changes: fields.extend({ subject: z.string().trim().min(1).max(500) }) }),
  z.object({ action: z.literal("edit"), ids, changes: fields }),
  z.object({ action: z.literal("merge"), ids: ids.min(2), target: id }),
  z.object({ action: z.literal("delete"), ids }),
]);
type Changes = z.infer<typeof fields>;
type Transaction = Prisma.TransactionClient;
class Invalid extends Error {}

function asDate(value: string | null | undefined) {
  return value ? new Date(value + "T00:00:00Z") : value;
}

async function createTicket(tx: Transaction, userId: string, changes: Changes & { subject: string }, file?: File) {
  const { _max } = await tx.issue.aggregate({ where: { userId, source: "local" }, _max: { localIssueNumber: true } });
  const { plan, ...data } = changes;
  const credential = await tx.userRedmineCredential.findUnique({ where: { userId }, select: { isActive: true, baseUrl: true } });
  const catalog = credential?.isActive ? await tx.statusCatalog.findMany({
    where: { scope: redmineCatalogScope(userId, credential.baseUrl) }, orderBy: { id: "asc" },
    select: { id: true, name: true, isClosed: true },
  }) : [];
  const allowedStatusesJson = catalog.length ? catalog : statuses.map((name, i) => ({ id: i + 1, name }));
  const statusName = changes.statusName ?? catalog.find(item => item.name === "New")?.name ??
    catalog.find(item => !item.isClosed)?.name ?? "New";
  const statusId = allowedStatusesJson.find(item => item.name === statusName)?.id;
  if (!statusId) throw new Invalid("Unknown status");
  if (plan?.repeat && !changes.dueDate) throw new Invalid("Repeating tickets need a due date");
  return tx.issue.create({
    data: {
      tracker: "Task", priority: "Normal", doneRatio: 0, ...data, userId, source: "local",
      localIssueNumber: (_max.localIssueNumber ?? 0) + 1, statusName, statusId,
      allowedStatusesJson,
      startDate: asDate(changes.startDate), dueDate: asDate(changes.dueDate),
      updatedOnRemote: new Date(), lastActivityAt: new Date(), lastActivityType: "local_create",
      personalPlan: { create: { ...plan, email: /^\[email\]/i.test(data.subject) } },
      personalFiles: file ? { create: { filename: file.name, content: new Uint8Array(await file.arrayBuffer()) } } : undefined,
    }, select: { id: true, localIssueNumber: true },
  });
}

async function checkParent(tx: Transaction, userId: string, parent: string, children: string[]) {
  const seen = new Set(children);
  let current: string | null = parent;
  while (current) {
    if (seen.has(current)) throw new Invalid("A ticket cannot be its own ancestor");
    seen.add(current);
    const row: { personalPlan: { parentId: string | null } | null } | null = await tx.issue.findFirst({
      where: { userId, id: current, source: "local", redmineIssueId: null },
      select: { personalPlan: { select: { parentId: true } } },
    });
    if (!row) throw new Invalid("Parent unavailable");
    current = row.personalPlan?.parentId ?? null;
  }
}

async function apply(tx: Transaction, userId: string, op: z.infer<typeof command>, file?: File) {
  if ("changes" in op && op.changes.plan?.parentId) {
    await checkParent(tx, userId, op.changes.plan.parentId, "ids" in op ? op.ids : []);
  }
  if (op.action === "create") {
    if (op.changes.startDate && op.changes.dueDate && op.changes.startDate > op.changes.dueDate) throw new Invalid("Start must precede deadline");
    return createTicket(tx, userId, op.changes, file);
  }

  const where = { id: { in: op.ids }, userId, source: "local", redmineIssueId: null };
  const rows = await tx.issue.findMany({ where, include: { personalPlan: true } });
  if (rows.length !== op.ids.length) throw new Invalid("Select only your own local tickets");
  if (op.action === "delete") {
    await tx.personalPlan.updateMany({ where: { issue: { userId }, parentId: { in: op.ids } }, data: { parentId: null } });
    await tx.personalPlan.updateMany({ where: { issue: { userId }, mergedInto: { in: op.ids } }, data: { mergedInto: null, archived: false } });
    return tx.issue.deleteMany({ where });
  }
  if (op.action === "merge" && (!op.ids.includes(op.target) || rows.some(row => row.personalPlan?.archived))) {
    throw new Invalid("Select an active primary ticket");
  }
  if (file && rows.length !== 1) throw new Invalid("Attach to one ticket at a time");
  for (const row of rows) {
    const previous = row.personalPlan;
    const primary = op.action === "merge" && op.target === row.id;
    const { plan = {}, ...data }: Changes = op.action === "edit" ? op.changes : {};
    const mergedInto = op.action === "merge" && !primary ? op.target : plan.archived === false ? null : undefined;
    const meta = { ...plan, mergedInto, archived: mergedInto ? true : plan.archived,
      email: previous?.email || /^\[email\]/i.test(row.subject) };
    const due = data.dueDate === undefined ? row.dueDate?.toISOString().slice(0, 10) : data.dueDate;
    const start = data.startDate === undefined ? row.startDate?.toISOString().slice(0, 10) : data.startDate;
    if (start && due && start > due && ("dueDate" in data || "startDate" in data)) throw new Invalid("Start must precede deadline");
    const repeat = plan.repeat === undefined ? previous?.repeat : plan.repeat;
    if (repeat && !due) throw new Invalid("Repeating tickets need a due date");
    const catalog = toIssueView(row).allowedStatuses;
    if (data.statusName === "Closed" && data.doneRatio === 100 && catalog.length && !catalog.some(item => item.name === "Closed")) {
      data.statusName = catalog.find(item => isDoneStatus(item.name))?.name ?? "Closed";
    }
    const status = data.statusName;
    const statusId = status === row.statusName ? row.statusId : status
      ? catalog.find(item => item.name === status)?.id ?? (catalog.length ? 0 : statuses.indexOf(status) + 1)
      : undefined;
    if (status && !statusId) throw new Invalid("Status unavailable for L-" + row.localIssueNumber);

    let nextId: string | undefined;
    if (status && isDoneStatus(status) && !isDoneStatus(row.statusName) && repeat && due && !previous?.nextId && !plan.archived) {
      const next = await createTicket(tx, userId, {
        subject: data.subject ?? row.subject, description: data.description === undefined ? row.description : data.description,
        tracker: data.tracker ?? row.tracker ?? "Task", priority: data.priority ?? row.priority ?? "Normal",
        estimatedHours: data.estimatedHours === undefined ? row.estimatedHours : data.estimatedHours,
        dueDate: nextDate(due, repeat), startDate: start ? nextDate(start, repeat) : null,
        plan: { repeat: planSchema.shape.repeat.parse(repeat), tags: plan.tags ?? previous?.tags,
          parentId: plan.parentId === undefined ? previous?.parentId : plan.parentId },
      });
      nextId = next.id;
    }
    const journal = await tx.issueJournal.aggregate({ where: { issueId: row.id }, _max: { redmineJournalId: true } });
    const note = op.action === "merge"
      ? primary ? "Merged " + rows.filter(r => r.id !== row.id).map(r => "L-" + r.localIssueNumber).join(", ") : "Merged into L-" + rows.find(r => r.id === op.target)?.localIssueNumber
      : "Updated " + [...Object.keys(data), ...Object.keys(plan), ...(file ? ["attachment"] : [])].join(", ");
    await tx.issue.update({
      where: { id: row.id, userId, source: "local", redmineIssueId: null, updatedAt: row.updatedAt },
      data: {
        ...data, statusId, priorityId: data.priority && data.priority !== row.priority ? null : undefined,
        startDate: asDate(data.startDate), dueDate: asDate(data.dueDate), updatedOnRemote: new Date(),
        lastActivityAt: new Date(), lastActivityType: "local_update",
        personalPlan: { upsert: { create: { ...meta, nextId }, update: { ...meta, nextId } } },
        personalFiles: file ? { create: { filename: file.name, content: new Uint8Array(await file.arrayBuffer()) } } : undefined,
        journals: { create: { redmineJournalId: (journal._max.redmineJournalId ?? 0) + 1, notes: note, createdOnRemote: new Date() } },
      },
    });
  }
  return { count: rows.length };
}

export async function POST(request: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return jsonError("Unauthorized", 401);
  if (isRateLimited({ key: "personal:" + userId, max: 90, windowMs: 60000 }).limited) return jsonError("Try again shortly", 429);
  try {
    const multipart = request.headers.get("content-type")?.startsWith("multipart/form-data");
    const form = multipart ? await request.formData() : null;
    const file = form?.get("file");
    if (file && (!(file instanceof File) || file.size > 5 * 1024 * 1024 || !file.name.trim())) return jsonError("Invalid file or over 5 MB");
    const parsed = command.safeParse(form ? JSON.parse(String(form.get("command"))) : await request.json());
    if (!parsed.success) return jsonError("Check the selected tickets and field values");
    const result = await prisma.$transaction(tx => apply(tx, userId, parsed.data, file instanceof File ? file : undefined),
      { isolationLevel: "Serializable", timeout: 20000 });
    trackSuccess({ event: "personal.saved", metricName: "personal_saved", data: { action: parsed.data.action } });
    return Response.json(result);
  } catch (error) {
    if (error instanceof SyntaxError) return jsonError("Invalid request body");
    if (error instanceof Invalid) return jsonError(error.message);
    if (error && typeof error === "object" && "code" in error && ["P2002", "P2025", "P2034"].includes(String(error.code))) {
      return jsonError("Tickets changed. Refresh and try again.", 409);
    }
    trackFailure({ event: "personal.failed", metricName: "personal_failed", error });
    return jsonError("Unable to save tickets", 500);
  }
}

export async function GET(request: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return jsonError("Unauthorized", 401);
  const key = new URL(request.url).searchParams.get("file");
  if (!key) return jsonError("Missing file");
  const file = await prisma.personalFile.findFirst({ where: { id: key, issue: { userId, source: "local", redmineIssueId: null } } });
  if (!file) return jsonError("File not found", 404);
  return new Response(file.content, { headers: {
    "Content-Type": "application/octet-stream", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
    "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(file.filename),
  } });
}
