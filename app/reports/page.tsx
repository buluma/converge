"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { ReportData } from "@/app/api/reports/details";
import { ActivityFeed, IssueQueue, type Selection, type SelectIssues } from "@/src/components/reports/IssueQueue";
import { hours, isOverEstimate } from "@/src/lib/report-hours";
import { BacklogHistory, Bars, DailyChart, IssueBars, TimeBars } from "@/src/components/reports/Breakdowns";
import "./reports.css";

const tabs = ["Overview", "Delivery", "Time & effort", "Activity"] as const;

type ReportsFilters = {
  days: number;
  project: string;
  issueId: string;
  from: string;
  to: string;
  assignees: string;
};

const DEFAULT_FILTERS: ReportsFilters = {
  days: 30,
  project: "",
  issueId: "",
  from: "",
  to: "",
  assignees: "",
};

function ReportsLoadingShell() {
  return (
    <main className="dashboard reports-v2-loading" aria-busy="true" aria-live="polite">
      <header className="reports-hero-loading">
        <div className="skeleton-line skeleton-title" />
        <div className="skeleton-line skeleton-subtitle" />
      </header>
      <div className="reports-stats-grid reports-stats-grid--four">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="stat-card stat-skeleton">
            <div className="skeleton-line skeleton-label" />
            <div className="skeleton-line skeleton-value" />
          </div>
        ))}
      </div>
      <div className="reports-charts-grid">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="report-panel report-panel-skeleton">
            <div className="skeleton-line skeleton-chart" />
          </div>
        ))}
      </div>
    </main>
  );
}

