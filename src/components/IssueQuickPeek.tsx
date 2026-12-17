"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent, type ReactNode } from "react";
import { MarkdownBlock } from "@/src/components/MarkdownBlock";
import { ModalDialog } from "@/src/components/ModalDialog";
import { useI18n } from "@/src/components/I18nProvider";
import { isDoneStatus, redmineIssueUrl, issueDisplayId, dueInDays } from "@/src/lib/issue-utils";
import { useStoredString } from "@/src/hooks/useStoredPreference";
import type { Issue } from "@/src/types/dashboard";

const PANEL_WIDTH_KEY = "converge.issueQuickPeek.width";
const DEFAULT_PANEL_WIDTH = 560;
const MIN_PANEL_WIDTH = 360;
const MOBILE_VIEWPORT_WIDTH = 640;
const MIN_BACKDROP_WIDTH = 48;
const KEYBOARD_RESIZE_STEP = 24;

function subscribeToViewport(onResize: () => void) {
  window.addEventListener("resize", onResize);
  return () => window.removeEventListener("resize", onResize);
}

function IssueQuickPeekPanel({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const { t } = useI18n();
  const viewportWidth = useSyncExternalStore(subscribeToViewport, () => window.innerWidth, () => 0);
  // The shared preference hook keeps open tabs in step and falls back to memory when storage is unavailable.
  const [savedWidth, setSavedWidth] = useStoredString(PANEL_WIDTH_KEY, String(DEFAULT_PANEL_WIDTH));
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  const parsedWidth = Number(savedWidth);
  const preferredWidth = Number.isFinite(parsedWidth) && parsedWidth >= MIN_PANEL_WIDTH ? parsedWidth : DEFAULT_PANEL_WIDTH;
  const canResize = viewportWidth > MOBILE_VIEWPORT_WIDTH;
  const maxWidth = viewportWidth - MIN_BACKDROP_WIDTH;
  const clampWidth = (width: number) => Math.max(MIN_PANEL_WIDTH, Math.min(maxWidth, width));
  const width = clampWidth(dragWidth ?? preferredWidth);

  function saveWidth(nextWidth: number) {
    setSavedWidth(String(nextWidth));
  }

  function getDragWidth(event: PointerEvent<HTMLDivElement>) {
    const currentDrag = drag.current;
    if (!canResize || currentDrag?.pointerId !== event.pointerId) return null;
    return clampWidth(currentDrag.startWidth + currentDrag.startX - event.clientX);
  }

  function cancelResize(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragWidth(null);
  }

  return (
    <ModalDialog
      open
      onClose={onClose}
      labelledBy="issue-quick-peek-title"
      backdropClassName="peek-backdrop"
      dialogClassName="peek-panel"
      dialogStyle={viewportWidth ? { width: canResize ? width : "100%" } : undefined}
    >
      {children}
      <div
        className="peek-resize-handle"
        role="separator"
        hidden={!canResize}
        tabIndex={canResize ? 0 : -1}
        aria-label={t("peek.resizePanel", "Resize ticket panel")}
        title={t("peek.resizeHint", "Drag to resize, double-click to reset")}
        aria-controls="issue-quick-peek-body"
        aria-orientation="vertical"
        aria-valuemin={MIN_PANEL_WIDTH}
        aria-valuemax={maxWidth}
        aria-valuenow={width}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
        }}
        onPointerMove={(event) => {
          const nextWidth = getDragWidth(event);
          if (nextWidth !== null) setDragWidth(nextWidth);
        }}
        onPointerUp={(event) => {
          const nextWidth = getDragWidth(event);
          if (nextWidth !== null && nextWidth !== drag.current?.startWidth) saveWidth(nextWidth);
          cancelResize(event);
        }}
        onDoubleClick={() => saveWidth(DEFAULT_PANEL_WIDTH)}
        onPointerCancel={cancelResize}
        onLostPointerCapture={cancelResize}
        onKeyDown={(event) => {
          let nextWidth: number;
          switch (event.key) {
            case "ArrowLeft": nextWidth = width + KEYBOARD_RESIZE_STEP; break;
            case "ArrowRight": nextWidth = width - KEYBOARD_RESIZE_STEP; break;
            case "Home": nextWidth = MIN_PANEL_WIDTH; break;
            case "End": nextWidth = maxWidth; break;
            default: return;
          }
          event.preventDefault();
          nextWidth = clampWidth(nextWidth);
          if (nextWidth !== width) saveWidth(nextWidth);
        }}
      />
    </ModalDialog>
  );
}

