import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ReportsPage from "@/app/reports/page";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("drills into the exact queue, links local issues, and searches the full activity window", async () => {
  const issue = { id: "local-key", number: null, localNumber: 7, subject: "Fix login", open: true, overdue: true,
    project: "Ops", assignee: "Unassigned", status: "New", priority: "High", updated: "2026-01-01", age: 90, due: "2026-01-05" };
  const data = {
    userId: "me", today: "2026-03-01", period: { start: "2026-02-28", end: "2026-03-01", hours: 0, updates: 0, entries: 0 },
    issues: [issue, { ...issue, id: "remote", number: 18, subject: "Completed work", open: false, overdue: false }],
    entries: [{ id: "time", date: "2026-03-01", hours: 2, author: null, issueId: "local-key", activity: "Review", source: "WakaTime", notes: "" }],
    journals: [{ id: "journal", issueId: "remote", date: "2026-02-28", at: "2026-02-28T12:00:00Z", kind: "Comment", notes: "Approved" }],
  };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => data }));
  render(<ReportsPage />);
  fireEvent.click(await screen.findByRole("button", { name: /^Overdue / }));
  const queue = screen.getByRole("table");
  expect(within(queue).getByRole("link").getAttribute("href")).toBe("/issues/local-key");
  expect(within(queue).queryByText(/Completed work/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Time & effort" }));
  fireEvent.click(screen.getByRole("button", { name: /^WakaTime / }));
  expect(within(screen.getByRole("table")).getAllByRole("link")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Activity" }));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "approved" } });
  expect(screen.getByRole("link").getAttribute("href")).toBe("/issues/18");
});

it("keeps every status accessible, sorts delivery rows, and isolates backlog history from filters", async () => {
  const issues = Array.from({ length: 9 }, (_, index) => ({
    id: String(index), number: index + 1, subject: "Task " + index, project: "Ops", open: true,
    status: "Stage " + index, assignee: "Sam", priority: "Normal", age: 3, deadline: "No due date",
    progress: "Not recorded", updated: "2026-03-01", due: null,
  }));
  const data = { userId: "sort-user", today: "2026-03-04", period: { start: "2026-03-01", end: "2026-03-04",
    hours: 0, entries: 0, updates: 0 }, issues, entries: [], journals: [] };
  const fetchReport = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => data })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ...data, issues: issues.slice(0, 1) }) });
  vi.stubGlobal("fetch", fetchReport);
  render(<ReportsPage />);
  fireEvent.click(await screen.findByText("Show all 9"));
  fireEvent.click(screen.getByText("Stage 8", { selector: "span" }));
  expect(within(screen.getByRole("table")).getAllByRole("link")).toHaveLength(1);
  fireEvent.click(screen.getByText("Delivery"));
  fireEvent.click(screen.getByRole("button", { name: "Issue" }));
  fireEvent.click(screen.getByRole("button", { name: "Issue ↑" }));
  expect(within(screen.getByRole("table")).getAllByRole("link")[0].getAttribute("href")).toBe("/issues/9");
  fireEvent.click(screen.getByText("Overview"));
  fireEvent.change(screen.getByLabelText("Redmine issue ID"), { target: { value: "1" } });
  fireEvent.click(screen.getByText("Apply"));
  await screen.findByText("1 open · 100%");
  expect(fetchReport.mock.calls[1][0]).toContain("issueId=1");
  expect(localStorage.getItem("reports:backlog:sort-user")).toBe("2026-03-04=9");
});

it("finds a mixed journal under either activity filter without duplicating it", async () => {
  const data = { issues: [{ id: "i", subject: "Example", project: "Ops", assignee: "Sam", status: "Closed", open: false }],
    period: { start: "2026-03-02", end: "2026-03-02", hours: 0 }, entries: [],
    journals: [{ id: "j", issueId: "i", kind: "Comment + Change", hasComment: true, hasChange: true, notes: "Reviewed", date: "2026-03-02" }] };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => data }));
  render(<ReportsPage />);
  fireEvent.click(await screen.findByText("Activity"));
  for (const filter of ["All", "Comment", "Change"]) {
    fireEvent.change(screen.getByLabelText("Activity type"), { target: { value: filter } });
    expect(screen.getAllByText("Reviewed")).toHaveLength(1);
  }
});