export default function ReportsPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [filters, setFilters] = useState<ReportsFilters>(DEFAULT_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState<ReportsFilters>(DEFAULT_FILTERS);
  const [tab, setTab] = useState<typeof tabs[number]>("Overview");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [data, setData] = useState<ReportData | null>(null);
  const [options, setOptions] = useState<{ projects: string[]; assignees: string[] }>({ projects: [], assignees: [] });
  const unfiltered = !appliedFilters.project && !appliedFilters.assignees && !appliedFilters.issueId;

  useEffect(() => {
    const controller = new AbortController();
    async function loadReportData() {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({ detail: "1", days: String(appliedFilters.days) });
      params.set("timeZone", Intl.DateTimeFormat().resolvedOptions().timeZone);
      for (const key of ["project", "assignees", "issueId", "from", "to"] as const) {
        if (appliedFilters[key].trim()) params.set(key, appliedFilters[key].trim());
      }
      try {
        const res = await fetch("/api/reports?" + params, { cache: "no-store", signal: controller.signal });
        const json = await res.json() as ReportData & { error?: string };
        if (!res.ok) throw new Error(json.error || "Unable to load reports");
        if (controller.signal.aborted) return;
        setData(json);
        setSelection(null);
        if (unfiltered) setOptions({
          projects: [...new Set(json.issues.map(i => i.project))].sort(),
          assignees: [...new Set(json.issues.map(i => i.assignee))].sort(),
        });
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Unable to load reports");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void loadReportData();
    return () => controller.abort();
  }, [appliedFilters, unfiltered]);

  function applyFilters(event?: FormEvent) {
    event?.preventDefault();
    const trimmed = filters.issueId.trim();
    if (trimmed && (!/^\d+$/.test(trimmed) || Number.parseInt(trimmed, 10) <= 0)) {
      setFormError("Issue ID must be a positive number.");
      return;
    }
    if (filters.from && filters.to && new Date(filters.from).getTime() > new Date(filters.to).getTime()) {
      setFormError("Date range is invalid.");
      return;
    }
    setFormError(null);
    setLoading(true);
    setAppliedFilters({ ...filters });
  }

  function resetFilters() {
    setFormError(null);
    setFilters(DEFAULT_FILTERS);
    setLoading(true);
    setAppliedFilters({ ...DEFAULT_FILTERS });
    setSelection(null);
  }

  if (loading && !data) return <ReportsLoadingShell />;
  const select: SelectIssues = (title, issues) => {
    setSelection({ title, issues });
    requestAnimationFrame(() => document.getElementById("report-queue")?.focus());
  };

  return <main className="dashboard rq" aria-busy={loading}>
    <header className="rq-head">
      <div><p className="kicker">Analytics</p><h1>Issue reports</h1></div>
      {data && <small>Current backlog · {data.today}</small>}
    </header>
    <div className="card rq-toolbar">
      <nav aria-label="Report sections">
        {tabs.map(name => <button key={name} aria-pressed={tab === name}
          onClick={() => { setTab(name); setSelection(null); }}>{name}</button>)}
      </nav>
      <form onSubmit={applyFilters}>
        <select aria-label="Activity window" value={filters.from || filters.to ? "custom" : filters.days}
          onChange={e => {
            if (e.target.value !== "custom") setFilters({ ...filters, days: Number(e.target.value), from: "", to: "" });
          }}>
          {(filters.from || filters.to) && <option value="custom">Custom activity dates</option>}
          {[7, 14, 30, 60, 90].map(n => <option key={n} value={n}>Activity · {n} days</option>)}
        </select>
        <input type="date" aria-label="Activity from" value={filters.from} onChange={e => setFilters({ ...filters, from: e.target.value })} />
        <input type="date" aria-label="Activity to" value={filters.to} onChange={e => setFilters({ ...filters, to: e.target.value })} />
        <input list="rq-projects" aria-label="Project" placeholder="All projects" value={filters.project}
          onChange={e => setFilters({ ...filters, project: e.target.value })} />
        <datalist id="rq-projects">{options.projects.map(n => <option key={n} value={n} />)}</datalist>
        <input list="rq-assignees" aria-label="Assignees" placeholder="All assignees" title="Comma-separated names"
          value={filters.assignees} onChange={e => setFilters({ ...filters, assignees: e.target.value })} />
        <datalist id="rq-assignees">{options.assignees.map(n => <option key={n} value={n} />)}</datalist>
        <input type="number" min={1} aria-label="Redmine issue ID" placeholder="Issue #" value={filters.issueId}
          onChange={e => setFilters({ ...filters, issueId: e.target.value })} />
        <button type="submit" className="btn-primary" disabled={loading}>{loading ? "Loading…" : "Apply"}</button>
        <button type="button" className="rq-link" onClick={resetFilters}>Reset</button>
      </form>
    </div>
    {(formError || error) && <p className="error-banner" role="alert">{formError || error}</p>}
    {data && !loading && !error && <ReportView key={JSON.stringify(appliedFilters)} data={data} tab={tab}
      select={select} selection={selection} clear={() => setSelection(null)} unfiltered={unfiltered} />}
  </main>;
}

function ReportView({ data, tab, select, selection, clear, unfiltered }: {
  data: ReportData; tab: typeof tabs[number]; select: SelectIssues;
  selection: Selection | null; clear: () => void; unfiltered: boolean;
}) {
  const { issues, period, entries, journals } = data;
  const open = issues.filter(i => i.open);
  const done = issues.filter(i => !i.open);
  const overdue = open.filter(i => i.overdue);
  const estimated = open.filter(i => (i.estimated ?? 0) > 0);
  const over = estimated.filter(i => isOverEstimate(i.spent, i.estimated));
  const missing = entries.filter(t => !t.author);
  const time = entries.reduce((sum, t) => sum + t.hours, 0);
  const activity = (title: string, events: { issueId: string }[]) => {
    const ids = new Set(events.map(e => e.issueId));
    select(title, issues.filter(i => ids.has(i.id)));
  };
  const summary = data.activityError ? <p className="rq-notice" role="status">{data.activityError}</p> : <section className="card rq-panel">
    <div className="rq-head"><h2>Activity · {period.start} – {period.end}</h2>
      <small>Compared with {period.previousStart} – {period.previousEnd}</small></div>
    <div className="rq-metrics">
      <button onClick={() => activity("Logged hours", entries)}>Logged hours<strong>{hours(time)}</strong>Previously {hours(period.hours)}</button>
      <button onClick={() => activity("Time entries", entries)}>Time entries<strong>{entries.length}</strong>Previously {period.entries}</button>
      <button onClick={() => activity("Journal updates", journals)}>Journal updates<strong>{journals.length}</strong>Previously {period.updates}</button>
    </div>
    {missing.length > 0 && <p className="rq-notice">Author missing for {hours(missing.reduce((sum, t) => sum + t.hours, 0))} of {hours(time)}. Author totals are incomplete.</p>}
  </section>;
  const queue = <IssueQueue key={selection?.title ?? "open"} selection={selection ?? { title: "Open issues", issues: open }}
    clear={selection ? clear : undefined} />;

  return <>
    {tab === "Overview" && <>
      <section className="card rq-panel">
        <div className="rq-head"><h2>Current backlog</h2><button className="rq-link" onClick={() => select("All issues", issues)}>{issues.length} issues · All dates</button></div>
        <div className="rq-track"><i style={{ width: (100 * open.length / (issues.length || 1)) + "%" }} /></div>
        <div className="rq-head">
          <button onClick={() => select("Open issues", open)}>{open.length} open · {Math.round(100 * open.length / (issues.length || 1))}%</button>
          <button onClick={() => select("In progress", open.filter(i => i.inProgress))}>{open.filter(i => i.inProgress).length} in progress</button>
          <button onClick={() => select("Completed issues", done)}>{done.length} completed</button>
        </div>
      </section>
      <div className="rq-grid">
        <Bars title="Needs attention" total={open.length} select={select} groups={[
          { label: "Overdue", issues: overdue, tone: "rq-risk" },
          { label: "Blocked", issues: open.filter(i => i.blocked), tone: "rq-warning" },
          { label: "Unassigned", issues: open.filter(i => i.assignee === "Unassigned"), tone: "rq-warning" },
          { label: "Stale 30d+", issues: open.filter(i => i.age >= 30) },
          { label: "High priority", issues: open.filter(i => /^(high|urgent|immediate)$/i.test(i.priority)) },
          { label: "Over estimate", issues: over, tone: "rq-risk" },
        ]} />
        <IssueBars title="Issue status" rows={issues} label={i => i.status} select={select} />
      </div>
      <details><summary>How are these counted?</summary>
        <p>Attention groups overlap. Percentages use all open issues. Stale means no issue update for 30 days. High priority includes Urgent and Immediate. Blocked includes waiting, paused and on hold. Completed groups closed, resolved, success and done statuses.</p>
      </details>
      {summary}
      {queue}
      {unfiltered && <BacklogHistory data={data} count={open.length} />}
    </>}
    {tab === "Delivery" && <>
      <div className="rq-head"><h2>Current delivery</h2><small>Open issues · All dates</small></div>
      <div className="rq-grid">
        <IssueBars title="Open by project" rows={open} label={i => i.project} select={select} />
        <IssueBars title="Overdue by project" rows={overdue} label={i => i.project} select={select} />
        <IssueBars title="Workload by assignee" rows={open} label={i => i.assignee} select={select} />
        <IssueBars title="Overdue by parent" rows={overdue} label={i => i.parent} select={select} />
        <IssueBars title="Deadlines" rows={open} label={i => i.deadline} select={select} />
        <IssueBars title="Last issue update" rows={open} label={i => i.age < 7 ? "Under 7 days" : i.age < 30 ? "7–29 days" : i.age <= 90 ? "30–90 days" : "Over 90 days"} select={select} />
        <IssueBars title="Status" rows={open} label={i => i.status} select={select} />
        <IssueBars title="Priority" rows={open} label={i => i.priority} select={select} />
        <IssueBars title="Recorded progress" rows={open} label={i => i.progress} select={select} />
        <IssueBars title="Priority · all issues" rows={issues} label={i => i.priority} select={select} />
      </div>
      {queue}
    </>}
    {tab === "Time & effort" && <>
      {summary}
      {!data.activityError && <>
        <DailyChart data={data} time select={select} />
        <div className="rq-grid">
          <TimeBars title="Hours by project" data={data} label={(_, issue) => issue.project} select={select} />
          <TimeBars title="Hours by activity" data={data} label={t => t.activity} select={select} />
          <TimeBars title="Hours by source" data={data} label={t => t.source} select={select} />
          <TimeBars title="Hours by author" data={data} label={t => t.author || "No author"} select={select} />
        </div>
      </>}
      <section className="card rq-panel">
        <h2>Open issue estimates · All dates</h2>
        <p>Lifetime hours on {estimated.length} estimated issues. <button className="rq-link" onClick={() => select("Over estimate", over)}>{over.length} over estimate</button></p>
        <div className="rq-metrics">
          <button onClick={() => select("Estimated issues", estimated)}>Estimated<strong>{hours(estimated.reduce((sum, i) => sum + i.estimated!, 0))}</strong></button>
          <button onClick={() => select("Estimated issues", estimated)}>Spent<strong>{hours(estimated.reduce((sum, i) => sum + (i.spent ?? 0), 0))}</strong></button>
          <button onClick={() => select("Without estimate", open.filter(i => (i.estimated ?? 0) <= 0))}>Without estimate<strong>{open.length - estimated.length}</strong></button>
        </div>
      </section>
      {selection && queue}
    </>}
    {tab === "Activity" && <>
      {summary}
      {!data.activityError && <DailyChart data={data} select={select} />}
      {selection && queue}
      {!data.activityError && <ActivityFeed data={data} />}
    </>}
  </>;
}
