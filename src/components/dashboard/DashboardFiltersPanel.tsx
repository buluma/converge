"use client";

import { useState, type ReactNode, type RefObject } from "react";

import { useI18n } from "@/src/components/I18nProvider";
import { FtsSearch } from "@/src/components/FtsSearch";
import { SavedViewsPanel } from "@/src/components/SavedViewsPanel";
import { AdvancedFilters, type FilterState } from "@/src/components/AdvancedFilters";
import type { SavedView, StatusCatalog } from "@/src/types/dashboard";

export type SearchMode = "local" | "hybrid" | "fts";

interface DashboardFiltersPanelProps {
  statusFilter: string;
  onStatusFilterChange: (value: string) => void;
  statuses: StatusCatalog[];
  priorityFilter: string;
  onPriorityFilterChange: (value: string) => void;
  priorities: string[];
  sort: string;
  onSortChange: (value: string) => void;
  search: string;
  onSearchChange: (value: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchMode: SearchMode;
  onSearchModeChange: (value: SearchMode) => void;
  onResetPage: () => void;
  savedViews: SavedView[];
  activeViewId: string | null;
  activeViewDirty: boolean;
  onApplySavedView: (view: SavedView) => void;
  onDeleteSavedView: (viewId: string) => void;
  onReorderSavedViews: (viewIds: string[]) => void;
  onSaveCurrentView: (name: string) => void;
  onSaveViewChanges: () => void;
  onRevertSavedView: () => void;
  viewDraftName: string;
  setViewDraftName: (name: string) => void;
  aiSearchOpen: boolean;
  aiAvailable: boolean;
  onToggleAiSearch: () => void;
  project: ReactNode;
  presets: ReactNode;
  onResetFilters: () => void;
  onSelectResult: (id: string | number) => void;
  extraFilters: { key: string; label: string; remove: () => void }[];
  advancedFilters?: FilterState;
  onAdvancedFiltersChange?: (filters: FilterState) => void;
  onClearAdvancedFilters?: () => void;
  advancedPriorities?: { id: number; name: string }[];
}

export function DashboardFiltersPanel({
  statusFilter,
  onStatusFilterChange,
  statuses,
  priorityFilter,
  onPriorityFilterChange,
  priorities,
  sort,
  onSortChange,
  search,
  onSearchChange,
  searchInputRef,
  searchMode,
  onSearchModeChange,
  onResetPage,
  savedViews,
  activeViewId,
  activeViewDirty,
  onApplySavedView,
  onDeleteSavedView,
  onReorderSavedViews,
  onSaveCurrentView,
  onSaveViewChanges,
  onRevertSavedView,
  viewDraftName,
  setViewDraftName,
  aiSearchOpen,
  aiAvailable,
  onToggleAiSearch,
  project, presets, onResetFilters, onSelectResult, extraFilters,
  advancedFilters = { search: "", statusIds: [], priorityIds: [], assignedToMe: false, hasGithubLinks: false, hasAttachments: false },
  onAdvancedFiltersChange = () => undefined,
  onClearAdvancedFilters = () => undefined,
  advancedPriorities = [],
}: DashboardFiltersPanelProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const buckets: Record<string, string> = {
    "@attention": t("queue.needsAttention", "Needs attention"), "@completed": t("metrics.completedLabel", "Completed"),
    "@progress": t("metrics.inProgressLabel", "In progress"), "@stale": t("filters.staleBucket", "Stale"),
    Open: t("metrics.openLabel", "Open"), Overdue: t("metrics.overdueLabel", "Overdue"), Blocked: t("metrics.blockedLabel", "Blocked"),
  };
  const activeFilters: { key: string; label: string; remove: () => void }[] = [...extraFilters];
  if (statusFilter) activeFilters.push({ key: "status", label: `${t("filters.status")}: ${buckets[statusFilter] ?? statusFilter}`, remove: () => onStatusFilterChange("") });
  if (priorityFilter) activeFilters.push({ key: "priority", label: `${t("filters.priority")}: ${priorityFilter}`, remove: () => onPriorityFilterChange("") });
  if (search) activeFilters.push({ key: "search", label: `${t("filters.search")}: ${search}`, remove: () => onSearchChange("") });
  if (advancedFilters.statusIds.length > 0) activeFilters.push({ key: "advanced-status", label: `${t("filters.status")}: ${advancedFilters.statusIds.length}`, remove: () => onAdvancedFiltersChange({ ...advancedFilters, statusIds: [] }) });
  if (advancedFilters.priorityIds.length > 0) activeFilters.push({ key: "advanced-priority", label: `${t("filters.priority")}: ${advancedFilters.priorityIds.length}`, remove: () => onAdvancedFiltersChange({ ...advancedFilters, priorityIds: [] }) });
  if (advancedFilters.hasGithubLinks) activeFilters.push({ key: "github", label: t("filters.githubLinks", "GitHub links"), remove: () => onAdvancedFiltersChange({ ...advancedFilters, hasGithubLinks: false }) });
  if (advancedFilters.hasAttachments) activeFilters.push({ key: "attachments", label: t("issues.attachments", "Attachments"), remove: () => onAdvancedFiltersChange({ ...advancedFilters, hasAttachments: false }) });
  if (advancedFilters.dueInDays !== undefined) activeFilters.push({ key: "due", label: t("issues.dueDate", "Due date"), remove: () => onAdvancedFiltersChange({ ...advancedFilters, dueInDays: undefined }) });
  if (advancedFilters.updatedAfter) activeFilters.push({ key: "updated", label: `${t("filters.updatedAfter", "Updated after")}: ${advancedFilters.updatedAfter}`, remove: () => onAdvancedFiltersChange({ ...advancedFilters, updatedAfter: undefined }) });

  return (
    <section className="card filters-panel">
      <div className="filters-grid home-filters-grid" data-expanded={expanded}>
        <button type="button" className="mobile-filters" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? t("filters.hideFilters", "Hide filters") : t("filters.showFilters", "Show filters")}
        </button>
        <label className="filter-field">
          {t('filters.status')}
          <select value={statusFilter} onChange={(e) => { onStatusFilterChange(e.target.value); onResetPage(); }}>
            <option value="">{t('filters.allStatuses')}</option>
            {statusFilter && !statuses.some(status => status.name === statusFilter) && (
              <option value={statusFilter}>{buckets[statusFilter] ?? statusFilter}</option>
            )}
            {statuses.map((s) => (
              <option key={s.id} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        </label>

        <label className="filter-field">
          {t('filters.priority')}
          <select value={priorityFilter} onChange={(e) => { onPriorityFilterChange(e.target.value); onResetPage(); }}>
            <option value="">{t('filters.allPriorities')}</option>
            {priorities.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>

        <label className="filter-field">
          {t('filters.sort')}
          <select value={sort} onChange={(e) => onSortChange(e.target.value)}>
            <option value="updated_desc">{t('filters.sortNewest')}</option>
            <option value="updated_asc">{t('filters.sortOldest')}</option>
            <option value="priority">{t('filters.sortPriority')}</option>
            <option value="due_date">{t('filters.sortDueDate')}</option>
          </select>
        </label>

        {project}
        {searchMode === "fts" ? (
          <FtsSearch inputRef={searchInputRef} onSelect={result => onSelectResult(result.redmineIssueId ?? result.id)} />
        ) : (
          <label className="filter-field search-field">
            {t('filters.search')}
            <input
              ref={searchInputRef}
              placeholder={t('filters.searchPlaceholder')}
              value={search}
              onChange={(e) => { onSearchChange(e.target.value); onResetPage(); }}
            />
          </label>
        )}

        <label className="filter-field">
          {t('filters.searchSource')}
          <select value={searchMode} onChange={(e) => onSearchModeChange(e.target.value as SearchMode)}>
            <option value="local">{t('filters.sourceLocal')}</option>
            <option value="hybrid">{t('filters.sourceHybrid')}</option>
            <option value="fts">{t('filters.sourceFts')}</option>
          </select>
        </label>
      </div>

      <div className="filter-actions" data-expanded={expanded}>
        <AdvancedFilters
          filters={advancedFilters}
          onChange={(next) => { onAdvancedFiltersChange(next); onResetPage(); }}
          statuses={statuses}
          priorities={advancedPriorities}
          onClear={onClearAdvancedFilters}
        />

        <button type="button" aria-pressed={aiSearchOpen} onClick={onToggleAiSearch} disabled={!aiAvailable}>{t('ai.askAI')}</button>
        <button type="button" onClick={onResetFilters}>{t("hero.resetFilters")}</button>
        <details className="views-menu">
          <summary>{t("savedViews.title")}{activeViewDirty ? " •" : ""}</summary>
          <div className="views-content">
            <SavedViewsPanel
              savedViews={savedViews}
              activeViewId={activeViewId}
              activeViewDirty={activeViewDirty}
              onApply={(view) => onApplySavedView(view as SavedView)}
              onDelete={onDeleteSavedView}
              onReorder={onReorderSavedViews}
              onSave={(name) => {
                setViewDraftName(name);
                onSaveCurrentView(name);
              }}
              onSaveChanges={onSaveViewChanges}
              onRevert={onRevertSavedView}
              viewDraftName={viewDraftName}
              setViewDraftName={setViewDraftName}
            />
            {presets}
          </div>
        </details>
      </div>
      {activeFilters.length > 0 && (
        <div className="active-filter-summary" aria-label={t("filters.active", "Active filters")}>
          <span className="muted">{t("filters.active", "Active filters")}:</span>
          {activeFilters.map((filter) => (
            <button key={filter.key} type="button" className="active-filter-chip" onClick={() => { filter.remove(); onResetPage(); }}>
              {filter.label} <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}

    </section>
  );
}
