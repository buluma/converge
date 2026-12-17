"use client";

import {
  dueInDays,
  issueDisplayId,
  issueNumericId as toIssueNumericId,
  issueRouteId,
  issueUrgency,
  isOpenStatus,
  isInProgressStatus,
  isDoneStatus,
  isBlockedStatus,
  latestIssueActivityTimestamp,
  redmineIssueUrl,
} from "@/src/lib/issue-utils";
import type { Issue, StatusCatalog } from "@/src/types/dashboard";
import { useEffect, useState } from "react";
import { useI18n } from "@/src/components/I18nProvider";

import type { ColumnKey } from "@/src/components/ColumnPicker";

export interface IssueQueueRowCallbacks {
  onSelect: (issueId: number | string) => void;
  onOpenInNewTab: (issue: Issue) => void;
  onPrefetch: (routeId: string) => void;
  onToggleSelection: (issueNumericId: number) => void;
  onStatusChange: (issue: Issue, statusId: number) => void;
  onLoadAllowedStatuses: (issueNumericId: number) => void;
  onHoverEnter: (issue: Issue, anchor: HTMLElement) => void;
  onHoverLeave: () => void;
}

interface IssueQueueRowProps extends IssueQueueRowCallbacks {
  issue: Issue;
  selected: boolean;
  inBulkSelection: boolean;
  statuses: StatusCatalog[];
  allowedStatusIds?: number[];
  statusUpdating?: boolean;
  visibleColumns: Set<ColumnKey>;
}