type Props = {
  issueId: number | string | null;
  onClose: () => void;
  onOpenFullPage: (issue: Issue) => void;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
};

export function IssueQuickPeek({ issueId, onClose, onOpenFullPage, onPrev, onNext, hasPrev, hasNext }: Props) {
  const { t } = useI18n();
  const [issue, setIssue] = useState<Issue | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!issueId) {
      // Reset on close — issueId is an external prop signal, not derivable
      // state (issue/error are independently set by the fetch below too).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setIssue(null);
      setError(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setIssue(null);

    setLoading(true);
    setError(null);
    fetch(`/api/issues/${encodeURIComponent(issueId)}`, { signal })
      .then((r) => r.json())
      .then((data) => {
        if (signal.aborted) return;
        if (data.issue) setIssue(data.issue as Issue);
        else setError("Issue not found");
      })
      .catch(() => { if (!signal.aborted) setError("Failed to load issue"); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [issueId]);

  useEffect(() => {
    if (!issueId) return;
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) return;
      if (e.key === "Escape") { onClose(); return; }
      if ((e.key === "j" || e.key === "ArrowDown") && hasNext && onNext) { e.preventDefault(); onNext(); return; }
      if ((e.key === "k" || e.key === "ArrowUp") && hasPrev && onPrev) { e.preventDefault(); onPrev(); return; }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [issueId, onClose, onNext, onPrev, hasNext, hasPrev]);

  if (!issueId) return null;

  const due = issue && !isDoneStatus(issue.statusName) ? dueInDays(issue.dueDate) : null;
  const dueBadge =
    due === null ? null :
    due < 0 ? <span className="peek-badge badge-overdue">{t("peek.overdue", { days: Math.abs(due) }, "Overdue {days}d")}</span> :
    due === 0 ? <span className="peek-badge badge-today">{t("peek.dueToday", "Due today")}</span> :
    due <= 3 ? <span className="peek-badge badge-soon">{t("peek.dueIn", { days: due }, "Due in {days}d")}</span> : null;

  const recentJournals = issue?.journals
    .filter((j) => j.notes?.trim())
    .slice(-3)
    .reverse() ?? [];

  return (
    <>
      <IssueQuickPeekPanel onClose={onClose}>
        <div className="peek-header">
          <span id="issue-quick-peek-title" className="sr-only">{t("peek.title", "Issue quick peek")}</span>
          <div className="peek-header-meta">
            {issue && (
              <span className="peek-issue-id">{issueDisplayId(issue)}</span>
            )}
            {issue?.projectName && (
              <span className="peek-project">{issue.projectName}</span>
            )}
          </div>
          <div className="peek-header-actions">
            {(onPrev || onNext) && (
              <div className="peek-nav" role="group" aria-label={t("peek.navigate", "Navigate issues")}>
                <button
                  type="button"
                  className="peek-nav-btn"
                  onClick={onPrev}
                  disabled={!hasPrev}
                  aria-label={t("peek.previous", "Previous issue")}
                  title={t("peek.previousHint", "Previous (k / ↑)")}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="peek-nav-btn"
                  onClick={onNext}
                  disabled={!hasNext}
                  aria-label={t("peek.next", "Next issue")}
                  title={t("peek.nextHint", "Next (j / ↓)")}
                >
                  ↓
                </button>
              </div>
            )}
            {issue && (
              <button
                type="button"
                className="secondary-button peek-fullpage-btn"
                onClick={() => onOpenFullPage(issue)}
                title={t("peek.fullPageHint", "Open full page")}
              >
                ↗ {t("peek.fullPage", "Full page")}
              </button>
            )}
            <button
              type="button"
              className="peek-close"
              onClick={onClose}
              aria-label={t("common.close", "Close")}
            >
              ✕
            </button>
          </div>
        </div>

        <div id="issue-quick-peek-body" className="peek-body">
          {loading && (
            <div className="peek-loading">
              <span className="peek-spinner" />
              <span>{t("common.loading", "Loading…")}</span>
            </div>
          )}

          {error && !loading && (
            <p className="peek-error">{error === "Issue not found" ? t("peek.notFound", "Issue not found") : t("peek.loadFailed", "Failed to load issue")}</p>
          )}

          {issue && !loading && (
            <>
              <h2 className="peek-subject">{issue.subject}</h2>

              <div className="peek-chips">
                <span className="peek-chip chip-status">{issue.statusName}</span>
                {issue.priority && (
                  <span className="peek-chip chip-priority">{issue.priority}</span>
                )}
                {issue.tracker && (
                  <span className="peek-chip chip-tracker">{issue.tracker}</span>
                )}
                {dueBadge}
              </div>

              <dl className="peek-meta-grid">
                {issue.assignedToName && (
                  <>
                    <dt>{t("issues.assignee", "Assigned")}</dt>
                    <dd>{issue.assignedToName}</dd>
                  </>
                )}
                {issue.dueDate && (
                  <>
                    <dt>{t("issues.dueDate", "Due")}</dt>
                    <dd>{new Date(issue.dueDate).toLocaleDateString()}</dd>
                  </>
                )}
                {issue.estimatedHours != null && (
                  <>
                    <dt>{t("issues.estimatedHours", "Estimate")}</dt>
                    <dd>{issue.estimatedHours}h</dd>
                  </>
                )}
                {issue.doneRatio != null && (
                  <>
                    <dt>{t("issues.progress", "Progress")}</dt>
                    <dd>
                      <div className="peek-progress-track">
                        <span className="peek-progress-fill" style={{ width: `${issue.doneRatio}%` }} />
                      </div>
                      <span className="peek-progress-label">{issue.doneRatio}%</span>
                    </dd>
                  </>
                )}
              </dl>

              {issue.description && (
                <section className="peek-section">
                  <h3 className="peek-section-title">{t("issues.description", "Description")}</h3>
                  <div className="peek-description">
                    <MarkdownBlock
                      content={issue.description}
                      attachments={issue.attachments}
                      issueId={issue.redmineIssueId ?? undefined}
                    />
                  </div>
                </section>
              )}

              {recentJournals.length > 0 && (
                <section className="peek-section">
                  <h3 className="peek-section-title">
                    {t("peek.recentComments", "Recent comments")}
                    {issue.journals.filter((j) => j.notes?.trim()).length > 3 && (
                      <span className="peek-section-more">
                        {issue.journals.filter((j) => j.notes?.trim()).length - 3} more on full page
                      </span>
                    )}
                  </h3>
                  <div className="peek-journal-list">
                    {recentJournals.map((j) => (
                      <div key={j.id} className="peek-journal-item">
                        <p className="peek-journal-meta">
                          <strong>{j.author ?? "Unknown"}</strong>
                          <span>{new Date(j.createdOnRemote).toLocaleString()}</span>
                        </p>
                        <MarkdownBlock
                          content={j.notes ?? ""}
                          attachments={issue.attachments}
                          issueId={issue.redmineIssueId ?? undefined}
                        />
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {issue.githubLinks.length > 0 && (
                <section className="peek-section">
                  <h3 className="peek-section-title">{t("peek.githubLinks", "GitHub links")}</h3>
                  <ul className="peek-gh-list">
                    {issue.githubLinks.map((link) => (
                      <li key={link.id}>
                        <a href={link.url} target="_blank" rel="noopener noreferrer">
                          {link.title ?? link.repositoryFullName}
                          {link.githubPrNumber ? ` #PR-${link.githubPrNumber}` : ""}
                          {link.githubIssueNumber ? ` #${link.githubIssueNumber}` : ""}
                        </a>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {issue.redmineIssueId !== null && redmineIssueUrl(issue) && (
                <div className="peek-footer">
                  <a
                    href={redmineIssueUrl(issue) ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="peek-redmine-link"
                  >
                    {t("peek.viewInRedmine", "View in Redmine")} ↗
                  </a>
                </div>
              )}
            </>
          )}
        </div>
      </IssueQuickPeekPanel>
    </>
  );
}
