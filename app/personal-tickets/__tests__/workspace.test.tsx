import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@/src/components/I18nProvider";
import { PersonalTicketsView } from "@/app/heimdall/personal-tickets-view";
import { useTicketPage } from "../use-ticket-page";
import { ticketPage, type PageRequest } from "../pages";
import { defaults, type Ticket } from "../tickets";
import { readTickets } from "../read";

// Page reads that rebuild the overview rather than reuse it.
const overviewReads = () => vi.mocked(readTickets).mock.calls
  .map(([input]) => input as object).filter((input): input is PageRequest => "filters" in input && !(input as PageRequest).rowsOnly);

const refresh = vi.fn();
let mountedRows: Ticket[];
vi.mock("../read", () => ({
  readTickets: vi.fn(async (input: PageRequest | { ticket: string } | { parents: string }) => {
    if ("parents" in input) return rows.slice(0, 20);
    if ("ticket" in input) return { ticket: rows.find(row => row.id === input.ticket), related: [] };
    return ticketPage(mountedRows, input);
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/src/components/ToastProvider", () => ({ useToast: () => ({ success: vi.fn() }) }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

const rows: Ticket[] = Array.from({ length: 105 }, (_, i) => ({
  id: "ticket-" + i, localIssueNumber: 210 - i, redmineIssueId: i === 0 ? 42 : null,
  subject: i % 2 ? "[Email] Re: Review the weekly deployment and verify the network" : "Weekly support " + i,
  description: "From: Alex Smith\nFollow up " + i, priority: i % 2 ? "Urgent" : "Normal",
  tracker: "Task", statusName: "New", options: ["New", "Resolved", "Closed"], createdAt: "2026-12-17T10:00:00Z", updatedAt: "2026-12-17T10:00:00Z",
  authorName: null, startDate: null, dueDate: i % 2 || i === 104 ? null : "2026-12-18", doneRatio: 0,
  estimatedHours: null, personalFiles: [], plan: {},
}));

function mount(userId: string) {
  mountedRows = ["search", "bulk"].includes(userId) ? rows : rows.slice(0, 3);
  const initial = ticketPage(mountedRows, { filters: defaults, today: "2026-12-17", timeZone: "UTC", page: 1, pageSize: 20 });
  return render(<I18nProvider><main className="dashboard queue-dashboard personal">
    <PersonalTicketsView initial={initial} userId={userId} initialNow={Date.now()} />
  </main></I18nProvider>);
}

it("searches beyond the first hundred records and shares filters across layouts", async () => {
  mount("search");
  expect(screen.getByLabelText("Select L-210")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Search tickets"), { target: { value: "follow up 104" } });
  expect(await screen.findByText("Weekly support 104")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Layout"), { target: { value: "Kanban" } });
  expect(screen.getByText("Weekly support 104")).toBeInTheDocument();
  expect(screen.queryByText("Weekly support 0")).toBeNull();
  fireEvent.change(screen.getByLabelText("Layout"), { target: { value: "Calendar" } });
  expect(screen.getByText("Unscheduled (1)")).toBeInTheDocument();
});

it("keeps selection scoped to visible local tickets and confirms destructive actions", () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("confirm", vi.fn(() => false));
  mount("bulk");
  fireEvent.click(screen.getByLabelText("Select local tickets on page"));
  expect(screen.getByText("19 selected")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Bulk action"), { target: { value: "Delete" } });
  fireEvent.click(screen.getByText("Apply"));
  expect(confirm).toHaveBeenCalledOnce();
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Inbox"));
  expect(screen.queryByLabelText("Bulk action")).toBeNull();
});

it("sends local creation through the drawer and refreshes after success", async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ localIssueNumber: 211 }));
  vi.stubGlobal("fetch", fetcher);
  mount("create");
  fireEvent.click(screen.getByText("+ New ticket"));
  fireEvent.change(screen.getByLabelText("Subject", { selector: "input" }), { target: { value: "Check backups" } });
  fireEvent.click(screen.getByText("Create ticket"));
  await waitFor(() => expect(overviewReads()).toHaveLength(1));
  expect(refresh).not.toHaveBeenCalled();
  const form = fetcher.mock.calls[0][1].body as FormData;
  expect(JSON.parse(String(form.get("command")))).toMatchObject({ action: "create", changes: { subject: "Check backups", priority: "Normal" } });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("only sends changed fields when editing an imported ticket", async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ issue: { journals: [], timeEntries: [] } }));
  vi.stubGlobal("fetch", fetcher);
  mount("edit");
  fireEvent.click(screen.getAllByText("Re: Review the weekly deployment and verify the network")[0]);
  await screen.findByText("No changes yet.");
  fireEvent.change(screen.getByLabelText("Tags"), { target: { value: "urgent" } });
  fireEvent.click(screen.getByText("Save changes"));
  await waitFor(() => expect(overviewReads()).toHaveLength(1));
  const form = fetcher.mock.calls[1][1].body as FormData;
  expect(JSON.parse(String(form.get("command"))).versions).toEqual({ "ticket-1": rows[1].updatedAt });
  expect(JSON.parse(String(form.get("command"))).changes).toEqual({ plan: { tags: "urgent" } });
});

it("can expand filters and return to a saved search", () => {
  mount("views");
  fireEvent.click(screen.getByText("Filters"));
  expect(screen.getByText("Filters")).toHaveAttribute("aria-expanded", "true");
  fireEvent.change(screen.getByLabelText("Search tickets"), { target: { value: "support 104" } });
  fireEvent.click(screen.getByText("Views & columns"));
  fireEvent.change(screen.getByLabelText("View name"), { target: { value: "Support" } });
  fireEvent.click(screen.getByText("Save view"));
  fireEvent.click(screen.getByText("Reset"));
  fireEvent.click(screen.getByRole("button", { name: "Support" }));
  expect(screen.getByLabelText("Search tickets")).toHaveValue("support 104");
});

it("starts a clean child draft and confirms before abandoning edits", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ issue: { journals: [], timeEntries: [] } })));
  vi.stubGlobal("confirm", vi.fn(() => false));
  mount("child");
  fireEvent.click(screen.getByText("Weekly support 2"));
  await screen.findByText("No changes yet.");
  fireEvent.click(screen.getByText("+ Subtask"));
  expect(screen.getByLabelText("Subject", { selector: "input" })).toHaveValue("");
  expect(screen.getByLabelText("Parent ticket")).toHaveValue("ticket-2");
  expect(screen.getByLabelText("Description · Markdown")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Subject", { selector: "input" }), { target: { value: "Keep me" } });
  fireEvent.keyDown(document, { key: "Escape" });
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.getByDisplayValue("Keep me")).toBeInTheDocument();
});

