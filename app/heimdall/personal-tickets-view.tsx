"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/src/components/I18nProvider";
import { CommandPalette } from "@/src/components/dashboard/CommandPalette";
import { useToast } from "@/src/components/ToastProvider";
import { PersonalTicketCreateForm } from "./personal-ticket-create-form";
import { usePageSize, PAGE_SIZE_OPTIONS } from "@/src/hooks/usePageSize";
import { useStoredString, useStoredStringSet } from "@/src/hooks/useStoredPreference";
import { PersonalTicketsHeader } from "../personal-tickets/personal-tickets-header";
import { day, defaults, filterTickets, isMail, matchesView, quickDraft, threadKey, type Ticket, type Filters, type View } from "../personal-tickets/tickets";
import { suggest, type Save, type Changes } from "../personal-tickets/actions";
import { BulkActions } from "../personal-tickets/bulk";
import { FiltersBar } from "../personal-tickets/filters";
import { Board, Calendar } from "../personal-tickets/planning";
import { columns, TicketList, type Column } from "../personal-tickets/ticket-list";

const isColumn = (value: string): value is Column => columns.some(key => key === value);
const metrics: View[] = ["Open", "In Progress", "Today", "Overdue", "Completed"];
const tabs: View[] = ["All", "Inbox", "Today", "Upcoming", "Overdue", "Completed", "Snoozed", "Archived"];
type Editor = { ticket?: Ticket; parent?: string; initialSubject?: string };

