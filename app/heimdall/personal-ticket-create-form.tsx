"use client";

import { FormEvent, useEffect, useState } from "react";
import { ModalDialog } from "@/src/components/ModalDialog";
import { MarkdownBlock } from "@/src/components/MarkdownBlock";
import { ActivityPanel } from "../personal-tickets/activity";
import { priorities, statuses, trackers, title, type Ticket } from "../personal-tickets/tickets";
import { readTickets, type Parent } from "../personal-tickets/read";
import { suggest, type Proposal, type Save } from "../personal-tickets/actions";

function changedFields(values: Record<string, unknown>, original: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== (original[key] ?? null)));
}

type Props = {
  issues: Ticket[];
  ticket?: Ticket;
  parent?: string;
  initialSubject?: string;
  save: Save;
  close: () => void;
  open: (ticket: Ticket) => void;
  subtask: (parent: string, subject: string) => void;
  busy: boolean;
  error: string;
  onLogged: (version: string) => void;
};

export function PersonalTicketCreateForm({ issues, ticket, parent, initialSubject, save, close, open, subtask, busy, error, onLogged }: Props) {
  const [subject, setSubject] = useState(ticket?.subject ?? initialSubject ?? "");
  const [description, setDescription] = useState(ticket?.description ?? "");
  const [tracker, setTracker] = useState(ticket?.tracker ?? (parent ? "Subtask" : "Task"));
  const [priority, setPriority] = useState(ticket?.priority ?? "Normal");
  const [dueDate, setDueDate] = useState(ticket?.dueDate ?? "");
  const [preview, setPreview] = useState(false);
  const [another, setAnother] = useState(false);
  const [proposal, setProposal] = useState<Proposal>();
  const [thinking, setThinking] = useState(false);
  const [warning, setWarning] = useState("");
  const [dirty, setDirty] = useState(false);
  function navigate(next: () => void) {
    if (!busy && (!dirty || confirm("Discard unsaved changes?"))) next();
  }
  const plan = ticket?.plan;
  const related = ticket ? issues.filter(row => row.plan.parentId === ticket.id || row.plan.mergedInto === ticket.id ||
    row.id === plan?.parentId || row.id === plan?.mergedInto || row.id === plan?.nextId) : [];
  const [parentSearch, setParentSearch] = useState("");
  const [parents, setParents] = useState<Parent[]>([]);
  const [chosen, setChosen] = useState<Parent | undefined>(() => issues.find(row => row.id === (plan?.parentId ?? parent)));
  const local = [...new Map([...(chosen ? [chosen] : []), ...parents].map(row => [row.id, row])).values()]
    .filter(row => row.id !== ticket?.id);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const choices = await readTickets({ parents: parentSearch }, controller.signal);
        if (!controller.signal.aborted) setParents(choices);
      } catch {
        if (!controller.signal.aborted) setWarning("Could not load parent tickets");
      }
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [parentSearch]);

  function reset() {
    setParentSearch("");
    setChosen(issues.find(row => row.id === parent));
    setDirty(false);
    setSubject("");
    setDescription("");
    setTracker(parent ? "Subtask" : "Task");
    setPriority("Normal");
    setDueDate("");
    setPreview(false);
    setWarning("");
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!subject.trim() || busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = (key: string) => String(data.get(key) || "");
    const file = data.get("file");
    const changes = {
      subject: subject.trim(), description: description || null, tracker, priority, dueDate: dueDate || null,
      startDate: value("start") || null, estimatedHours: value("hours") ? Number(value("hours")) : null,
      ...(ticket ? { statusName: value("status"), doneRatio: Number(value("progress")) } : {}),
      plan: {
        tags: value("tags"), parentId: value("parent") || null, repeat: value("repeat") || null,
        reminder: value("reminder") || null, snooze: value("snooze") || null,
      },
    };
    const { plan, ...fields } = changes;
    const patch = ticket && {
      ...changedFields(fields, { ...ticket, priority: ticket.priority ?? "Normal", tracker: ticket.tracker ?? "Task", doneRatio: ticket.doneRatio ?? 0 }),
      plan: changedFields(plan, { tags: "", ...ticket.plan }),
    };
    if (patch && Object.keys(patch).length === 1 && !Object.keys(patch.plan).length && !(file instanceof File && file.name)) {
      close();
      return;
    }
    const ok = await save(ticket && patch ? { action: "edit", ids: [ticket.id], changes: patch } : { action: "create", changes },
      file instanceof File && file.name ? file : undefined);
    if (!ok) return;
    if (ticket || !another) close();
    else { form.reset(); reset(); }
  }

  async function analyze() {
    if (!ticket || !confirm("Send this saved subject and up to 8,000 description characters to the configured AI provider?")) return;
    setThinking(true);
    setWarning("");
    try { setProposal(await suggest([ticket.id], false)); }
    catch (e) { setWarning(e instanceof Error ? e.message : "Analysis unavailable"); }
    finally { setThinking(false); }
  }

  return (
    <ModalDialog open labelledBy="ticket-editor" onClose={() => navigate(close)}
      backdropClassName="pt-backdrop" dialogClassName="pt-drawer">
      <header className="pt-line">
        <h2 id="ticket-editor">{ticket ? "L-" + ticket.localIssueNumber : "New personal ticket"}</h2>
        {ticket && <a href={"/issues/" + encodeURIComponent(ticket.id)} target="_blank" rel="noopener noreferrer">Full page ↗</a>}
        <button type="button" disabled={busy} onClick={() => navigate(close)}>Close</button>
      </header>
      {ticket && (
        <div className="pt-line">
          <button type="button" onClick={analyze} disabled={thinking}>{thinking ? "Analyzing…" : "Ask AI"}</button>
          <button type="button" onClick={() => navigate(() => subtask(ticket.id, ""))}>+ Subtask</button>
          {related.map(row => <button key={row.id} type="button" title={row.subject} onClick={() => navigate(() => open(row))}>
            {row.id === plan?.parentId ? "Parent" : row.id === plan?.nextId ? "Next" : row.plan.mergedInto || row.id === plan?.mergedInto ? "Merged" : "Subtask"} L-{row.localIssueNumber}
          </button>)}
        </div>
      )}
      {warning && <p role="alert">{warning}</p>}
      {proposal && ticket && <section className="pt-notice">
        <p>{proposal.summary}</p>
        <p>{proposal.subject} · {proposal.priority} · {proposal.tracker}</p>
        <button type="button" onClick={() => {
          setDirty(true);
          if (proposal.subject) setSubject(proposal.subject);
          if (proposal.priority) setPriority(proposal.priority);
          if (proposal.tracker) setTracker(proposal.tracker);
        }}>Use suggestions in draft</button>
        {proposal.subtasks?.map((task, i) => <button key={i} type="button" onClick={() => navigate(() => subtask(ticket.id, task))}>Draft subtask · {task}</button>)}
      </section>}
      <form onSubmit={onSubmit} onReset={reset} onChange={() => setDirty(true)}>
        <fieldset className="pt-fields" disabled={busy}>
          <label className="pt-wide">Subject
            <input placeholder="What do you need to track?" value={subject} onChange={event => setSubject(event.target.value)} required maxLength={500} />
          </label>
          <label>Tracker
            <select value={tracker} onChange={event => setTracker(event.target.value)}>
              {[...new Set([...trackers, tracker])].map(name => <option key={name}>{name}</option>)}
            </select>
          </label>
          <label>Priority
            <select value={priority} onChange={event => setPriority(event.target.value)}>
              {[...new Set([...priorities, priority])].map(name => <option key={name}>{name}</option>)}
            </select>
          </label>
          {ticket && <>
            <label>Status<select name="status" defaultValue={ticket.statusName}>
              {[...new Set([...(ticket.options?.length ? ticket.options : statuses), ticket.statusName])].map(name => <option key={name}>{name}</option>)}
            </select></label>
            <label>Progress (%)<input name="progress" type="number" min="0" max="100" defaultValue={ticket.doneRatio ?? 0} /></label>
          </>}
          <label className="pt-wide">Description · Markdown
            <textarea rows={5} placeholder="Add details" value={description} maxLength={100000} onChange={event => setDescription(event.target.value)} />
          </label>
          {description && <div className="pt-wide">
            <button type="button" aria-expanded={preview} onClick={() => setPreview(!preview)}>Preview</button>
            {preview && <MarkdownBlock content={description} />}
          </div>}
          <label>Start date<input type="date" name="start" defaultValue={ticket?.startDate || ""} max={dueDate} /></label>
          <label>Due date<input type="date" value={dueDate} onChange={event => setDueDate(event.target.value)} /></label>
          <label>Find parent<input type="search" placeholder="L-number or subject" value={parentSearch} maxLength={500} onChange={event => setParentSearch(event.target.value)} /></label>
          <label>Parent ticket<select name="parent" value={chosen?.id ?? ""} onChange={event => setChosen(local.find(row => row.id === event.target.value))}>
            <option value="">None</option>
            {local.map(row => <option value={row.id} key={row.id}>L-{row.localIssueNumber} {title(row.subject)}</option>)}
          </select></label>
          <label>Estimated hours<input name="hours" type="number" min="0" step=".01" defaultValue={ticket?.estimatedHours ?? ""} /></label>
          <label>Tags<input name="tags" placeholder="ops, support" maxLength={500} defaultValue={plan?.tags} /></label>
          <label>Repeat on completion<select name="repeat" defaultValue={plan?.repeat || ""}>
            <option value="">Never</option>
            <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
          </select></label>
          <label>Remind me on this page<input type="date" name="reminder" defaultValue={plan?.reminder || ""} /></label>
          <label>Snooze until<input type="date" name="snooze" defaultValue={plan?.snooze || ""} /></label>
          <label className="pt-wide">Attachment · up to 5 MB<input name="file" type="file" /></label>
          {ticket?.personalFiles.map(file => <a key={file.id} href={"/api/issues/local/workspace?file=" + encodeURIComponent(file.id)}>{file.filename}</a>)}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <footer className="pt-line">
          <button type="submit" className="pt-primary" disabled={busy || !subject.trim()}>{busy ? "Saving…" : ticket ? "Save changes" : "Create ticket"}</button>
          {!ticket && <>
            <button type="reset" disabled={busy}>Clear</button>
            <label><input type="checkbox" checked={another} onChange={event => setAnother(event.target.checked)} /> Create and add another</label>
          </>}
        </footer>
      </form>
      {ticket && <ActivityPanel id={ticket.id} version={ticket.updatedAt} onLogged={onLogged} />}
    </ModalDialog>
  );
}