function queueReport(activityError?: string) {
  const issues = ["Zulu", "Immediate", "Alpha", "Low"].map((priority, index) => ({
    id: String(index), number: index + 1, subject: "Task " + index, project: "Ops", open: true,
    status: "New", assignee: "Sam", priority, updated: "2026-03-01", estimated: 0.3,
    spent: index === 1 ? 0.31 : 0.1 + 0.2,
  }));
  const data = { activityError, userId: "test", today: "2026-03-31", issues, journals: [], entries: [],
    period: { start: "2026-01-01", end: "2026-03-31", hours: 0, updates: 0, entries: 0 } };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => data }));
  render(<ReportsPage />);
}

it("highlights only real overruns in the queue and both estimate views", async () => {
  queueReport();
  const table = await screen.findByRole("table");
  expect(new URL(String(vi.mocked(fetch).mock.calls[0][0]), "http://localhost").searchParams.get("timeZone"))
    .toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  expect(within(table).getAllByText("0.3h", { selector: "td" })).toHaveLength(7);
  expect(table.querySelectorAll("td.rq-risk")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /^Over estimate 1 / }));
  expect(within(screen.getByRole("table")).getAllByRole("link")).toHaveLength(1);
  fireEvent.click(screen.getByText("Time & effort"));
  expect(screen.getByText("1 over estimate")).toBeTruthy();
});

it("sorts custom priority names after known priorities and reverses consistently", async () => {
  queueReport();
  const table = await screen.findByRole("table");
  const order = () => within(table).getAllByRole("row").slice(1).map(row => row.children[4].textContent);
  fireEvent.click(within(table).getByText("Priority"));
  expect(order()).toEqual(["Immediate", "Low", "Alpha", "Zulu"]);
  fireEvent.click(within(table).getByText("Priority ↑"));
  expect(order()).toEqual(["Zulu", "Alpha", "Low", "Immediate"]);
});

it("keeps both endpoint labels in the scrolling daily chart with their bars", async () => {
  queueReport();
  fireEvent.click(await screen.findByText("Time & effort"));
  const plot = screen.getByRole("button", { name: "2026-01-01 · 0h" }).closest(".rq-plot")!;
  expect(plot.querySelector(".rq-axis")?.textContent).toContain("2026-03-31");
  const scroll = plot.querySelector(".rq-chart-scroll")!;
  expect(scroll.querySelectorAll("button")).toHaveLength(90);
  expect(scroll.querySelector(".rq-axis")?.firstElementChild?.textContent).toBe("2026-01-01");
  expect(scroll.querySelector(".rq-axis")?.lastElementChild?.textContent).toBe("2026-03-31");
});

it("preserves explicit dates and a numeric preset when custom is selected", async () => {
  queueReport();
  const window = await screen.findByLabelText("Activity window");
  fireEvent.change(window, { target: { value: "14" } });
  fireEvent.change(screen.getByLabelText("Activity from"), { target: { value: "2026-01-01" } });
  fireEvent.change(window, { target: { value: "custom" } });
  fireEvent.click(screen.getByText("Apply"));
  await screen.findByRole("table");
  const params = new URL(String(vi.mocked(fetch).mock.calls[1][0]), "http://localhost").searchParams;
  expect(params.get("days")).toBe("14");
  expect(params.get("from")).toBe("2026-01-01");
});

it("retains the last report when a draft date range fails validation", async () => {
  queueReport();
  const table = await screen.findByRole("table");
  fireEvent.change(screen.getByLabelText("Activity from"), { target: { value: "2026-03-02" } });
  fireEvent.change(screen.getByLabelText("Activity to"), { target: { value: "2026-03-01" } });
  fireEvent.click(screen.getByText("Apply"));
  expect(screen.getByRole("alert").textContent).toMatch(/invalid/i);
  expect(screen.getByRole("table")).toBe(table);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("keeps the backlog, delivery and estimates available during activity overflow", async () => {
  queueReport("Choose a shorter period.");
  await screen.findByRole("table");
  expect(screen.getByText("Choose a shorter period.")).toBeTruthy();
  expect(screen.queryByText("Logged hours")).toBeNull();
  fireEvent.click(screen.getByText("Delivery"));
  expect(screen.getByText("Open by project")).toBeTruthy();
  fireEvent.click(screen.getByText("Time & effort"));
  expect(screen.getByText("1 over estimate")).toBeTruthy();
  expect(screen.queryByText("Daily hours")).toBeNull();
  fireEvent.click(screen.getByText("Activity"));
  expect(screen.getByText("Choose a shorter period.")).toBeTruthy();
  expect(screen.queryByText("No matching activity.")).toBeNull();
});