it("prevents a second inline edit during a save", () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  mount("busy");
  fireEvent.change(screen.getByLabelText("Priority L-209"), { target: { value: "Low" } });
  expect(screen.getByLabelText("Status L-208")).toBeDisabled();
  expect(screen.getByLabelText("Complete L-208")).toBeDisabled();
});

it("opens the AI subtask title and keeps the parent description out of the draft", async () => {
  vi.stubGlobal("confirm", vi.fn(() => true));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(
    url.endsWith("assistant") ? { summary: "Next step", subtasks: ["Inspect logs"] } : { issue: { journals: [], timeEntries: [] } }
  )));
  mount("ai-child");
  fireEvent.click(screen.getByText("Weekly support 2"));
  await screen.findByText("No changes yet.");
  fireEvent.click(screen.getByText("Ask AI"));
  fireEvent.click(await screen.findByText("Draft subtask · Inspect logs"));
  expect(screen.getByLabelText("Subject", { selector: "input" })).toHaveValue("Inspect logs");
  expect(screen.getByLabelText("Description · Markdown")).toHaveValue("");
  expect(screen.getByLabelText("Parent ticket")).toHaveValue("ticket-2");
});

it("closes unchanged drafts without writing activity", async () => {
  const fetcher = vi.fn(async () => Response.json({ issue: { journals: [], timeEntries: [] } }));
  vi.stubGlobal("fetch", fetcher);
  mount("noop");
  fireEvent.click(screen.getByText("Weekly support 2"));
  await screen.findByText("No changes yet.");
  fireEvent.click(screen.getByText("Save changes"));
  expect(fetcher).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("uses the refreshed row version when archiving a previously selected ticket", async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ count: 1 }));
  vi.stubGlobal("fetch", fetcher);
  const { rerender } = mount("refreshed");
  fireEvent.click(screen.getByLabelText("Select L-208"));

  const updatedAt = "2026-12-17T11:00:00.000Z";
  mountedRows = mountedRows.map(row => row.id === "ticket-2" ? { ...row, updatedAt, subject: "Refreshed ticket" } : row);
  const initial = ticketPage(mountedRows, { filters: defaults, today: "2026-12-17", timeZone: "UTC", page: 1, pageSize: 20 });
  rerender(<I18nProvider><main className="dashboard queue-dashboard personal">
    <PersonalTicketsView initial={initial} userId="refreshed" initialNow={Date.now() + 1} />
  </main></I18nProvider>);
  await screen.findByText("Refreshed ticket");
  const before = overviewReads().length;
  fireEvent.change(screen.getByLabelText("Bulk action"), { target: { value: "Archive" } });
  fireEvent.click(screen.getByText("Apply"));
  await waitFor(() => expect(overviewReads()).toHaveLength(before + 1));
  const form = fetcher.mock.calls[0][1].body as FormData;
  expect(JSON.parse(String(form.get("command"))).versions).toEqual({ "ticket-2": updatedAt });
});

