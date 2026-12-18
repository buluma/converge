import Link from "next/link";
import { hours, isOverEstimate } from "@/src/lib/report-hours";
import { useState } from "react";
import type { ReportData, ReportIssue } from "@/app/api/reports/details";

export type Selection = { title: string; issues: ReportIssue[] };
export type SelectIssues = (title: string, issues: ReportIssue[]) => void;

function reference(issue: ReportIssue) {
  return issue.number != null ? "#" + issue.number : issue.localNumber != null ? "L-" + issue.localNumber : "Local";
}

function IssueLink({ issue }: { issue: ReportIssue }) {
  return <Link href={`/issues/${issue.number ?? issue.id}`} prefetch={false}>
    <b>{reference(issue)}</b> {issue.subject}
  </Link>;
}

const columns = [
  ["subject", "Issue"], ["project", "Project"], ["assignee", "Assignee"], ["status", "Status"],
  ["priority", "Priority"], ["due", "Due date"], ["updated", "Updated"], ["estimated", "Estimate"], ["spent", "Spent"],
] as const;
type Column = typeof columns[number][0];
const priorities = ["Immediate", "Urgent", "High", "Normal", "Low", "Unset"];

function priorityRank(value: string) {
  const rank = priorities.findIndex(priority => priority.toLowerCase() === value.toLowerCase());
  return rank === -1 ? priorities.length : rank;
}

function compare(a: ReportIssue, b: ReportIssue, column: Column, descending: boolean) {
  const x = a[column];
  const y = b[column];
  if (x == null || y == null) return Number(x == null) - Number(y == null);
  const result = column === "priority" ? (priorityRank(a.priority) - priorityRank(b.priority) || a.priority.localeCompare(b.priority))
    : typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
  return descending ? -result : result;
}

export function IssueQueue({ selection, clear }: { selection: Selection; clear?: () => void }) {
  const [column, setColumn] = useState<Column>("due");
  const [descending, setDescending] = useState(false);
  const [limit, setLimit] = useState(15);
  const [query, setQuery] = useState("");
  const rows = selection.issues.filter(issue =>
    [reference(issue), issue.subject, issue.assignee, issue.project, issue.status, issue.priority]
      .some(value => value.toLowerCase().includes(query.trim().toLowerCase()))
  ).sort((a, b) => compare(a, b, column, descending));
  return <section className="card rq-panel rq-queue" id="report-queue" tabIndex={-1}>
    <div className="rq-head">
      <h2>{selection.title} <span>{rows.length}</span></h2>
      {clear && <button className="rq-link" onClick={clear}>Clear selection</button>}
      <input type="search" placeholder="Search issues" aria-label="Search issues" value={query}
        onChange={e => { setQuery(e.target.value); setLimit(15); }} />
    </div>
    <div className="rq-scroll">
      <table>
        <thead><tr>{columns.map(([key, name]) => <th key={key}
          aria-sort={key === column ? descending ? "descending" : "ascending" : "none"}>
          <button onClick={() => { setColumn(key); setDescending(column === key && !descending); }}>
            {name}{column === key && (descending ? " ↓" : " ↑")}
          </button>
        </th>)}</tr></thead>
        <tbody>{rows.slice(0, limit).map(issue => <tr key={issue.id}>
          <td><IssueLink issue={issue} /></td><td>{issue.project}</td><td>{issue.assignee}</td><td>{issue.status}</td>
          <td>{issue.priority}</td><td className={issue.overdue ? "rq-risk" : ""}>{issue.due ?? "—"}</td>
          <td>{issue.updated}</td><td>{issue.estimated == null ? "—" : hours(issue.estimated)}</td>
          <td className={isOverEstimate(issue.spent, issue.estimated) ? "rq-risk" : ""}>
            {issue.spent == null ? "—" : hours(issue.spent)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {!rows.length && <p>No matching issues.</p>}
    {rows.length > limit && <button className="rq-link" onClick={() => setLimit(limit + 25)}>Show more issues</button>}
  </section>;
}

export function ActivityFeed({ data }: { data: ReportData }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const [limit, setLimit] = useState(25);
  const issues = new Map(data.issues.map(issue => [issue.id, issue]));
  const events = [
    ...data.journals.map(j => ({ ...j, detail: j.notes || "Issue fields changed" })),
    ...data.entries.map(t => ({ ...t, kind: "Time", hasComment: false, hasChange: false, at: t.date,
      detail: [t.hours + "h", t.activity, t.source, t.notes].filter(Boolean).join(" · ") })),
  ].sort((a, b) => b.date.localeCompare(a.date) || b.at.localeCompare(a.at));
  const results = events.filter(event => {
    const issue = issues.get(event.issueId);
    const matchesType = filter === "All" || event.kind === filter ||
      (filter === "Comment" && event.hasComment) || (filter === "Change" && event.hasChange);
    return issue && matchesType &&
      [reference(issue), issue.subject, issue.project, event.author, event.detail, event.date]
        .join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });
  return <section className="card rq-panel">
    <div className="rq-head">
      <h2>Activity history <span>{results.length}</span></h2>
      <select aria-label="Activity type" value={filter} onChange={e => { setFilter(e.target.value); setLimit(25); }}>
        {["All", "Comment", "Change", "Time"].map(name => <option key={name}>{name}</option>)}
      </select>
      <input type="search" aria-label="Search activity" placeholder="Search activity" value={query}
        onChange={e => { setQuery(e.target.value); setLimit(25); }} />
    </div>
    {results.slice(0, limit).map(event => <article key={event.kind + event.id} className="rq-event">
      <div><IssueLink issue={issues.get(event.issueId)!} /><p>{event.detail}</p></div>
      <small>{event.kind} · {event.author || "No author"} · {event.date}</small>
    </article>)}
    {!results.length && <p>No matching activity.</p>}
    {results.length > limit && <button className="rq-link" onClick={() => setLimit(limit + 25)}>Show more activity</button>}
  </section>;
}
