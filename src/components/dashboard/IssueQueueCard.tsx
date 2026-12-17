"use client";

import { useI18n } from "@/src/components/I18nProvider";
import { ColumnPicker, type ColumnKey } from "@/src/components/ColumnPicker";
import { ExportButton } from "@/src/components/ExportButton";
import { useStoredString } from "@/src/hooks/useStoredPreference";
import { SkeletonTable } from "@/src/components/SkeletonTable";
import { PAGE_SIZE_OPTIONS } from "@/src/hooks/usePageSize";
import { issueNumericId as toIssueNumericId } from "@/src/lib/issue-utils";
import type { Issue, StatusCatalog } from "@/src/types/dashboard";
import { IssueQueueRow } from "@/src/components/dashboard/IssueQueueRow";

export interface IssueQueueSummary {
  open: number;
  inProgress: number;
  blocked: number;
  overdue: number;
  stale: number;
  dueToday: number;
  totalVisible: number;
}

export interface PriorityOption {
  id: number;
  name: string;
}

interface IssueQueueCardProps {
  loading: boolean;
  refreshError?: string | null;
  onRetryRefresh?: () => void;
  visibleIssues: Issue[];
  summary: IssueQueueSummary;

  issueQueueOpen: boolean;
  onToggleIssueQueueOpen: () => void;

  selectedIssueIds: number[];
  onClearBulkSelection: () => void;
  statuses: StatusCatalog[];
  bulkStatusId: number;
  onBulkStatusIdChange: (id: number) => void;
  bulkPriorityId: number;
  onBulkPriorityIdChange: (id: number) => void;
  computedPriorityOptions: PriorityOption[];
  bulkUpdating: boolean;
  onUpdateBulkStatus: () => void;
  onUpdateBulkPriority: () => void;
  onUpdateBulkMarkDone: () => void;

  statusFilter: string;
  onStatusFilterChange: (value: string) => void;
  onResetPage: () => void;

  priorityFilter: string;
  search: string;
  showFavoritesOnly: boolean;
  onShowFavoritesOnlyChange: (value: boolean) => void;
  assignedToMe: boolean;
  onAssignedToMeChange: (value: boolean) => void;

  onOpenIssueCreateModal: () => void;
  visibleColumns: Set<ColumnKey>;
  onVisibleColumnsChange: (columns: Set<ColumnKey>) => void;
  selectedProject: string | null;

  onSelectIssueId: (id: number | string | null) => void;
  selectedAllVisible: boolean;
  onToggleSelectAllVisible: () => void;
  onSort: (column: string) => void;
  getSortIndicator: (column: string) => string;
  allowedStatusIdsByIssue: Record<number, number[]>;
  statusUpdatingIssueIds?: Set<number>;
  selectedIssueId: number | string | null;

  page: number;
  onPageChange: (updater: number | ((current: number) => number)) => void;
  pageSize: number;
  onPageSizeChange: (size: number) => void;
  total: number;

  onOpenInNewTab: (issue: Issue) => void;
  onPrefetchIssue: (routeId: string | number | null | undefined) => void;
  onToggleIssueSelection: (id: number) => void;
  onUpdateStatus: (issue: Issue, statusId: number) => void;
  onLoadAllowedStatuses: (id: number) => void;
  onHoverEnter: (issue: Issue, anchor: HTMLElement) => void;
  onHoverLeave: () => void;
}

