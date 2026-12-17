import { useState } from "react";
import { ExportButton } from "@/src/components/ExportButton";
import { priorities, statuses, trackers, type Ticket } from "./tickets";
import type { Save } from "./actions";

export function BulkActions({ selected, save, clear }: { selected: Ticket[]; save: Save; clear: () => void }) {
  const [action, setAction] = useState("Complete");
  const ids = selected.map(item => item.id);
  const options = action === "Priority" ? priorities : action === "Status" ? statuses : action === "Tracker" ? trackers : null;
  return (
    <form className="pt-line pt-notice" onSubmit={async event => {
      event.preventDefault();
      const value = String(new FormData(event.currentTarget).get("value") || "");
      if (action === "Delete") {
        if (confirm("Permanently delete " + ids.length + " tickets and their files and time entries?")) await save({ action: "delete", ids });
      } else if (action === "Merge") {
        if (confirm("Keep L-" + selected.find(row => row.id === value)?.localIssueNumber + " and link and archive the other selected tickets? Restore from Archived to undo.")) {
          await save({ action: "merge", ids, target: value });
        }
      } else {
        const changes = {
          Complete: { statusName: "Closed", doneRatio: 100 }, Status: { statusName: value }, Priority: { priority: value },
          Tracker: { tracker: value }, "Due date": { dueDate: value || null }, Snooze: { plan: { snooze: value || null } },
          Archive: { plan: { archived: true } }, Restore: { plan: { archived: false } },
          "Mark triaged": { plan: { triaged: true } }, "Replace tags": { plan: { tags: value } },
        };
        await save({ action: "edit", ids, changes: changes[action as keyof typeof changes] });
      }
    }}>
      <strong>{ids.length} selected</strong>
      <select aria-label="Bulk action" value={action} onChange={event => setAction(event.target.value)}>
        {["Complete", "Status", "Priority", "Tracker", "Due date", "Replace tags", "Mark triaged", "Snooze", "Archive", "Restore", "Merge", "Delete"].map(name =>
          <option key={name} disabled={name === "Merge" && ids.length < 2}>{name}</option>)}
      </select>
      {options && <select key={action} name="value" aria-label={action}>{options.map(name => <option key={name}>{name}</option>)}</select>}
      {action === "Merge" && <label>Keep <select name="value">{selected.map(ticket => <option key={ticket.id} value={ticket.id}>L-{ticket.localIssueNumber}</option>)}</select></label>}
      {["Due date", "Snooze", "Replace tags"].includes(action) &&
        <input key={action} name="value" aria-label={action} placeholder="Comma-separated tags" type={action === "Replace tags" ? "text" : "date"} required />}
      <button disabled={action === "Merge" && ids.length < 2}>Apply</button>
      <ExportButton issues={selected.map(row => ({ ...row, priorityName: row.priority }))} format="csv" />
      <button type="button" onClick={clear}>Clear selection</button>
    </form>
  );
}
