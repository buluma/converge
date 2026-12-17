import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@/src/components/I18nProvider";
import { ToastProvider } from "@/src/components/ToastProvider";
import Home from "@/app/page";

vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: vi.fn() }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function renderDashboard() {
  const items = Array.from({ length: 24 }, (_, i) => ({
    id: "ticket-" + i, redmineIssueId: i + 100, statusName: i ? "New" : "Resolved",
    statusId: i ? 1 : 2, subject: "Review deployment " + i, doneRatio: 20,
    priority: "Urgent", assignedToName: "Alex Smith", projectName: "Operations",
    updatedAt: new Date().toISOString(), updatedOnRemote: new Date().toISOString(),
    journals: [], timeEntries: [], githubLinks: [], attachments: [], relations: [],
  }));
  const local = { ...items[0], id: "local-key", redmineIssueId: null, localIssueNumber: 7, subject: "Local ticket" };
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith("/api/session")) return Response.json({ user: { id: "demo" } });
    if (url.startsWith("/api/issues?")) return Response.json({ items, total: 556, filters: {
      statuses: [{ id: 1, name: "New" }, { id: 2, name: "Resolved" }], priorities: ["Urgent"],
    } });
    if (url.startsWith("/api/search?")) return Response.json({ results: [local], total: 1 });
    if (url === "/api/issues/local-key") return Response.json({ issue: local });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<I18nProvider><ToastProvider><Home /></ToastProvider></I18nProvider>);
  return { fetchMock };
}

it("filters the queue from metrics and commands, then opens a local full-text result", async () => {
  const { fetchMock } = renderDashboard();
  const queue = within(await screen.findByRole("table"));
  await queue.findByText("Review deployment 0");
  fireEvent.click(screen.getByRole("button", { name: /Completed\s*1/ }));
  expect(queue.queryByText("Review deployment 1")).toBeNull();
  expect(queue.getByText("Review deployment 0")).toBeInTheDocument();
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  const commands = within(screen.getByRole("dialog", { name: "Commands" }));
  fireEvent.click(commands.getByText("Reset filters"));
  expect(queue.getByText("Review deployment 1")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Search Source"), { target: { value: "fts" } });
  fireEvent.change(screen.getByLabelText("Full-text issue search"), { target: { value: "Local" } });
  fireEvent.click(await screen.findByText("Local ticket"));
  expect(await screen.findByRole("heading", { name: "Local ticket" })).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => url.includes("searchMode=fts"))).toBe(false);
});

it("reopens a collapsed queue when a command changes the filters", async () => {
  renderDashboard();
  await within(await screen.findByRole("table")).findByText("Review deployment 0");
  fireEvent.click(screen.getByRole("button", { name: "Collapse" }));
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  fireEvent.click(within(screen.getByRole("dialog", { name: "Commands" })).getByText("Needs attention"));
  expect(screen.getByRole("table")).toBeInTheDocument();
});

it("applies a session preset without clearing the filters it does not store", async () => {
  renderDashboard();
  await within(await screen.findByRole("table")).findByText("Review deployment 0");
  const sort = screen.getByLabelText("Sort") as HTMLSelectElement;
  fireEvent.change(sort, { target: { value: "priority" } });
  fireEvent.click(screen.getByRole("button", { name: "Save for session" }));
  fireEvent.change(screen.getByLabelText("Preset name"), { target: { value: "Urgent" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const presets = screen.getByLabelText("Session presets") as HTMLSelectElement;
  fireEvent.change(presets, { target: { value: within(presets).getByText("Urgent").getAttribute("value") } });
  expect(sort.value).toBe("priority");
});