export function IssueQueueRow({
  issue,
  selected,
  inBulkSelection,
  statuses,
  allowedStatusIds,
  statusUpdating = false,
  visibleColumns,
  onSelect,
  onOpenInNewTab,
  onPrefetch,
  onToggleSelection,
  onStatusChange,
  onLoadAllowedStatuses,
  onHoverEnter,
  onHoverLeave,
}: IssueQueueRowProps) {
  const { t, formatDate } = useI18n();
  const [hasMounted, setHasMounted] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  const urgency = issueUrgency(issue);
  const activityTimestamp = latestIssueActivityTimestamp(issue);
  const issueNumericId = toIssueNumericId(issue.redmineIssueId);
  const routeId = issueNumericId ?? issue.id;
  const days = hasMounted ? dueInDays(issue.dueDate) : null;
  const dueLabel = days === null || urgency === "done" ? null
    : days < 0 ? t("queue.dueLabelOverdue", { count: -days }, "{count}d overdue")
    : days === 0 ? t("queue.dueLabelToday", "Today") : days === 1 ? t("queue.dueLabelTomorrow", "Tomorrow")
    : days <= 7 ? t("queue.dueLabelInDays", { count: days }, "In {count} days") : null;
  const owner = issue.assignedToName?.trim();
  const selectableStatuses =
    allowedStatusIds && allowedStatusIds.length > 0
      ? statuses.filter((s) => allowedStatusIds.includes(s.id))
      : statuses;

  useEffect(() => {
    // Relative time depends on the client clock, so defer it until after
    // hydration to keep the server and first client render deterministic.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHasMounted(true);
    setNow(Date.now());
  }, []);

  const activityDate = new Date(activityTimestamp);
  const activityLabel = formatDate(activityDate, { dateStyle: "medium", timeStyle: "short" });
  const diffMinutes = now === null ? 0 : Math.max(0, Math.floor((now - activityDate.getTime()) / 60000));
  const activityRelativeLabel =
    diffMinutes < 60
      ? t("personalTickets.timeAgo.m", { count: Math.max(diffMinutes, 1) })
      : diffMinutes < 1440
        ? t("personalTickets.timeAgo.h", { count: Math.floor(diffMinutes / 60) })
        : t("personalTickets.timeAgo.d", { count: Math.floor(diffMinutes / 1440) });

  return (
    <tr
      className={`issue-row ${selected ? "selected" : ""}`}
      tabIndex={0}
      onMouseEnter={() => onPrefetch(issueRouteId(issue))}
      onKeyDownCapture={event => {
        if ((event.target as HTMLElement).closest("select,input")) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        const row = event.currentTarget;
        const next = event.key === "ArrowUp" ? row.previousElementSibling : row.nextElementSibling;
        if (next instanceof HTMLElement) {
          event.preventDefault();
          next.focus();
        }
      }}
      onKeyDown={(event) => {
        const target = event.target as HTMLElement;
        if (["INPUT", "SELECT", "TEXTAREA", "BUTTON", "A"].includes(target.tagName)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          if (event.shiftKey) onOpenInNewTab(issue);
          else onSelect(routeId);
        } else if (event.key === " ") {
          event.preventDefault();
          if (issueNumericId !== null) onToggleSelection(issueNumericId);
        }
      }}
    >
      <td onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          checked={inBulkSelection}
          onChange={() => {
            if (issueNumericId) onToggleSelection(issueNumericId);
          }}
          aria-label={`Select issue ${issueDisplayId(issue)}`}
          disabled={!issueNumericId}
        />
      </td>
      <td className="issue-source" title={issueNumericId ? "Redmine" : "Local"}>
        {issueNumericId && redmineIssueUrl(issue) ? (
          <a
            className="redmine-issue-link compact"
            href={redmineIssueUrl(issue) ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
          >
            {issueDisplayId(issue)}
          </a>
        ) : (
          <span className="redmine-issue-link compact">{issueDisplayId(issue)}</span>
        )}
      </td>
      <td>
        <div className="subject-cell">
          <button
            type="button"
            className="issue-subject-button"
            onMouseEnter={event => onHoverEnter(issue, event.currentTarget)}
            onMouseLeave={onHoverLeave}
            onFocus={event => onHoverEnter(issue, event.currentTarget)}
            onBlur={onHoverLeave}
            onClick={() => { onHoverLeave(); onSelect(routeId); }}
            aria-label={`Open ${issueDisplayId(issue)} ${issue.subject}`}
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.shiftKey) {
                event.preventDefault();
                onOpenInNewTab(issue);
              } else if (event.key === "Enter") {
                event.preventDefault();
                onSelect(routeId);
              } else if (event.key === " ") {
                event.preventDefault();
                if (issueNumericId !== null) onToggleSelection(issueNumericId);
              }
            }}
          >
            {issue.subject}
          </button>
          {issue.githubLinks.length > 0 && (
            <span className="subject-meta" title="GitHub links">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-label="GitHub links">
                <path d="M8 21v-3c-4 1-4-2-6-2m14 5v-4c0-1-.5-2-1-2 4-.5 6-2 6-6 0-2-1-3-2-4l-.2-3-4 2a14 14 0 0 0-6 0L5 2v3C4 6 3 7 3 9c0 4 2 5.5 6 6-.6.6-1 1.5-1 3" />
              </svg> {issue.githubLinks.length}
            </span>
          )}
          {issue.attachments.length > 0 && (
            <span className="subject-meta">Attachments: {issue.attachments.length}</span>
          )}
          {issue.relations.length > 0 && (
            <span className="subject-meta">Relations: {issue.relations.length}</span>
          )}
          {/* Keep the overdue/soon signal visible when the Due column is hidden. */}
          {!visibleColumns.has("due") && dueLabel && (urgency === "overdue" || urgency === "soon") && (
            <span className={`urgency-pill ${urgency}`}>{dueLabel}</span>
          )}
        </div>
      </td>
      <td>
        {owner ? (
          <span className="owner" title={owner}>
            <span aria-hidden="true">{owner.split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase()}</span>
            <span className="sr-only">{owner}</span>
          </span>
        ) : "—"}
      </td>
      <td onClick={(e) => e.stopPropagation()}>
        <div className="status-cell">
          <select
            className="status-select"
            data-tone={isDoneStatus(issue.statusName) ? "done" : isBlockedStatus(issue.statusName) ? "blocked" : isInProgressStatus(issue.statusName) ? "progress" : "open"}
            value={issue.statusId}
            onChange={(e) => onStatusChange(issue, Number(e.target.value))}
            onFocus={() => {
              if (issueNumericId) onLoadAllowedStatuses(issueNumericId);
            }}
            disabled={!issueNumericId || statusUpdating}
            aria-busy={statusUpdating}
            aria-label={statusUpdating ? `Saving status for ${issueDisplayId(issue)}` : `Status for ${issueDisplayId(issue)}`}
          >
            {!selectableStatuses.some(status => status.id === issue.statusId) && (
              <option disabled hidden value={issue.statusId}>{issue.statusName}</option>
            )}
            {selectableStatuses.map((status) => (
              <option key={status.id} value={status.id}>
                {status.name}
              </option>
            ))}
          </select>
          {statusUpdating && <span className="status-saving" role="status">Saving…</span>}
          <span
            className={`status-dot ${isOpenStatus(issue.statusName) ? "dot-open" : ""} ${isDoneStatus(issue.statusName) ? "dot-done" : ""} ${isBlockedStatus(issue.statusName) ? "dot-blocked" : ""} ${isInProgressStatus(issue.statusName) ? "dot-progress" : ""}`}
            role="img"
            aria-label={`Status: ${issue.statusName ?? "unknown"}`}
          />
          {isBlockedStatus(issue.statusName) && (
            // The Blocked quick-filter bucket also catches "on hold"/"waiting"
            // statuses (see isBlockedStatus), which don't say "blocked"
            // anywhere on the status pill itself — this makes that visible.
            <span className="blocked-pill" title={`Counted as blocked: status is "${issue.statusName}"`}>
              blocked
            </span>
          )}
        </div>
      </td>
      {visibleColumns.has("priority") && (
        <td>
          <span
            className={`priority-badge priority-${(issue.priority ?? "").toLowerCase().replace(/\s+/g, "-")}`}
          >
            {issue.priority ?? "-"}
          </span>
        </td>
      )}
      {visibleColumns.has("due") && (
        <td className={urgency === "overdue" ? "due-overdue" : urgency === "soon" ? "due-soon" : ""}>
          {issue.dueDate ? (
            <time className={`due-badge ${urgency}`} dateTime={issue.dueDate} title={new Date(issue.dueDate).toLocaleDateString()}>
              {dueLabel ?? new Date(issue.dueDate).toLocaleDateString()}
            </time>
          ) : (
            "-"
          )}
        </td>
      )}
      {visibleColumns.has("progress") && (
        <td title={t("queue.reportedProgressHint", "Reported progress is independent of status")}>
          {issue.doneRatio == null ? "—" : (
            <span className="reported-progress">
              <progress max={100} value={issue.doneRatio} aria-label={t("queue.reportedProgress", "Reported progress")} />{issue.doneRatio}%
            </span>
          )}
        </td>
      )}
      {visibleColumns.has("updated") && (
        <td>
          <time dateTime={activityTimestamp} title={activityLabel}>
            {hasMounted ? activityRelativeLabel : activityLabel}
          </time>
        </td>
      )}
    </tr>
  );
}
