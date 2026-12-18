import { z } from "zod";
import { priorities, trackers, views } from "./personal-ticket-options";

export const connectSchema = z.object({
  baseUrl: z.string().url(),
  apiKey: z.string().min(8),
});

export const statusUpdateSchema = z.object({
  statusId: z.number().int().positive(),
  note: z.string().trim().max(5000).optional(),
});

export const commentSchema = z.object({
  comment: z.string().trim().min(1).max(10000),
});

export const timeLogSchema = z.object({
  hours: z.number().positive().max(24),
  activityId: z.number().int().positive(),
  comment: z.string().trim().max(255).optional(),
  spentOn: z.string().date().optional(),
});

export const bulkStatusUpdateSchema = z.object({
  issueIds: z.array(z.number().int().positive()).min(1).max(50),
  statusId: z.number().int().positive(),
  note: z.string().trim().max(5000).optional(),
});

export const bulkIssueUpdateSchema = z
  .object({
    issueIds: z.array(z.number().int().positive()).min(1).max(50),
    priorityId: z.number().int().positive().optional(),
    assignedToId: z.number().int().nonnegative().optional(),
    doneRatio: z.number().int().min(0).max(100).optional(),
    note: z.string().trim().max(5000).optional(),
  })
  .refine(
    (data) => data.priorityId !== undefined || data.assignedToId !== undefined || data.doneRatio !== undefined,
    { message: "At least one field (priorityId, assignedToId, doneRatio) is required" },
  );

export const issueQuerySchema = z.object({
  status: z.string().optional(),
  priority: z.string().optional(),
  project: z.string().optional(),
  search: z.string().optional(),
  searchMode: z.enum(["local", "remote", "hybrid"]).default("local"),
  scope: z.enum(["issues", "all"]).default("issues"),
  source: z.enum(["all", "redmine", "local"]).default("all"),
  openOnly: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .optional()
    .transform((value) => (typeof value === "string" ? value === "true" : value)),
  favoritedOnly: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .optional()
    .default(false)
    .transform((value) => (typeof value === "string" ? value === "true" : value ?? false)),
  sort: z.enum(["updated_desc", "updated_asc", "priority", "due_date"]).default("updated_desc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(1000).default(25),
});

export const githubLinkCreateSchema = z
  .object({
    repositoryFullName: z
      .string()
      .trim()
      .min(3)
      .max(120)
      .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "Repository must look like owner/repo"),
    githubIssueNumber: z.number().int().positive().optional(),
    githubPrNumber: z.number().int().positive().optional(),
    url: z.string().trim().url().optional(),
    title: z.string().trim().max(200).optional(),
  })
  .refine(
    (value) => !(value.githubIssueNumber && value.githubPrNumber),
    "Provide either githubIssueNumber or githubPrNumber, not both",
  );

export const githubLinkDeleteSchema = z.object({
  linkId: z.string().trim().min(1),
});

export const relationCreateSchema = z.object({
  issueToId: z.number().int().positive(),
  relationType: z.enum([
    "relates",
    "duplicates",
    "duplicated",
    "blocks",
    "blocked",
    "precedes",
    "follows",
    "copied_to",
    "copied_from",
  ]),
  delay: z.number().int().min(0).max(3650).optional(),
});

export const issueAttachmentCreateSchema = z.object({
  description: z.string().trim().max(255).optional(),
});

export const timeEntryQuerySchema = z.object({
  issueId: z.coerce.number().int().positive().optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  user: z.enum(["me"]).default("me"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(1000).default(25),
});

export const timeEntryUpdateSchema = z.object({
  hours: z.number().positive().max(24).optional(),
  activityId: z.number().int().positive().optional(),
  comment: z.string().trim().max(255).optional(),
  spentOn: z.string().date().optional(),
}).refine((v) => v.hours !== undefined || v.activityId !== undefined || v.comment !== undefined || v.spentOn !== undefined, {
  message: "At least one field must be provided",
});

export const personalTimeZoneSchema = z.string().max(100).refine(zone => {
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
});
const text = z.string().max(500);
export const personalQuerySchema = z.union([
  z.object({ ticket: text, timeZone: personalTimeZoneSchema }),
  z.object({ parents: text }),
  z.object({
    rowsOnly: z.boolean().optional(),
    offsets: z.array(z.number().int().nonnegative()).length(3).optional(),
    monthOffset: z.number().int().min(-1200).max(1200).optional(),
    layout: z.enum(["List", "Kanban", "Calendar"]).optional(),
    today: z.string().date(), timeZone: personalTimeZoneSchema, page: z.number().int().positive(), pageSize: z.number().int().min(1).max(100),
    filters: z.object({
      view: z.enum(views), search: text, status: text, tracker: text, priority: text, source: text,
      tag: text, due: text, sort: text, group: z.boolean(),
    }),
  }),
]);

const id = z.string().min(1).max(128);
const date = z.string().date().nullable();
export const personalPlanSchema = z.object({
  tags: z.string().max(500), pinned: z.boolean(), archived: z.boolean(), triaged: z.boolean(),
  snooze: date, reminder: date, parentId: id.nullable(),
  repeat: z.enum(["daily", "weekly", "monthly"]).nullable(),
}).partial().strict();
const fields = z.object({
  subject: z.string().trim().min(1).max(500), description: z.string().max(100000).nullable(),
  priority: z.string().min(1).max(80), tracker: z.string().min(1).max(80),
  statusName: z.string().min(1).max(80), doneRatio: z.number().int().min(0).max(100),
  estimatedHours: z.number().min(0).max(100000).nullable(), startDate: date, dueDate: date,
  plan: personalPlanSchema,
}).partial().strict();
const ids = z.array(id).min(1).max(100);
const versions = z.record(id, z.string().datetime());
export const personalCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), changes: fields.extend({ subject: z.string().trim().min(1).max(500) }) }),
  z.object({ action: z.literal("edit"), versions, ids, changes: fields }),
  z.object({ action: z.literal("merge"), versions, ids: ids.min(2), target: id }),
  z.object({ action: z.literal("delete"), versions, ids }),
]);
export type PersonalChanges = z.infer<typeof fields>;
export type PersonalCommand = z.infer<typeof personalCommandSchema>;

export const personalProposalSchema = z.object({
  summary: z.string().max(5000),
  subject: z.string().min(1).max(500).optional(),
  tracker: z.enum(trackers).optional(),
  priority: z.enum(priorities).optional(),
  subtasks: z.array(z.string().min(1).max(500)).max(10).optional(),
});

export const personalAssistantSchema = z.object({ ids: z.array(z.string()).min(1).max(50), daily: z.boolean() });

// Converge Assistant. Only the latest user turn is read; earlier turns come from the saved thread.
const assistantTurnSchema = z.object({
  role: z.literal("user"),
  content: z.string().max(12000).refine(content => content.trim().length > 0),
});
export const assistantQuestionSchema = z.object({
  thread: z.string().max(64).nullish(),
  regenerate: z.boolean().optional(),
  messages: z.array(z.unknown()).min(1).refine(messages => assistantTurnSchema.safeParse(messages.at(-1)).success),
});
// Only the decision crosses the trust boundary, so extra keys such as client-supplied tool calls are rejected.
export const assistantDecisionSchema = z.object({
  id: z.string().min(1).max(64),
  decision: z.enum(["confirm", "cancel"]),
}).strict();
