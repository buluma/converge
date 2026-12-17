import { useState } from "react";
import { isDoneStatus } from "@/src/lib/issue-utils";
import { dueText, isMail, matchesView, priorities, sender, statuses, threadKey, title, type Ticket } from "./tickets";
import type { Changes } from "./actions";

export const columns = ["Tracker", "Status", "Priority", "Due date", "Progress", "Updated"] as const;
export type Column = typeof columns[number];

export type TicketActions = {
  open: (ticket: Ticket) => void;
  edit: (ticket: Ticket, changes: Changes) => void;
  toggle: (ticket: Ticket) => void;
  selected: Ticket[];
  today: string;
};

export function TicketTitle({ ticket, open }: Pick<TicketActions, "open"> & { ticket: Ticket }) {
  const mail = isMail(ticket);
  return (
    <div className="pt-title">
      <button type="button" onClick={() => open(ticket)} title={ticket.subject}>
        {ticket.plan.pinned && <span aria-label="Pinned">★ </span>}
        {mail && <svg width="15" height="15" viewBox="0 0 20 20" stroke="currentColor" fill="none" aria-label="Email">
          <path d="M2 4h16v12H2zM2 5l8 6 8-6" strokeWidth="1.6" />
        </svg>}
        <span>{title(ticket.subject)}</span>
      </button>
      {ticket.redmineIssueId && <small>Redmine #{ticket.redmineIssueId} ↗</small>}
      {mail && sender(ticket) && <small>{sender(ticket)}</small>}
      {ticket.plan.tags && <small>{ticket.plan.tags}</small>}
      {ticket.plan.repeat && <small>↻ {ticket.plan.repeat}</small>}
      {ticket.plan.snooze && <small>Snooze until {ticket.plan.snooze}</small>}
    </div>
  );
}

export function StatusControl({ ticket, edit }: Pick<TicketActions, "edit"> & { ticket: Ticket }) {
  return (
    <select aria-label={"Status L-" + ticket.localIssueNumber} disabled={!!ticket.redmineIssueId}
      data-done={isDoneStatus(ticket.statusName)} value={ticket.statusName}
      onChange={event => edit(ticket, { statusName: event.target.value })}>
      {[...new Set([...(ticket.options?.length ? ticket.options : statuses), ticket.statusName])].map(name => <option key={name}>{name}</option>)}
    </select>
  );
}

type Props = TicketActions & {
  rows: Ticket[];
  all: Ticket[];
  visible: Set<Column>;
  togglePage: () => void;
  timeAgo: (date: string) => string;
  subtask: (id: string) => void;
};

export function TicketList({ rows, all, visible, togglePage, selected, edit, open, toggle, timeAgo, today, subtask }: Props) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const editable = rows.filter(ticket => !ticket.redmineIssueId);
  const checked = (ticket: Ticket) => selected.some(row => row.id === ticket.id);
  const threads = new Map<string, number>();
  const children = new Map<string, Ticket[]>();
  for (const ticket of all) {
    if (ticket.plan.archived) continue;
    if (isMail(ticket)) {
      const key = threadKey(ticket.subject);
      threads.set(key, (threads.get(key) ?? 0) + 1);
    }
    if (ticket.plan.parentId) {
      const siblings = children.get(ticket.plan.parentId) || [];
      siblings.push(ticket);
      children.set(ticket.plan.parentId, siblings);
    }
  }

  return (
    <div className="pt-scroll">
      <table aria-label="Personal tickets">
        <thead><tr>
          <th><input type="checkbox" aria-label="Select local tickets on page" disabled={!editable.length} checked={!!editable.length && editable.every(checked)} onChange={togglePage} /></th>
          <th>ID</th><th>Subject</th>
          {columns.filter(name => visible.has(name)).map(name => <th key={name}>{name}</th>)}
          <th>Actions</th>
        </tr></thead>
        <tbody>{rows.map(ticket => {
          const { id, plan, localIssueNumber, redmineIssueId } = ticket;
          const done = isDoneStatus(ticket.statusName);
          const closed = ticket.options?.find(isDoneStatus) ?? "Closed";
          const reopened = ticket.options?.find(name => !isDoneStatus(name)) ?? "New";
          const replies = isMail(ticket) ? threads.get(threadKey(ticket.subject)) || 0 : 0;
          const subtasks = children.get(id) || [];
          return (
            <tr key={id} tabIndex={0} aria-selected={checked(ticket)} onKeyDown={event => {
              if (event.target !== event.currentTarget) return;
              if (event.key === "Enter") open(ticket);
              if (event.key === " " && !redmineIssueId) { event.preventDefault(); toggle(ticket); }
              if (["ArrowDown", "ArrowUp", "j", "k"].includes(event.key)) {
                event.preventDefault();
                const row = event.currentTarget;
                const next = ["ArrowDown", "j"].includes(event.key) ? row.nextElementSibling : row.previousElementSibling;
                if (next instanceof HTMLElement) next.focus();
              }
            }}>
              <td><input type="checkbox" aria-label={"Select L-" + localIssueNumber} checked={checked(ticket)} disabled={!!redmineIssueId} onChange={() => toggle(ticket)} /></td>
              <td><a href={"/issues/" + encodeURIComponent(redmineIssueId ? String(redmineIssueId) : id)} target="_blank" rel="noopener noreferrer">L-{localIssueNumber ?? "—"}</a></td>
              <td className="pt-subject">
                <TicketTitle ticket={ticket} open={open} />
                {replies > 1 && <small title="Same normalized email subject">Possible duplicates · {replies}</small>}
                {!!subtasks.length && <button type="button" aria-expanded={expanded.includes(id)} onClick={() =>
                  setExpanded(expanded.includes(id) ? expanded.filter(key => key !== id) : [...expanded, id])}>
                  {expanded.includes(id) ? "−" : "+"} {subtasks.length} subtasks
                </button>}
                {expanded.includes(id) && subtasks.map(child => <TicketTitle key={child.id} ticket={child} open={open} />)}
              </td>
              {visible.has("Tracker") && <td><span className="pt-badge">{ticket.tracker || "Ticket"}</span></td>}
              {visible.has("Status") && <td><StatusControl ticket={ticket} edit={edit} /></td>}
              {visible.has("Priority") && <td>
                <select aria-label={"Priority L-" + localIssueNumber} data-priority={ticket.priority} disabled={!!redmineIssueId}
                  value={ticket.priority || "Normal"} onChange={event => edit(ticket, { priority: event.target.value })}>
                  {[...new Set([...priorities, ticket.priority || "Normal"])].map(name => <option key={name}>{name}</option>)}
                </select>
              </td>}
              {visible.has("Due date") && <td data-overdue={matchesView(ticket, "Overdue", today)} title={ticket.dueDate || ""}>{dueText(ticket, today)}</td>}
              {visible.has("Progress") && <td>
                <progress max={100} value={ticket.doneRatio ?? 0} aria-label="Progress" /> {ticket.doneRatio ?? 0}%
              </td>}
              {visible.has("Updated") && <td><time dateTime={ticket.updatedAt} title={new Date(ticket.updatedAt).toUTCString()}>{timeAgo(ticket.updatedAt)}</time></td>}
              <td>{redmineIssueId ? <button type="button" onClick={() => open(ticket)}>Open ↗</button> : <>
                <input type="checkbox" aria-label={"Complete L-" + localIssueNumber} title={done ? "Reopen" : "Complete"} checked={done}
                  onChange={() => edit(ticket, { statusName: done ? reopened : closed, doneRatio: done ? 0 : 100 })} />
                <select aria-label={"Actions L-" + localIssueNumber} value="" onChange={event => {
                  switch (event.target.value) {
                    case "edit": open(ticket); break;
                    case "pin": edit(ticket, { plan: { pinned: !plan.pinned } }); break;
                    case "triage": edit(ticket, { plan: { triaged: !plan.triaged } }); break;
                    case "archive": edit(ticket, { plan: { archived: !plan.archived } }); break;
                    case "wake": edit(ticket, { plan: { snooze: null } }); break;
                    case "child": subtask(id); break;
                  }
                }}>
                  <option value="">•••</option><option value="edit">Edit / log time</option>
                  <option value="pin">{plan.pinned ? "Unpin" : "Pin"}</option>
                  <option value="child">Add subtask</option>
                  {isMail(ticket) && <option value="triage">{plan.triaged ? "Return to inbox" : "Mark triaged"}</option>}
                  {plan.snooze && <option value="wake">Wake now</option>}
                  <option value="archive">{plan.archived ? "Restore" : "Archive"}</option>
                </select>
              </>}</td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}