it("uses the time entry version when archiving a previously selected ticket", async () => {
  const updatedAt = "2026-12-17T11:00:00.000Z";
  const fetcher = vi.fn(async (url: string, _init: RequestInit) => Response.json(
    url.endsWith("/time") ? { updatedAt } : { issue: { journals: [], timeEntries: [] } }
  ));
  vi.stubGlobal("fetch", fetcher);
  mount("timed");
  fireEvent.click(screen.getByLabelText("Select L-208"));
  fireEvent.click(screen.getByText("Weekly support 2"));
  await screen.findByText("No changes yet.");
  fireEvent.change(screen.getByLabelText("Hours"), { target: { value: "1" } });
  fireEvent.click(screen.getByText("Log time"));
  await waitFor(() => expect(overviewReads()).toHaveLength(1));
  fireEvent.click(screen.getByText("Close"));
  fireEvent.change(screen.getByLabelText("Bulk action"), { target: { value: "Archive" } });
  fireEvent.click(screen.getByText("Apply"));
  await waitFor(() => expect(overviewReads()).toHaveLength(2));
  expect(refresh).not.toHaveBeenCalled();
  const form = fetcher.mock.calls.find(([url]) => url.endsWith("/workspace"))![1].body as FormData;
  expect(JSON.parse(String(form.get("command"))).versions).toEqual({ "ticket-2": updatedAt });
});

it("prefers Closed over Resolved for row completion", async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ count: 1 }));
  vi.stubGlobal("fetch", fetcher);
  mount("complete");
  fireEvent.click(screen.getByLabelText("Complete L-208"));
  await waitFor(() => expect(overviewReads()).toHaveLength(1));
  const form = fetcher.mock.calls[0][1].body as FormData;
  expect(JSON.parse(String(form.get("command"))).changes.statusName).toBe("Closed");
});

