import { useState } from "react";
import { useStoredString } from "@/src/hooks/useStoredPreference";
import { defaults, priorities, statuses, trackers, type Filters, type Ticket } from "./tickets";
import { columns, type Column } from "./ticket-list";

type Props = {
  issues: Ticket[];
  userId: string;
  filters: Filters;
  update: (patch: Partial<Filters>) => void;
  visible: Set<Column>;
  setColumns: (columns: Set<Column>) => void;
};

export function FiltersBar({ issues, userId, filters, update, visible, setColumns }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [stored, setStored] = useStoredString("personal.views." + userId, "[]");
  let saved: { name: string; filters: Filters; columns: Column[] }[];
  try { saved = JSON.parse(stored); } catch { saved = []; }
  const tags = issues.flatMap(row => row.plan.tags?.split(",").map(tag => tag.trim()) ?? []);
  const fields = [
    ["status", "Status", [...statuses, ...issues.map(row => row.statusName)]],
    ["priority", "Priority", [...priorities, ...issues.map(row => row.priority)]],
    ["tracker", "Tracker", [...trackers, ...issues.map(row => row.tracker)]],
    ["source", "Source", ["Manual", "Email", "Redmine"]],
    ["tag", "Tag", tags],
    ["sort", "Sort", ["Created", "Activity", "Priority", "Due date"]],
  ] as const;
  const active = (["search", "status", "priority", "tracker", "source", "tag", "due"] as const).filter(key => filters[key]);
  return <>
    <div className="pt-line pt-filters" data-expanded={expanded}>
      <input id="pt-search" aria-label="Search tickets" placeholder="Search ID, subject or description  /" value={filters.search} onChange={event => update({ search: event.target.value })} />
      <button className="pt-filter-toggle" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>Filters</button>
      {fields.map(([key, label, choices]) =>
        <select aria-label={label} title={label} key={key} value={filters[key]} onChange={event => update({ [key]: event.target.value })}>
          {key !== "sort" && <option value="">{label}</option>}
          {[...new Set(choices)].map(name => name && <option key={name} value={name}>{key === "sort" ? "Sort · " : ""}{name}</option>)}
        </select>)}
      <input type="date" aria-label="Due on" title="Due on" value={filters.due} onChange={event => update({ due: event.target.value })} />
      <button type="button" aria-pressed={filters.group} onClick={() => update({ group: !filters.group })}>Group email</button>
      <details className="pt-options">
        <summary>Views & columns</summary>
        <div>
          {columns.map(name => <label key={name}>
            <input type="checkbox" checked={visible.has(name)} onChange={() => {
              const next = new Set(visible);
              if (visible.has(name)) next.delete(name); else next.add(name);
              setColumns(next);
            }} /> {name}
          </label>)}
          <form className="pt-line" onSubmit={event => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get("name")).trim();
            if (!name) return;
            if (saved.some(item => item.name === name) && !confirm("Replace this saved view?")) return;
            setStored(JSON.stringify([...saved.filter(item => item.name !== name), { name, filters, columns: [...visible] }]));
            event.currentTarget.reset();
          }}>
            <input name="name" placeholder="View name" aria-label="View name" required maxLength={60} />
            <button>Save view</button>
          </form>
          {saved.map(item => <div className="pt-line" key={item.name}>
            <button type="button" onClick={event => {
              update(item.filters);
              setColumns(new Set(item.columns));
              event.currentTarget.closest("details")?.removeAttribute("open");
            }}>{item.name}</button>
            <button type="button" aria-label={"Delete view " + item.name} onClick={() => setStored(JSON.stringify(saved.filter(view => view.name !== item.name)))}>×</button>
          </div>)}
        </div>
      </details>
      <button type="button" onClick={() => update(defaults)}>Reset</button>
    </div>
    {!!active.length && <div className="pt-line">{active.map(key =>
      <button type="button" key={key} onClick={() => update({ [key]: "" })}>{key} · {filters[key]} ×</button>)}</div>}
  </>;
}
