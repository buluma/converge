import { useEffect, useState } from "react";
import type { ReportData, ReportIssue } from "@/app/api/reports/details";
import { hours } from "@/src/lib/report-hours";
import { useStoredString } from "@/src/hooks/useStoredPreference";
import type { SelectIssues } from "./IssueQueue";

type Group = { label: string; issues: ReportIssue[]; value?: number; tone?: string };

export function Bars({ title, groups, total, select, time = false }: {
  title: string; groups: Group[]; total: number; select: SelectIssues; time?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return <section className="card rq-panel">
    <div className="rq-head"><h2>{title}</h2><small>{time ? hours(total) : total + " issues"}</small></div>
    {!groups.length && <p>No matching records.</p>}
    {groups.slice(0, expanded ? groups.length : 7).map(group => {
      const value = group.value ?? group.issues.length;
      const share = total ? 100 * value / total : 0;
      return <button key={group.label} className={"rq-bar " + (group.tone || "")}
        aria-label={group.label + " " + (time ? hours(value) : value) + " · " + Math.round(share) + "%"}
        onClick={() => select(title + " · " + group.label, group.issues)}>
        <span>{group.label}</span><i><i style={{ width: Math.min(100, Math.max(0, share)) + "%" }} /></i>
        <b>{time ? hours(value) : value}</b><small>{share > 0 && share < 1 ? "<1" : Math.round(share)}%</small>
      </button>;
    })}
    {groups.length > 7 && <button className="rq-link" onClick={() => setExpanded(!expanded)}>
      {expanded ? "Show fewer" : "Show all " + groups.length}
    </button>}
  </section>;
}

export function IssueBars({ title, rows, label, select }: {
  title: string; rows: ReportIssue[]; label: (issue: ReportIssue) => string; select: SelectIssues;
}) {
  const map = new Map<string, ReportIssue[]>();
  for (const issue of rows) {
    const key = label(issue);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(issue);
  }
  const groups = Array.from(map, ([label, issues]) => ({ label, issues })).sort((a, b) => b.issues.length - a.issues.length);
  return <Bars title={title} groups={groups} total={rows.length} select={select} />;
}

export function TimeBars({ data, title, label, select }: {
  data: ReportData; title: string; label: (entry: ReportData["entries"][number], issue: ReportIssue) => string; select: SelectIssues;
}) {
  const issues = new Map(data.issues.map(issue => [issue.id, issue]));
  const map = new Map<string, { value: number; issues: Set<ReportIssue> }>();
  for (const entry of data.entries) {
    const issue = issues.get(entry.issueId);
    if (!issue) continue;
    const key = label(entry, issue);
    const group = map.get(key) ?? { value: 0, issues: new Set<ReportIssue>() };
    group.value += entry.hours;
    group.issues.add(issue);
    map.set(key, group);
  }
  const groups = Array.from(map, ([label, group]) => ({ label, value: group.value, issues: [...group.issues] }))
    .sort((a, b) => b.value - a.value);
  return <Bars title={title} time groups={groups} total={groups.reduce((sum, g) => sum + g.value, 0)} select={select} />;
}

export function DailyChart({ data, time, select }: { data: ReportData; time?: boolean; select: SelectIssues }) {
  const [hover, setHover] = useState("");
  const title = time ? "Daily hours" : "Journal updates";
  const points = new Map<string, { value: number; ids: Set<string> }>();
  for (let date = Date.parse(data.period.start); date <= Date.parse(data.period.end); date += 86400000) {
    points.set(new Date(date).toISOString().slice(0, 10), { value: 0, ids: new Set() });
  }
  for (const event of time ? data.entries : data.journals) {
    const point = points.get(event.date);
    if (!point) continue;
    point.value += "hours" in event ? event.hours : 1;
    point.ids.add(event.issueId);
  }
  const max = Math.max(1, ...Array.from(points.values(), p => p.value));
  const format = (value: number) => time ? hours(value) : String(value);
  return <section className="card rq-panel">
    <div className="rq-head"><h2>{title}</h2><small>{hover || "Select a day"}</small></div>
    <div className="rq-plot">
      <div><small>{format(max)}</small><small>0</small></div>
      <div className="rq-chart-scroll">
        <div className="rq-chart-content">
          <div className="rq-days">{Array.from(points, ([date, point]) => {
            const label = date + " · " + format(point.value);
            return <button key={date} title={label} aria-label={label}
              onMouseEnter={() => setHover(label)} onMouseLeave={() => setHover("")}
              onFocus={() => setHover(label)} onBlur={() => setHover("")}
              onClick={() => select(title + " · " + date, data.issues.filter(issue => point.ids.has(issue.id)))}>
              <i style={{ height: (100 * point.value / max) + "%" }} />
            </button>;
          })}</div>
          <div className="rq-axis">
            <small>{data.period.start}</small>
            {points.size > 1 && <small>{data.period.end}</small>}
          </div>
        </div>
      </div>
    </div>
  </section>;
}

export function BacklogHistory({ data, count }: { data: ReportData; count: number }) {
  const [stored, setStored] = useStoredString("reports:backlog:" + data.userId, "");
  useEffect(() => {
    setStored(raw => {
      const days = raw.split(",").filter(item => /^\d{4}-\d\d-\d\d=\d+$/.test(item) && !item.startsWith(data.today));
      return [...days.slice(-364), data.today + "=" + count].join(",");
    });
  }, [data.today, count, setStored]);
  const samples = stored.split(",").filter(Boolean).map(item => item.split("="));
  const max = Math.max(1, ...samples.map(([, value]) => Number(value)));
  return <section className="card rq-panel">
    <h2>Open backlog history</h2>
    <p>Daily counts from unfiltered visits in this browser. Days without a visit are omitted.</p>
    {samples.length < 2 ? <p>Another day is needed to show a trend.</p> :
      <div className="rq-history">{samples.map(([date, value]) => <div key={date}>
        <small>{date}</small><i style={{ width: (100 * Number(value) / max) + "%" }} /><b>{value}</b>
      </div>)}</div>}
  </section>;
}
