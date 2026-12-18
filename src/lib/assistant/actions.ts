import type { RedmineClient } from "@/src/lib/redmine";
import { toolDefinitions, type ToolCall } from "@/src/lib/ai-tools";
import { parseIssueRef } from "@/src/lib/ai-tools/issue-ref";
import { handleGetIssue } from "@/src/lib/ai-tools/read-handlers";
import { prisma } from "@/src/lib/db";
import { redmineCatalogScope } from "@/src/lib/redmine-scope";
import type { Action, Source } from "./history";

export function ticketSource(issue: Record<string, unknown>): Source {
  const label = issue.issueId ? "#" + issue.issueId : String(issue.ref);
  return { label, href: issue.issueId || issue.localIssueId ? "/issues/" + (issue.issueId ?? issue.localIssueId) : undefined,
    description: [issue.subject, issue.status, issue.priority, issue.assignedTo, issue.project].filter(Boolean).join(" · ") };
}

export async function preview(call: ToolCall, client: RedmineClient, userId: string): Promise<Action> {
  const schema = toolDefinitions.find(t => t.function.name === call.name)?.function.parameters;
  // Models often send absent optional arguments as null and numbers as strings; normalise before checking types.
  const args = Object.fromEntries(Object.entries(call.arguments).filter(([, value]) => value != null).map(([key, value]) =>
    [key, schema?.properties[key]?.type === "number" && typeof value === "string" && value.trim() && Number.isFinite(Number(value))
      ? Number(value) : value]));
  if (!schema || schema.required.some(key => args[key] == null)) throw new Error("Missing arguments");
  for (const [key, value] of Object.entries(args)) {
    if (key === "issue_id") continue;
    if (typeof value !== schema.properties[key]?.type) throw new Error("Invalid argument");
    if (key === "spent_on" || key === "due_date") {
      const date = String(value);
      if (new Date(date).toISOString().slice(0, 10) !== date) throw new Error("Invalid date");
    }
  }
  const ref = parseIssueRef(args.issue_id);
  const issue = await handleGetIssue(args, client, userId);
  const ticket = ticketSource(issue);
  const changes: Action["changes"] = [];
  const localIssueId = "localIssueId" in issue ? issue.localIssueId : undefined;
  if (ref.kind === "local" && !localIssueId) throw new Error("Local ticket unavailable");
  if (call.name === "update_status" || call.name === "close_issue") {
    const local = ref.kind === "local";
    const statuses = local ? await prisma.statusCatalog.findMany({ where: { scope: redmineCatalogScope(userId, client.baseUrl) } })
      : (await client.getIssueStatuses()).map(s => ({ ...s, isClosed: s.is_closed }));
    const status = call.name === "update_status" ? statuses.find(s => s.id === Number(args.status_id))
      : (local && statuses.find(s => s.name.toLowerCase() === "closed")) || statuses.find(s => s.isClosed || s.name.toLowerCase() === "closed");
    if (!status) throw new Error("Unknown status");
    changes.push({ field: "Status", before: String(issue.status ?? "—"), after: status.name });
  }
  if (call.name === "log_time") {
    args.spent_on ??= new Date().toISOString().slice(0, 10);
    const activity = ref.kind === "local" ? "Development" :
      (await client.getTimeEntryActivities()).find(a => a.id === Number(args.activity_id))?.name;
    if (!activity || !(Number(args.hours) > 0) || Number(args.hours) > 24) throw new Error("Invalid time entry");
    changes.push({ field: activity, after: args.hours + "h · " + args.spent_on });
  }
  if (args.done_ratio != null) {
    if (typeof args.done_ratio !== "number" || args.done_ratio < 0 || args.done_ratio > 100) throw new Error("Invalid progress");
    changes.push({ field: "Progress", before: String(issue.doneRatio ?? 0) + "%", after: args.done_ratio + "%" });
  }
  if (args.due_date) changes.push({ field: "Due date", before: String(issue.dueDate ?? "—"), after: String(args.due_date) });
  if (args.estimated_hours != null) changes.push({ field: "Estimate", before: String(issue.estimatedHours ?? "—"), after: args.estimated_hours + "h" });
  for (const field of ["comment", "note"]) {
    if (typeof args[field] === "string") changes.push({ field, after: args[field] });
  }
  if (!changes.length) throw new Error("Empty proposal");
  return { ...call, arguments: args, changes, ticket, localIssueId };
}
