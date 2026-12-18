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
import { day, defaults, quickDraft, type Ticket, type Filters, type View } from "../personal-tickets/tickets";
import { suggest, type Save, type Changes } from "../personal-tickets/actions";
import { BulkActions } from "../personal-tickets/bulk";
import { FiltersBar } from "../personal-tickets/filters";
import { Board, Calendar } from "../personal-tickets/planning";
import { columns, TicketList, type Column } from "../personal-tickets/ticket-list";
import { metrics, type TicketPage } from "../personal-tickets/pages";
import { useTicketPage } from "../personal-tickets/use-ticket-page";
import { readTickets } from "../personal-tickets/read";

const isColumn = (value: string): value is Column => columns.some(key => key === value);

const tabs: View[] = ["All", "Inbox", "Today", "Upcoming", "Overdue", "Completed", "Snoozed", "Archived"];
type Editor = { ticket?: Ticket; related?: Ticket[]; parent?: string; initialSubject?: string };

export function PersonalTicketsView({ initial, userId, initialNow }: { initial: TicketPage; userId: string; initialNow: number }) {
  const { t } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const { pageSize, setPageSize } = usePageSize(20);
  const scope = "personal." + userId + ".";
  const [raw, store] = useStoredString(scope + "filters", "{}");
  const [layout, setLayout] = useStoredString(scope + "layout", "List");
  const [offsets, setOffsets] = useState([0, 0, 0]);
  const [monthOffset, setMonthOffset] = useState(0);
  const [density, setDensity] = useStoredString(scope + "density", "Compact");
  const [visible, setColumns] = useStoredStringSet(scope + "columns", columns, isColumn);
  const [pageNumber, setPage] = useStoredString(scope + "page", "1");
  const [selected, select] = useState<Ticket[]>([]);
  const [opening, setOpening] = useState(false);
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
  const timeZone = now === initialNow ? "UTC" : Intl.DateTimeFormat().resolvedOptions().timeZone;
  let filters: Filters;
  try { filters = { ...defaults, ...JSON.parse(raw) }; } catch { filters = defaults; }
  const update = (patch: Partial<Filters>) => {
    store(JSON.stringify({ ...filters, ...patch }));
    select([]);
    setPage("1");
    setOffsets([0, 0, 0]);
  };
  const { data, loading, failed, retry } = useTicketPage(initial, initialNow, {
    filters, today, timeZone, layout, page: Math.max(1, Number(pageNumber) || 1), pageSize,
    offsets: layout === "List" ? undefined : offsets, monthOffset: layout === "Calendar" ? monthOffset : undefined,
  });
  const { rows, total, maxPage, page, start, reminders, count } = data;
  const planning = {
    counts: data.counts, offsets, pageSize,
    move: (lane: number, offset: number) => setOffsets(prev => prev.map((value, i) => i === lane ? offset : value)),
  };
  const busy = saving || refreshing || opening;
  const selection = selected.map(row => row.id);
  const view = (name: View) => update({ view: filters.view === name ? "All" : name });
  const open = async (ticket: Ticket) => {
    if (opening) return;
    if (ticket.redmineIssueId) {
      window.open("/issues/" + ticket.redmineIssueId, "_blank", "noopener,noreferrer");
      return;
    }
    setError("");
    setOpening(true);
    try { setEditor(await readTickets({ ticket: ticket.id, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })); }
    catch { setError("Could not open ticket"); }
    finally { setOpening(false); }
  };
  const create = () => { if (!opening) { setError(""); setEditor({}); } };
  const subtask = (parent: string, initialSubject = "") => { setError(""); setEditor({ parent, initialSubject, related: editor?.ticket ? [editor.ticket] : rows }); };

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
      if (event.key === "n" && !opening) { event.preventDefault(); setError(""); setEditor({}); }
      if (event.key === "Escape") select([]);
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [opening]);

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
      const targets = editor?.ticket ? [editor.ticket] : [...rows, ...selected];
      let versions: Record<string, string> | undefined;
      if ("ids" in command) {
        versions = {};
        // A refresh can advance the row, while logging time can advance the selection first.
        for (const row of targets) {
          if (!command.ids.includes(row.id)) continue;
          const previous = versions[row.id];
          if (!previous || Date.parse(row.updatedAt) > Date.parse(previous)) versions[row.id] = row.updatedAt;
        }
      }
      form.set("command", JSON.stringify({ ...command, versions, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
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
    const local = data.briefIds;
    if (!local.length) { setSummary("No active local work."); return; }
    if (thinking || !confirm("Send ticket numbers, titles, priorities, statuses and deadlines for " + local.length + " open local tickets to the configured AI provider?")) return;
    setThinking(true);
    try { setSummary((await suggest(local, true)).summary); }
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
      <PersonalTicketsHeader count={count} create={create} brief={brief} />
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
          <strong>{data.metrics[name]}</strong>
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
          <select aria-label="Layout" value={layout} onChange={event => { setLayout(event.target.value); setOffsets([0, 0, 0]); select([]); }}>
            <option>List</option><option>Kanban</option><option>Calendar</option>
          </select>
          {layout === "List" && <select aria-label="Density" value={density} onChange={event => setDensity(event.target.value)}>
            <option>Compact</option><option>Comfortable</option>
          </select>}
        </div>
        <FiltersBar choices={data.choices} userId={userId} filters={filters} update={update} visible={visible} setColumns={setColumns} />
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
        {selected.length > 0 && <fieldset className="pt-batch" disabled={busy || loading || failed}><BulkActions selected={selected} save={save} clear={() => select([])} /></fieldset>}
        {failed && <p role="alert">Unable to refresh tickets. <button onClick={retry}>Retry</button></p>}
        {opening && <p role="status">Opening ticket…</p>}
        {error && !editor && <p role="alert">{error}</p>}
      </section>
      <fieldset disabled={busy || loading || failed} className="pt-results" aria-busy={busy || loading} data-density={density}>
        {!total ? <div className="pt-empty">
          <h2>{count ? "No matching tickets" : t("personalTickets.noTickets")}</h2>
          <button type="button" onClick={count ? () => update(defaults) : create}>{count ? "Reset filters" : "Create a ticket"}</button>
        </div> : layout === "Kanban" ? <Board {...planning} tickets={rows} today={today} open={open} edit={edit} />
          : layout === "Calendar" ? <Calendar {...planning} offset={monthOffset} setOffset={setMonthOffset} tickets={rows} today={today} open={open} edit={edit} />
          : <TicketList key={page} rows={rows} all={data.children} replies={data.replies} visible={visible} selected={selected} today={today} open={open}
            timeAgo={formatTimeAgo} edit={edit} subtask={subtask}
            toggle={ticket => select(selection.includes(ticket.id) ? selected.filter(row => row.id !== ticket.id) : [...selected, ticket])}
            togglePage={() => {
              const ids = rows.filter(row => !row.redmineIssueId).map(row => row.id);
              select(ids.every(id => selection.includes(id)) ? selected.filter(row => !ids.includes(row.id)) : [...selected, ...rows.filter(row => !row.redmineIssueId && !selection.includes(row.id))]);
            }} />}
      </fieldset>
      {editor && <PersonalTicketCreateForm key={editor.ticket ? "edit:" + editor.ticket.id : "create:" + (editor.parent ?? "")} issues={editor.related ?? []} {...editor}
        onLogged={updatedAt => {
          const id = editor.ticket?.id;
          select(current => current.map(row => row.id === id ? { ...row, updatedAt } : row));
          setEditor(current => current?.ticket && current.ticket.id === id
            ? { ...current, ticket: { ...current.ticket, updatedAt } } : current);
        }}
        busy={busy} error={error} save={save} close={() => { setEditor(undefined); setError(""); }} open={open} subtask={subtask} />}
    </>
  );
}