export function IssueQueueCard({
  loading,
  refreshError = null,
  onRetryRefresh,
  visibleIssues,
  summary,
  issueQueueOpen,
  onToggleIssueQueueOpen,
  selectedIssueIds,
  onClearBulkSelection,
  statuses,
  bulkStatusId,
  onBulkStatusIdChange,
  bulkPriorityId,
  onBulkPriorityIdChange,
  computedPriorityOptions,
  bulkUpdating,
  onUpdateBulkStatus,
  onUpdateBulkPriority,
  onUpdateBulkMarkDone,
  statusFilter,
  onStatusFilterChange,
  onResetPage,
  priorityFilter,
  search,
  showFavoritesOnly,
  onShowFavoritesOnlyChange,
  assignedToMe,
  onAssignedToMeChange,
  onOpenIssueCreateModal,
  visibleColumns,
  onVisibleColumnsChange,
  selectedProject,
  onSelectIssueId,
  selectedAllVisible,
  onToggleSelectAllVisible,
  onSort,
  getSortIndicator,
  allowedStatusIdsByIssue,
  statusUpdatingIssueIds = new Set(),
  selectedIssueId,
  page,
  onPageChange,
  pageSize,
  onPageSizeChange,
  total,
  onOpenInNewTab,
  onPrefetchIssue,
  onToggleIssueSelection,
  onUpdateStatus,
  onLoadAllowedStatuses,
  onHoverEnter,
  onHoverLeave,
}: IssueQueueCardProps) {
  const { t } = useI18n();
  const [density, setDensity] = useStoredString("converge.queue.density", "compact");
  const maxPage = Math.max(1, Math.ceil(visibleIssues.length / pageSize));
  const safePage = Math.min(page, maxPage);
  const hasQueueFilters = Boolean(selectedProject || statusFilter || priorityFilter || search || showFavoritesOnly || assignedToMe);

  return (
    <article id="issue-queue" className="card issues-panel" data-density={density}>
      <div className="collapsible-head">
        <div>
          <h2>{t('queue.title')}</h2>
          <p className="muted" aria-live="polite" aria-atomic="true">
            {loading ? t('hero.refreshing') : t('queue.loaded', { count: visibleIssues.length })}
          </p>
        </div>
        <div className="queue-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={onToggleIssueQueueOpen}
            aria-label={issueQueueOpen ? t("queue.collapse", "Collapse") : t("queue.expand", "Expand")} aria-expanded={issueQueueOpen}
            aria-controls="issue-queue-content"
          >
            <span aria-hidden="true">{issueQueueOpen ? "⌃" : "⌄"}</span>
          </button>
        </div>
      </div>
      {refreshError && !loading && (
        <div className="queue-refresh-error" role="alert" aria-live="assertive">
          <span>
            {visibleIssues.length > 0
              ? t('queue.staleResults', 'Showing the last successful results. Refresh failed.')
              : t('queue.refreshFailed', 'Unable to load issues.')}
            <span className="queue-refresh-error-detail"> {refreshError}</span>
          </span>
          {onRetryRefresh && (
            <button type="button" className="secondary-button" onClick={onRetryRefresh}>
              {t('common.retry', 'Retry')}
            </button>
          )}
        </div>
      )}

      {issueQueueOpen ? (
        <div id="issue-queue-content" className="issue-queue-content">
          {selectedIssueIds.length === 0 ? (
            <p className="muted bulk-toolbar-hint">
              {t('queue.bulkHint', 'Select issues to bulk-edit.')}
              {summary.dueToday > 0 ? ` • Due today: ${summary.dueToday}` : ""}
            </p>
          ) : (
            <div className="bulk-toolbar" role="region" aria-label="Bulk actions" aria-busy={bulkUpdating}>
              <p className="muted bulk-selection-summary" aria-live="polite">
                Selected: <strong>{selectedIssueIds.length}</strong>
                {summary.dueToday > 0 ? ` • Due today: ${summary.dueToday}` : ""}
              </p>
              <div className="bulk-controls">
                <div className="bulk-action-group">
                <label className="inline-field">
                  {t("queue.bulkStatus")}
                  <select value={bulkStatusId} onChange={(e) => onBulkStatusIdChange(Number(e.target.value))}>
                    <option value={0}>—</option>
                    {statuses.map((status) => (
                      <option key={status.id} value={status.id}>
                        {status.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={onUpdateBulkStatus}
                  disabled={bulkUpdating || bulkStatusId <= 0}
                >
                  {bulkUpdating ? "Applying..." : "Apply status"}
                </button>
                </div>
                <div className="bulk-action-group">
                <label className="inline-field">
                  {t("issues.priority")}
                  <select value={bulkPriorityId} onChange={(e) => onBulkPriorityIdChange(Number(e.target.value))}>
                    <option value={0}>—</option>
                    {computedPriorityOptions.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={onUpdateBulkPriority}
                  disabled={bulkUpdating || bulkPriorityId <= 0}
                >
                  {bulkUpdating ? "Applying..." : "Apply priority"}
                </button>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={onUpdateBulkMarkDone}
                  disabled={bulkUpdating}
                  title="Set progress to 100% on all selected"
                >
                  {t("queue.markDone", "Mark 100%")}
                </button>
                <button type="button" className="secondary-button" onClick={onClearBulkSelection}>
                  Clear Selection
                </button>
              </div>
            </div>
          )}

          <div className="queue-tools">
            <button type="button" aria-pressed={!statusFilter} onClick={() => { onStatusFilterChange(""); onResetPage(); }}>All ({summary.totalVisible})</button>
            <button type="button" aria-pressed={assignedToMe} onClick={() => { onAssignedToMeChange(!assignedToMe); onResetPage(); }}>{t("queue.myWork", "My work")}</button>
            <button type="button" aria-pressed={statusFilter === "@attention"} onClick={() => { onStatusFilterChange(statusFilter === "@attention" ? "" : "@attention"); onResetPage(); }}>{t("queue.needsAttention", "Needs attention")}</button>
            <button type="button" aria-pressed={showFavoritesOnly} onClick={() => { onShowFavoritesOnlyChange(!showFavoritesOnly); onResetPage(); }}>{t("queue.favorites", "Favorites")}</button>
            <select aria-label={t("queue.rowDensity", "Row density")} value={density} onChange={event => setDensity(event.target.value)}>
              <option value="compact">{t("queue.densityCompact", "Compact")}</option>
              <option value="comfortable">{t("queue.densityComfortable", "Comfortable")}</option>
            </select>
            <ColumnPicker visibleColumns={visibleColumns} onChange={onVisibleColumnsChange} />
            <ExportButton issues={visibleIssues} format="csv" />
            <ExportButton issues={visibleIssues} format="print" />
            <button type="button" className="new-issue-btn" onClick={onOpenIssueCreateModal}>{t("queue.newIssue")}</button>
          </div>

          {(
            <>
            <div key={safePage} className="issues-table-scroll" role="region" aria-label={t('queue.title')} tabIndex={0}>
            <table className="issues-table" aria-label={t('queue.title')}>
              <thead>
              <tr>
                <th scope="col">
                  <input
                    type="checkbox"
                    checked={selectedAllVisible}
                    onChange={onToggleSelectAllVisible}
                    aria-label="Select all visible issues"
                  />
                </th>
                <th scope="col">{t('queue.colId')}</th>
                <th scope="col">{t('queue.colSubject')}</th>
                <th scope="col">{t("queue.colOwner", "Owner")}</th>
                <th scope="col">{t('queue.colStatus')}</th>
                {visibleColumns.has("priority") && (
                  <th
                    scope="col"
                    className="sortable-header"
                    aria-sort={getSortIndicator("priority").includes("▲") ? "ascending" : getSortIndicator("priority").includes("▼") ? "descending" : "none"}
                  >
                    <button type="button" className="table-sort-button" onClick={() => onSort("priority")}>
                      Priority{getSortIndicator("priority")}
                    </button>
                  </th>
                )}
                {visibleColumns.has("due") && (
                  <th
                    scope="col"
                    className="sortable-header"
                    aria-sort={getSortIndicator("due").includes("▲") ? "ascending" : getSortIndicator("due").includes("▼") ? "descending" : "none"}
                  >
                    <button type="button" className="table-sort-button" onClick={() => onSort("due")}>
                      Due{getSortIndicator("due")}
                    </button>
                  </th>
                )}
                {visibleColumns.has("progress") && <th scope="col">{t('queue.colProgress')}</th>}
                {visibleColumns.has("updated") && (
                  <th
                    scope="col"
                    className="sortable-header"
                    aria-sort={getSortIndicator("updated").includes("▲") ? "ascending" : getSortIndicator("updated").includes("▼") ? "descending" : "none"}
                  >
                    <button type="button" className="table-sort-button" onClick={() => onSort("updated")}>
                      {t('drawer.activity')}{getSortIndicator("updated")}
                    </button>
                  </th>
                )}
              </tr>
              </thead>
              <tbody>
              {loading && <SkeletonTable rows={8} columns={6} />}
              {!loading && (() => {
                const filtered = visibleIssues;
                const start = (safePage - 1) * pageSize;
                const paged = filtered.slice(start, start + pageSize);
                return paged.map((issue) => {
                  const issueNumericId = toIssueNumericId(issue.redmineIssueId);
                  return (
                    <IssueQueueRow
                      key={issue.id}
                      issue={issue}
                      selected={selectedIssueId === (issueNumericId ?? issue.id)}
                      inBulkSelection={
                        issueNumericId ? selectedIssueIds.includes(issueNumericId) : false
                      }
                      statuses={statuses}
                      allowedStatusIds={
                        issueNumericId ? allowedStatusIdsByIssue[issueNumericId] : undefined
                      }
                      statusUpdating={issueNumericId !== null && statusUpdatingIssueIds.has(issueNumericId)}
                      visibleColumns={visibleColumns}
                      onSelect={(id) => onSelectIssueId(id)}
                      onOpenInNewTab={(it) => onOpenInNewTab(it)}
                      onPrefetch={(routeId) => onPrefetchIssue(routeId)}
                      onToggleSelection={(id) => onToggleIssueSelection(id)}
                      onStatusChange={(it, statusId) => onUpdateStatus(it, statusId)}
                      onLoadAllowedStatuses={(id) => onLoadAllowedStatuses(id)}
                      onHoverEnter={(it, anchor) => onHoverEnter(it, anchor)}
                      onHoverLeave={onHoverLeave}
                    />
                  );
                });
              })()}
              </tbody>
            </table>
            </div>

            {!loading && visibleIssues.length === 0 && (
              <div className="empty-state issue-queue-empty" role="status">
                <span className="empty-state-icon" aria-hidden="true">{hasQueueFilters ? "🔎" : "📭"}</span>
                <strong>
                  {hasQueueFilters
                    ? t('queue.emptyFiltered', 'No issues match the current filters')
                    : t('queue.empty', 'No issues loaded yet')}
                </strong>
                <p className="empty-state-hint">
                  {hasQueueFilters
                    ? t('queue.emptyFilteredHint', 'Try clearing a filter or broadening your search.')
                    : t('queue.emptyHint', 'Refresh or connect a Redmine account to load issues.')}
                </p>
              </div>
            )}

          {/* Pagination Controls */}
          {(() => {
            const filtered = visibleIssues;
            const filteredTotal = filtered.length;
            const showPager = filteredTotal > pageSize;
            if (filteredTotal === 0) return null;
            return (
            <div className="pagination-bar">
              {showPager && (
                <>
                  <button
                    type="button"
                    className="pagination-btn"
                    onClick={() => { onPageChange(1); }}
                    disabled={safePage === 1}
                    aria-label="First page"
                  >
                    ««
                  </button>
                  <button
                    type="button"
                    className="pagination-btn"
                    onClick={() => { onPageChange(safePage - 1); }}
                    disabled={safePage === 1}
                    aria-label="Previous page"
                  >
                    «
                  </button>
                </>
              )}
              <span className="pagination-info">
                {showPager && (
                  <>
                    {t('pagination.pageInfo', { current: safePage, max: maxPage })}
                    {" · "}
                  </>
                )}
                {t('pagination.showing', { start: (safePage - 1) * pageSize + 1, end: Math.min(safePage * pageSize, filteredTotal), total: filteredTotal })}
                {filteredTotal < total ? t('pagination.filtered', { unfilteredTotal: total.toLocaleString() }) : ""}
              </span>
              {showPager && (
                <>
                  <button
                    type="button"
                    className="pagination-btn"
                    onClick={() => { onPageChange(safePage + 1); }}
                    disabled={safePage >= maxPage}
                    aria-label="Next page"
                  >
                    »
                  </button>
                  <button
                    type="button"
                    className="pagination-btn"
                    onClick={() => { onPageChange(maxPage); }}
                    disabled={safePage >= maxPage}
                    aria-label="Last page"
                  >
                    »»
                  </button>
                </>
              )}
              <label className="pagination-page-size">
                <span className="muted">{t('pagination.perPage', 'Per page')}</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if ((PAGE_SIZE_OPTIONS as readonly number[]).includes(n)) {
                      onPageSizeChange(n);
                      onPageChange(1);
                    }
                  }}
                  aria-label="Rows per page"
                >
                  {PAGE_SIZE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>{opt}</option>
                  ))}
                </select>
              </label>
            </div>
          );
        })()}
        </>
        )}
        </div>
      ) : (
        <>
          <p className="muted collapsible-meta">
            {t('pagination.queueHidden', { count: visibleIssues.length, loadedCount: visibleIssues.length, selectedCount: selectedIssueIds.length })}
          </p>
        </>
      )}
    </article>
  );
}