it("reads the filtered page once after a save instead of refreshing the server render too", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ count: 1 })));
  mount("reload");
  const settled = () => waitFor(() => expect(document.querySelector(".pt-results")).toHaveAttribute("aria-busy", "false"));
  fireEvent.click(screen.getByRole("button", { name: "Inbox" }));
  await waitFor(() => expect(readTickets).toHaveBeenCalled());
  await settled();
  vi.mocked(readTickets).mockClear();
  fireEvent.click(screen.getByLabelText("Complete L-209"));
  await waitFor(() => expect(readTickets).toHaveBeenCalled());
  await settled();
  expect(vi.mocked(readTickets).mock.calls.map(([input]) => input)).toEqual([
    expect.objectContaining({ rowsOnly: false, filters: expect.objectContaining({ view: "Inbox" }) }),
  ]);
  expect(refresh).not.toHaveBeenCalled();
});

it("windows due dates with a week of padding across year boundaries", () => {
  const tickets = ["2026-12-24", "2026-12-25", "2027-01-15", "2027-02-07", "2027-02-08"]
    .map((dueDate, i) => ({ ...rows[i], dueDate }));
  const page = ticketPage(tickets, {
    layout: "Calendar", monthOffset: 1, filters: defaults, today: "2026-12-31", timeZone: "UTC", page: 1, pageSize: 20,
  });
  expect(page.rows.map(row => row.dueDate).sort()).toEqual(["2026-12-25", "2027-01-15", "2027-02-07"]);
});

it("retries the initial dashboard timeout and restores the overview", async () => {
  mountedRows = rows.slice(0, 3);
  const initial = ticketPage([], { filters: defaults, today: "2026-12-17", timeZone: "UTC", page: 1, pageSize: 20 });
  render(<I18nProvider><PersonalTicketsView initial={{ ...initial, timedOut: true }} userId="retry" initialNow={Date.now()} /></I18nProvider>);
  fireEvent.click(screen.getByText("Retry"));
  expect(await screen.findByText("Weekly support 2")).toBeInTheDocument();
});

it("loads a changed request after the initial dashboard timeout without waiting for Retry", async () => {
  mountedRows = rows.slice(0, 3);
  const request = { filters: defaults, today: "2026-12-17", timeZone: "UTC", layout: "List", page: 1, pageSize: 20 };
  const initial = { ...ticketPage([], request), timedOut: true };
  const { result, rerender } = renderHook(({ filters }) =>
    useTicketPage(initial, Date.parse("2026-12-17T12:00:00Z"), { ...request, filters }),
  { initialProps: { filters: defaults } });
  expect(result.current.failed).toBe(true);
  rerender({ filters: { ...defaults, view: "Open" } });
  expect(result.current.failed).toBe(false);
  await waitFor(() => expect(result.current.data.rows.map(row => row.id)).toEqual(["ticket-0", "ticket-1", "ticket-2"]));
});

it("pages each lane independently and keeps exact counts", () => {
  const tickets = ["New", "In Progress", "Closed"].flatMap((statusName, index) =>
    rows.slice(index * 3, index * 3 + 3).map(row => ({ ...row, statusName })));
  const page = ticketPage(tickets, {
    layout: "Kanban", offsets: [0, 2, 0], filters: defaults, today: "2026-12-17", timeZone: "UTC", page: 4, pageSize: 2,
  });
  expect(page.counts).toEqual([3, 3, 3]);
  expect(page.rows.map(row => row.id)).toEqual(["ticket-0", "ticket-1", "ticket-5", "ticket-6", "ticket-7"]);
});

it("reuses date-only server results when the local day matches", () => {
  const request = { filters: defaults, today: "2026-12-17", timeZone: "UTC", layout: "List", page: 1, pageSize: 20 };
  const initial = ticketPage(rows, request);
  const { result, rerender } = renderHook(({ timeZone, zoneSensitive }) =>
    useTicketPage({ ...initial, zoneSensitive }, Date.parse("2026-12-17T12:00:00Z"), { ...request, timeZone }),
  { initialProps: { timeZone: "UTC", zoneSensitive: false } });
  rerender({ timeZone: "Asia/Tokyo", zoneSensitive: false });
  expect(result.current.loading).toBe(false);
  rerender({ timeZone: "Asia/Tokyo", zoneSensitive: true });
  expect(result.current.loading).toBe(true);
});