export function PersonalTicketsView({ issues, userId, initialNow }: { issues: Ticket[]; userId: string; initialNow: number }) {
  const { t } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const { pageSize, setPageSize } = usePageSize(20);
  const scope = "personal." + userId + ".";
  const [raw, store] = useStoredString(scope + "filters", "{}");
  const [layout, setLayout] = useStoredString(scope + "layout", "List");
  const [density, setDensity] = useStoredString(scope + "density", "Compact");
  const [visible, setColumns] = useStoredStringSet(scope + "columns", columns, isColumn);
  const [pageNumber, setPage] = useStoredString(scope + "page", "1");
  const [selection, select] = useState<string[]>([]);
  const [editor, setEditor] = useState<Editor>();
  const [quick, setQuick] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshing, transition] = useTransition();
  const [commands, setCommands] = useState(false);
  const [summary, setSummary] = useState("");
  const [thinking, setThinking] = useState(false);
  const [now, setNow] = useState(initialNow);
  const today = now === initialNow ? new Date(now).toISOString().slice(0, 10) : day(new Date(now));
  const busy = saving || refreshing;
  let filters: Filters;
  try { filters = { ...defaults, ...JSON.parse(raw) }; } catch { filters = defaults; }
  const update = (patch: Partial<Filters>) => {
    store(JSON.stringify({ ...filters, ...patch }));
    select([]);
    setPage("1");
  };
  const filtered = filterTickets(issues, filters, today);
  const groups = new Map<string, Ticket[]>();
  if (filters.group) {
    for (const ticket of filtered) {
      const key = isMail(ticket) ? "mail:" + threadKey(ticket.subject) : ticket.id;
      const group = groups.get(key) || [];
      group.push(ticket);
      groups.set(key, group);
    }
  }
  const ordered = filters.group ? [...groups.values()].flat() : filtered;
  const total = ordered.length;
  const maxPage = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Number(pageNumber) || 1), maxPage);
  const start = (page - 1) * pageSize;
  const rows = ordered.slice(start, start + pageSize);
  const selected = ordered.filter(row => !row.redmineIssueId && selection.includes(row.id));
  const reminders = issues.filter(row => row.plan.reminder && row.plan.reminder <= today && matchesView(row, "Open", today));
  const view = (name: View) => update({ view: filters.view === name ? "All" : name });
  const open = (ticket: Ticket) => {
    if (ticket.redmineIssueId) {
      window.open("/issues/" + ticket.redmineIssueId, "_blank", "noopener,noreferrer");
      return;
    }
    setError("");
    setEditor({ ticket });
  };
  const create = () => { setError(""); setEditor({}); };
  const subtask = (parent: string, initialSubject = "") => { setError(""); setEditor({ parent, initialSubject }); };

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 60000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, []);

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (document.querySelector('[aria-modal="true"]') || event.altKey) return;
      if (event.metaKey || event.ctrlKey) {
        if (event.key.toLowerCase() === "k") { event.preventDefault(); setCommands(true); }
        return;
      }
      if (event.target instanceof HTMLElement && event.target.closest("input,select,textarea,[contenteditable]")) return;
      if (event.key === "/") { event.preventDefault(); document.getElementById("pt-search")?.focus(); }
      if (event.key === "n") { event.preventDefault(); create(); }
      if (event.key === "Escape") select([]);
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);

  const save: Save = async (command, file) => {
    if (busy) return false;
    if ("ids" in command && command.ids.length > 100) {
      setError("Select up to 100 tickets per batch");
      return false;
    }
    setSaving(true);
    setError("");
    try {
      const form = new FormData();
      form.set("command", JSON.stringify(command));
      if (file) form.set("file", file);
      const response = await fetch("/api/issues/local/workspace", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save");
      toast.success(data.localIssueNumber ? "Created L-" + data.localIssueNumber : "Tickets updated");
      select([]);
      transition(() => router.refresh());
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
      return false;
    } finally { setSaving(false); }
  };
  const edit = (ticket: Ticket, changes: Changes) => void save({ action: "edit", ids: [ticket.id], changes });

  async function brief() {
    const local = filterTickets(issues, { ...defaults, view: "Open", sort: "Due date" }, today).filter(row => !row.redmineIssueId).slice(0, 50);
    if (!local.length) { setSummary("No active local work."); return; }
    if (thinking || !confirm("Send titles, priorities, statuses and deadlines for " + local.length + " open local tickets to the configured AI provider?")) return;
    setThinking(true);
    try { setSummary((await suggest(local.map(row => row.id), true)).summary); }
    catch (e) { setError(e instanceof Error ? e.message : "Daily brief unavailable"); }
    finally { setThinking(false); }
  }

  function formatTimeAgo(dateStr: string): string {
    const date = new Date(dateStr);
    // Use the same clock on the server and first client render, then update every minute.
    const diffMs = now - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 60) return t("personalTickets.timeAgo.m", { count: Math.max(diffMins, 1) });
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return t("personalTickets.timeAgo.h", { count: diffHours });
    const diffDays = Math.floor(diffHours / 24);
    return t("personalTickets.timeAgo.d", { count: diffDays });
  }

  return (
    <>
      <PersonalTicketsHeader count={issues.length} create={create} brief={brief} />
      {commands && <CommandPalette onClose={() => setCommands(false)} commands={[
        { label: "New personal ticket", run: create },
        { label: "Daily brief", run: brief },
        { label: "Reset filters", run: () => update(defaults) },
        ...tabs.map(name => ({ label: name, run: () => update({ view: name }) })),
      ]} />}
      {thinking && <p role="status">Preparing your brief…</p>}
      {summary && <section className="pt-notice"><button type="button" onClick={() => setSummary("")}>Dismiss</button><p>{summary}</p></section>}
      {!!reminders.length && <div className="pt-line pt-notice" role="status">Reminders
        {reminders.map(ticket => <button type="button" key={ticket.id} onClick={() => open(ticket)}>L-{ticket.localIssueNumber} {ticket.subject}</button>)}
      </div>}
      <div className="metric-strip">
        {metrics.map(name => <button type="button" key={name} data-metric={name === "Completed" ? "@completed" : name === "In Progress" ? "@progress" : name}
          aria-pressed={filters.view === name} onClick={() => view(name)}>
          <span>{name === "Today" ? "Due today" : name}</span>
          <strong>{issues.filter(row => matchesView(row, name, today)).length}</strong>
        </button>)}
      </div>
      <form className="pt-line pt-quick" onSubmit={async event => {
        event.preventDefault();
        if (quick.trim() && await save({ action: "create", changes: quickDraft(quick, today) })) setQuick("");
      }}>
        <input aria-label="Quick add" placeholder="Add a task… Try @today, @tomorrow or @next week" maxLength={500} value={quick} onChange={event => setQuick(event.target.value)} disabled={busy} />
        <button disabled={busy || !quick.trim()}>Add task</button>
        <button type="button" onClick={() => setCommands(true)}>Commands · Ctrl/⌘ K</button>
      </form>
      <section className="pt-toolbar">
        <div className="pt-line">
          {tabs.map(name => <button type="button" key={name} aria-pressed={filters.view === name} onClick={() => view(name)}>{name}</button>)}
          <select aria-label="Layout" value={layout} onChange={event => { setLayout(event.target.value); select([]); }}>
            <option>List</option><option>Kanban</option><option>Calendar</option>
          </select>
          {layout === "List" && <select aria-label="Density" value={density} onChange={event => setDensity(event.target.value)}>
            <option>Compact</option><option>Comfortable</option>
          </select>}
        </div>
        <FiltersBar issues={issues} userId={userId} filters={filters} update={update} visible={visible} setColumns={setColumns} />
        {layout === "List" && total > 0 && (
          <div className="pt-line pt-pages">
            <span>{t("pagination.showing", { start: start + 1, end: Math.min(start + pageSize, total), total })}</span>
            <button type="button" disabled={page === 1} onClick={() => setPage(String(page - 1))} aria-label="Previous page">‹</button>
            {[...new Set([1, page - 1, page, page + 1, maxPage])].filter(n => n >= 1 && n <= maxPage).map(n =>
              <button type="button" key={n} aria-current={n === page ? "page" : undefined} onClick={() => setPage(String(n))}>{n}</button>)}
            <button type="button" disabled={page === maxPage} onClick={() => setPage(String(page + 1))} aria-label="Next page">›</button>
            <select value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage("1"); }} aria-label="Rows per page">
              {PAGE_SIZE_OPTIONS.map(opt => <option key={opt} value={opt}>{opt} per page</option>)}
            </select>
          </div>
        )}
        {selected.length > 0 && <BulkActions selected={selected} save={save} clear={() => select([])} />}
        {error && !editor && <p role="alert">{error}</p>}
      </section>
      <section className="pt-results" aria-busy={busy} data-density={density}>
        {!total ? <div className="pt-empty">
          <h2>{issues.length ? "No matching tickets" : t("personalTickets.noTickets")}</h2>
          <button type="button" onClick={issues.length ? () => update(defaults) : create}>{issues.length ? "Reset filters" : "Create a ticket"}</button>
        </div> : layout === "Kanban" ? <Board tickets={ordered} today={today} open={open} edit={edit} />
          : layout === "Calendar" ? <Calendar tickets={ordered} today={today} open={open} edit={edit} />
          : <TicketList key={page} rows={rows} all={issues} visible={visible} selected={selected} today={today} open={open}
            timeAgo={formatTimeAgo} edit={edit} subtask={subtask}
            toggle={ticket => select(selection.includes(ticket.id) ? selection.filter(id => id !== ticket.id) : [...selection, ticket.id])}
            togglePage={() => {
              const ids = rows.filter(row => !row.redmineIssueId).map(row => row.id);
              select(ids.every(id => selection.includes(id)) ? selection.filter(id => !ids.includes(id)) : [...new Set([...selection, ...ids])]);
            }} />}
      </section>
      {editor && <PersonalTicketCreateForm key={editor.ticket?.id || editor.parent || "create"} issues={issues} {...editor}
        busy={busy} error={error} save={save} close={() => { setEditor(undefined); setError(""); }} open={open} subtask={subtask} />}
    </>
  );
}
