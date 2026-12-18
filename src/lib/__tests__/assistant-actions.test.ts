import { beforeEach, expect, it, vi } from "vitest";
import type { RedmineClient } from "@/src/lib/redmine";

const getIssue = vi.hoisted(() => vi.fn());
vi.mock("@/src/lib/ai-tools/read-handlers", () => ({ handleGetIssue: getIssue }));
vi.mock("@/src/lib/db", () => ({ prisma: {} }));
import { preview } from "@/src/lib/assistant/actions";

const client = {
  baseUrl: "https://example.test",
  getIssueStatuses: async () => [{ id: 5, name: "Resolved", is_closed: false }],
  getTimeEntryActivities: async () => [{ id: 9, name: "Development" }],
} as unknown as RedmineClient;

beforeEach(() => {
  getIssue.mockResolvedValue({ issueId: 4521, subject: "Login", status: "New" });
});

it("drops null optional arguments and coerces numeric strings before previewing", async () => {
  const action = await preview({ id: "c", name: "update_status", arguments: { issue_id: "4521", status_id: "5", note: null } }, client, "me");
  expect(action.arguments).toEqual({ issue_id: "4521", status_id: 5 });
  expect(action.changes).toEqual([{ field: "Status", before: "New", after: "Resolved" }]);
});

it("accepts hours sent as a string", async () => {
  const action = await preview({ id: "t", name: "log_time", arguments: { issue_id: "4521", hours: "1.5", activity_id: 9, spent_on: "2026-12-17" } }, client, "me");
  expect(action.arguments.hours).toBe(1.5);
  expect(action.changes).toEqual([{ field: "Development", after: "1.5h · 2026-12-17" }]);
});

it("still rejects arguments that are not numbers", async () => {
  await expect(preview({ id: "c", name: "update_status", arguments: { issue_id: "4521", status_id: "five" } }, client, "me")).rejects.toThrow("Invalid argument");
  await expect(preview({ id: "c", name: "update_status", arguments: { issue_id: "4521", status_id: null } }, client, "me")).rejects.toThrow("Missing arguments");
});
