"use client";

import { useI18n } from "@/src/components/I18nProvider";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AiSearchBar } from "@/src/components/ai/AiSearchBar";
import { AiStatusIndicator } from "@/src/components/ai/AiStatusIndicator";
import { DashboardWidgets, calculateStats } from "@/src/components/DashboardWidgets";
import { type FilterState } from "@/src/components/AdvancedFilters";
import { ShortcutHelp } from "@/src/components/ShortcutHelp";
import { ProjectFilter } from "@/src/components/ProjectFilter";
import { SessionPresets } from "@/src/components/dashboard/SessionPresets";
import { CommandPalette } from "@/src/components/dashboard/CommandPalette";
import { useToast } from "@/src/components/ToastProvider";
import { IssueCreateModal } from "@/src/components/IssueCreateModal";
import { type ColumnKey } from "@/src/components/ColumnPicker";
import { IssueQuickPeek } from "@/src/components/IssueQuickPeek";
import type {
  Issue,
  SavedView,
} from "@/src/types/dashboard";
import {
  syncTone,
  summarizeSyncError,
  latestSyncTimestamp,
  normalizeIssueRouteId,
  issueRouteId,
  openIssueIdInNewTab,
  openIssueInNewTab,
} from "@/src/lib/issue-utils";
import { useDashboardSavedViews } from "@/src/hooks/useDashboardSavedViews";
import { SAVED_VIEW_DEFAULT_COLUMNS } from "@/src/lib/saved-view-contract";
import { usePageSize } from "@/src/hooks/usePageSize";
import { DashboardHero } from "@/src/components/dashboard/DashboardHero";
import { DashboardLoginScreen } from "@/src/components/dashboard/DashboardLoginScreen";
import { IssueHoverTooltip } from "@/src/components/dashboard/IssueHoverTooltip";
import { useIssueHoverPreview } from "@/src/hooks/useIssueHoverPreview";
import { useDashboardKeyboardShortcuts } from "@/src/hooks/useDashboardKeyboardShortcuts";
import { useIssueFiltering } from "@/src/hooks/useIssueFiltering";
import { InsightsGrid } from "@/src/components/dashboard/InsightsGrid";
import { OpsAlertsCard } from "@/src/components/dashboard/OpsAlertsCard";
import { ActivityFeedCard } from "@/src/components/dashboard/ActivityFeedCard";
import { useBulkIssueActions } from "@/src/hooks/useBulkIssueActions";
import { DashboardFiltersPanel } from "@/src/components/dashboard/DashboardFiltersPanel";
import { useDashboardData } from "@/src/hooks/useDashboardData";
import { IssueQueueCard } from "@/src/components/dashboard/IssueQueueCard";

import { useStoredString, useStoredStringSet } from "@/src/hooks/useStoredPreference";
import { SETUP_TOKEN_HEADER } from "@/src/lib/setup-token-header";

const isColumn = (value: string): value is ColumnKey => ["priority", "due", "progress", "updated"].includes(value);

const SHOW_ALL_METRICS_KEY = "nrcc.showAllMetrics.v1";
const VISIBLE_COLUMNS_KEY = "nrcc.visibleColumns.v1";
const DEFAULT_ADVANCED_FILTERS: FilterState = {
  search: "",
  statusIds: [],
  priorityIds: [],
  assignedToMe: false,
  hasGithubLinks: false,
  hasAttachments: false,
};

function usePanelPreference(key: string) {
  const [value, setValue] = useStoredString("converge.dashboard." + key, "closed");
  return [value === "open", () => setValue(current => current === "open" ? "closed" : "open")] as const;
}

export default function Home() {
  const router = useRouter();
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const { pageSize, setPageSize } = usePageSize();
  const [selectedIssueId, setSelectedIssueId] = useState<number | string | null>(null);
  const [selectedIssueIds, setSelectedIssueIds] = useState<number[]>([]);
  const [bulkStatusId, setBulkStatusId] = useState(0);
  const [bulkPriorityId, setBulkPriorityId] = useState(0);
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const toast = useToast();
  const [showIssueCreateModal, setShowIssueCreateModal] = useState(false);
  const [visibleColumns, setVisibleColumns] = useStoredStringSet(VISIBLE_COLUMNS_KEY, SAVED_VIEW_DEFAULT_COLUMNS, isColumn);
  const [manualRefreshBusy, setManualRefreshBusy] = useState(false);
  const [allowedStatusIdsByIssue, setAllowedStatusIdsByIssue] = useState<Record<number, number[]>>({});
  const [statusUpdatingIssueIds, setStatusUpdatingIssueIds] = useState<Set<number>>(new Set());
  const [bootstrapBusy, setBootstrapBusy] = useState(false);
  const [setupToken, setSetupToken] = useState("");
  const [aiSearchOpen, setAiSearchOpen] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);

  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");

  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [search, setSearch] = useState("");
  const [searchMode, setSearchMode] = useState<"local" | "hybrid" | "fts">("local");
  const [sort, setSort] = useState("updated_desc");
  const [advancedFilters, setAdvancedFilters] = useState<FilterState>(DEFAULT_ADVANCED_FILTERS);
  const {
    savedViews,
    activeViewId,
    activeViewDirty,
    setActiveViewId,
    viewDraftName,
    setViewDraftName,
    saveView,
    deleteView,
    reorderViews,
    clearActiveIfDiverged,
  } = useDashboardSavedViews();
  const [showShortcutHelp, setShowShortcutHelp] = useState(false);
  const [opsAlertsOpen, toggleAlerts] = usePanelPreference("alerts");
  const [activityFeedOpen, toggleActivity] = usePanelPreference("activity");
  const [mixOpen, toggleMix] = usePanelPreference("mix");
  const [issueQueueOpen, setIssueQueueOpen] = useState(true);
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
  const [showCharts, toggleCharts] = usePanelPreference("charts");
  const [storedMetrics, setStoredMetrics] = useStoredString(SHOW_ALL_METRICS_KEY, "false");
  const showAllMetrics = storedMetrics === "true";
  const [error, setError] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const prefetchedIssueIdsRef = useRef<Set<string>>(new Set());

  const { hoveredIssue, previewPosition, scheduleHoverPreview, cancelHoverPreview } = useIssueHoverPreview();

  const prefetchIssueDetail = useCallback((targetIssueId: number | string | null | undefined) => {
    const routeId = normalizeIssueRouteId(targetIssueId);
    if (!routeId) {
      return;
    }
    if (prefetchedIssueIdsRef.current.has(routeId)) {
      return;
    }
    prefetchedIssueIdsRef.current.add(routeId);
    const encodedRouteId = encodeURIComponent(routeId);
    router.prefetch(`/issues/${encodedRouteId}`);
    void fetch(`/api/issues/${encodedRouteId}`, { cache: "no-store" }).catch(() => {
      prefetchedIssueIdsRef.current.delete(routeId);
    });
  }, [router]);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    if (priorityFilter) params.set("priority", priorityFilter);
    if (search) params.set("search", search);
    if (advancedFilters.assignedToMe) params.set("assignedToMe", "true");
    params.set("searchMode", searchMode === "fts" ? "local" : searchMode);
    params.set("scope", "issues");
    if (sort) params.set("sort", sort);
    params.set("page", "1");
    return params.toString();
  }, [priorityFilter, search, searchMode, sort, advancedFilters.assignedToMe]);

  const {
    user,
    setUser,
    issues,
    setIssues,
    total,
    statuses,
    priorities,
    syncState,
    setSyncState,
    loading,
    setLoading,
    refreshError,
    favoriteIssueIds,
    bootstrapInfo,
    aiStatus,
    aiSummaryCount,
    refreshAll,
    loadActivities,
    loadBootstrapInfo,
  } = useDashboardData({
    queryString,
    onIssuesPageReset: () => setPage(1),
  });

  const {
    computedPriorityOptions,
    visibleIssues,
    allVisibleIssueIds,
    selectedAllVisible,
    summary,
  } = useIssueFiltering({
    issues,
    total,
    priorities,
    selectedProject,
    advancedFilters,
    showFavoritesOnly,
    favoriteIssueIds,
    statusFilter,
    selectedIssueIds,
  });

  const peekNav = useMemo(() => {
    const ids = visibleIssues.map(issue => issue.redmineIssueId ?? issue.id);
    const idx = selectedIssueId == null ? -1 : ids.indexOf(selectedIssueId);
    const hasPrev = idx > 0;
    const hasNext = idx >= 0 && idx < ids.length - 1;
    return {
      hasPrev,
      hasNext,
      onPrev: () => { if (hasPrev) setSelectedIssueId(ids[idx - 1]); },
      onNext: () => { if (hasNext) setSelectedIssueId(ids[idx + 1]); },
    };
  }, [visibleIssues, selectedIssueId]);

  // Drop selections that are no longer visible. Adjusting state during render
  // (instead of in an effect) avoids an extra render pass with stale ids.
  const [prevVisibleIssueIds, setPrevVisibleIssueIds] = useState(allVisibleIssueIds);
  if (prevVisibleIssueIds !== allVisibleIssueIds) {
    setPrevVisibleIssueIds(allVisibleIssueIds);
    setSelectedIssueIds((current) => current.filter((id) => allVisibleIssueIds.includes(id)));
  }

  useEffect(() => {
    clearActiveIfDiverged({
      statusFilter,
      priorityFilter,
      search,
      sort,
      assignedToMe: advancedFilters.assignedToMe,
      visibleColumns: Array.from(visibleColumns),
      statusIds: advancedFilters.statusIds,
      priorityIds: advancedFilters.priorityIds,
      hasGithubLinks: advancedFilters.hasGithubLinks,
      hasAttachments: advancedFilters.hasAttachments,
      dueInDays: advancedFilters.dueInDays,
      updatedAfter: advancedFilters.updatedAfter,
      selectedProject,
      showFavoritesOnly,
    });
  }, [advancedFilters, clearActiveIfDiverged, priorityFilter, search, selectedProject, showFavoritesOnly, sort, statusFilter, visibleColumns]);

  function resetPage() {
    setPage(1);
  }

  useDashboardKeyboardShortcuts({
    onOpenCommands: () => setCommandsOpen(true),
    showShortcutHelp,
    setShowShortcutHelp,
    selectedIssueId,
    setSelectedIssueId,
    searchInputRef,
    resetFilters,
    manualRefreshBusy,
    onManualPull: handleManualPull,
    aiAvailable: Boolean(aiStatus?.available),
    setAiSearchOpen,
  });

  // Default to the first status until the user picks one.
  const effectiveBulkStatusId = bulkStatusId > 0 ? bulkStatusId : (statuses[0]?.id ?? 0);

  async function connectRedmine(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);

    try {
      const res = await fetch("/api/redmine/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl, apiKey }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "Connection failed");
      }

      setUser(data.user);
      await refreshAll();
      await loadActivities();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('login.connectionFailed'));
    } finally {
      setLoading(false);
    }
  }

  async function handleManualPull() {
    setManualRefreshBusy(true);
    setError(null);

    try {
      const res = await fetch("/api/sync/manual-pull", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "Unable to start manual pull");
      }

      const jobId = data.jobId as string;
      let attempts = 0;
      while (attempts < 30) {
        const statusRes = await fetch("/api/sync/status", { cache: "no-store" });
        if (statusRes.ok) {
          const statusData = await statusRes.json();
          setSyncState(statusData.state ?? null);
          const latest = statusData.latestJob;
          if (latest?.id === jobId && ["success", "failed"].includes(latest.status)) {
            break;
          }
        }

        attempts += 1;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }

      await refreshAll();
      toast.info(t('toasts.manualPullSuccess'));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('toasts.manualPullFailed'));
    } finally {
      setManualRefreshBusy(false);
    }
  }

  async function bootstrapFromEnv() {
    setBootstrapBusy(true);
    try {
      const res = await fetch("/api/redmine/bootstrap", {
        method: "POST",
        headers: setupToken ? { [SETUP_TOKEN_HEADER]: setupToken } : undefined,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "Unable to bootstrap from environment");
      }
      setSetupToken("");
      setUser(data.user);
      await refreshAll();
      await loadActivities();
      await loadBootstrapInfo();
      toast.info(t('toasts.envSuccess'));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('toasts.envFailed'));
    } finally {
      setBootstrapBusy(false);
    }
  }

  async function updateStatus(issue: Issue, nextStatusId: number) {
    const issueId = issue.redmineIssueId;
    if (issueId === null || statusUpdatingIssueIds.has(issueId)) return;
    setStatusUpdatingIssueIds((current) => new Set(current).add(issueId));
    const allowed =
      allowedStatusIdsByIssue[issueId];
    if (allowed && allowed.length > 0 && !allowed.includes(nextStatusId)) {
      toast.error(t('toasts.statusNotAllowed'));
      setStatusUpdatingIssueIds((current) => {
        const next = new Set(current);
        next.delete(issueId);
        return next;
      });
      return;
    }

    const previous = [...issues];
    const nextStatus = statuses.find((s) => s.id === nextStatusId);
    setIssues((current) =>
      current.map((item) =>
        item.redmineIssueId === issueId
          ? {
              ...item,
              statusId: nextStatusId,
              statusName: nextStatus?.name ?? item.statusName,
            }
          : item,
      ),
    );

    try {
      const res = await fetch(`/api/issues/${issueId}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ statusId: nextStatusId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "Status update failed");
      }

      await refreshAll();
    } catch (e) {
      setIssues(previous);
      toast.error(e instanceof Error ? e.message : t('toasts.statusFailed'));
    } finally {
      setStatusUpdatingIssueIds((current) => {
        const next = new Set(current);
        next.delete(issueId);
        return next;
      });
    }
  }

  const handleSort = (column: string) => {
    const sortMap: Record<string, [string, string]> = {
      priority: ["priority", "updated_desc"],
      due: ["due_date", "updated_desc"],
      updated: ["updated_desc", "updated_asc"],
    };

    const options = sortMap[column];
    if (!options) return;

    const [defaultSort, alternateSort] = options;
    if (sort === defaultSort) {
      setSort(alternateSort);
    } else if (sort === alternateSort && column === "updated") {
      setSort(defaultSort);
    } else {
      setSort(defaultSort);
    }
  };

  const getSortIndicator = (column: string): string => {
    if (column === "priority" && sort === "priority") return " ▲";
    if (column === "due" && sort === "due_date") return " ▲";
    if (column === "updated" && sort === "updated_desc") return " ▼";
    if (column === "updated" && sort === "updated_asc") return " ▲";
    return "";
  };

  const {
    bulkUpdating,
    updateBulkStatus,
    updateBulkPriority,
    updateBulkMarkDone,
  } = useBulkIssueActions({
    selectedIssueIds,
    bulkStatusId: effectiveBulkStatusId,
    bulkPriorityId,
    refreshAll,
    onClearSelection: () => setSelectedIssueIds([]),
    onBulkPriorityApplied: () => setBulkPriorityId(0),
  });

  async function loadAllowedStatuses(issueId: number) {
    if (allowedStatusIdsByIssue[issueId]) {
      return;
    }

    const localIssue = issues.find((item) => item.redmineIssueId === issueId);
    const fromIssue = localIssue?.allowedStatuses?.map((s) => s.id) ?? [];
    if (fromIssue.length > 0) {
      setAllowedStatusIdsByIssue((current) => ({
        ...current,
        [issueId]: fromIssue,
      }));
      return;
    }

    const res = await fetch(`/api/issues/${issueId}/status`, { cache: "no-store" });
    if (!res.ok) {
      return;
    }

    const data = await res.json();
    const ids = Array.isArray(data.allowedStatusIds) ? data.allowedStatusIds : [];
    setAllowedStatusIdsByIssue((current) => ({
      ...current,
      [issueId]: ids,
    }));
  }

  function applySavedView(view: SavedView) {
    resetPage();
    if (searchMode === "fts") setSearchMode("local");
    setStatusFilter(view.statusFilter);
    setPriorityFilter(view.priorityFilter);
    setSearch(view.search);
    setSort(view.sort);
    setVisibleColumns(new Set(view.visibleColumns ?? SAVED_VIEW_DEFAULT_COLUMNS));
    setAdvancedFilters({
      search: "",
      statusIds: view.statusIds ?? [],
      priorityIds: view.priorityIds ?? [],
      assignedToMe: view.assignedToMe,
      hasGithubLinks: view.hasGithubLinks ?? false,
      hasAttachments: view.hasAttachments ?? false,
      dueInDays: view.dueInDays,
      updatedAfter: view.updatedAfter,
    });
    setSelectedProject(view.selectedProject ?? null);
    setShowFavoritesOnly(view.showFavoritesOnly ?? false);
    setActiveViewId(view.id);
  }

  async function saveCurrentView(nameOverride?: string) {
    const fallbackName = t('views.defaultName', { count: savedViews.length + 1 });
    try {
      const { view, replaced } = await saveView(
        {
          statusFilter,
          priorityFilter,
          search,
        sort,
        assignedToMe: advancedFilters.assignedToMe,
        visibleColumns: Array.from(visibleColumns),
        statusIds: advancedFilters.statusIds,
        priorityIds: advancedFilters.priorityIds,
        hasGithubLinks: advancedFilters.hasGithubLinks,
        hasAttachments: advancedFilters.hasAttachments,
        dueInDays: advancedFilters.dueInDays,
        updatedAfter: advancedFilters.updatedAfter,
        selectedProject,
        showFavoritesOnly,
        },
        fallbackName,
        nameOverride,
      );
      toast.info(
        replaced
          ? t('toasts.viewSavedChanges', { name: view.name })
          : t('toasts.viewSaved', { name: view.name }),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'));
    }
  }

  function revertSavedView() {
    const active = savedViews.find((view) => view.id === activeViewId);
    if (active) applySavedView(active);
  }

  async function deleteSavedView(viewId: string) {
    try {
      const target = await deleteView(viewId);
      if (target) {
        toast.info(t('toasts.viewRemoved', { name: target.name }));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'));
    }
  }

  async function reorderSavedViews(viewIds: string[]) {
    try {
      await reorderViews(viewIds);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.error'));
    }
  }

  function toggleIssueSelection(issueId: number) {
    setSelectedIssueIds((current) =>
      current.includes(issueId) ? current.filter((id) => id !== issueId) : [...current, issueId],
    );
  }

  function toggleSelectAllVisible() {
    setSelectedIssueIds((current) => {
      if (allVisibleIssueIds.length === 0) {
        return [];
      }
      if (selectedAllVisible) {
        return current.filter((id) => !allVisibleIssueIds.includes(id));
      }
      const combined = new Set([...current, ...allVisibleIssueIds]);
      return Array.from(combined);
    });
  }

  function resetFilters() {
    resetPage();
    setAiSearchOpen(false);
    setStatusFilter("");
    setPriorityFilter("");
    setSearch("");
    setSearchMode("local");
    setSort("updated_desc");
    setSelectedProject(null);
    setShowFavoritesOnly(false);
    setAdvancedFilters(DEFAULT_ADVANCED_FILTERS);
    setActiveViewId(null);
  }

  if (!user) {
    return (
      <DashboardLoginScreen
        baseUrl={baseUrl}
        apiKey={apiKey}
        onBaseUrlChange={setBaseUrl}
        onApiKeyChange={setApiKey}
        onSubmit={connectRedmine}
        loading={loading}
        bootstrapInfo={bootstrapInfo}
        bootstrapBusy={bootstrapBusy}
        onBootstrapFromEnv={bootstrapFromEnv}
        setupToken={setupToken}
        onSetupTokenChange={setSetupToken}
        error={error}
      />
    );
  }

  const syncStateTone = syncTone(syncState?.lastSyncStatus);
  const lastSyncAt = latestSyncTimestamp(syncState);

  return (
    <main className="dashboard queue-dashboard">
      {commandsOpen && (
        <CommandPalette onClose={() => setCommandsOpen(false)} commands={[
          { label: t("commands.newIssue", "New issue"), run: () => setShowIssueCreateModal(true) },
          { label: t("queue.myWork", "My work"), run: () => { resetFilters(); setAdvancedFilters({ ...DEFAULT_ADVANCED_FILTERS, assignedToMe: true }); setIssueQueueOpen(true); } },
          { label: t("queue.needsAttention", "Needs attention"), run: () => { resetFilters(); setStatusFilter("@attention"); setIssueQueueOpen(true); } },
          { label: t("commands.resetFilters", "Reset filters"), run: () => { resetFilters(); setIssueQueueOpen(true); } },
          { label: t("commands.shortcuts", "Keyboard shortcuts"), run: () => setShowShortcutHelp(true) },
          { label: t("commands.reports", "Reports"), run: () => router.push("/reports") },
          ...savedViews.map(view => ({ label: `${t("commands.view", "View")} · ${view.name}`, run: () => applySavedView(view) })),
        ]} />
      )}
      <DashboardHero
        stats={summary}
        aiSummaryCount={aiSummaryCount}
        loading={loading}
        manualRefreshBusy={manualRefreshBusy}
        showAllMetrics={showAllMetrics}
        onManualPull={handleManualPull}
        statusFilter={statusFilter}
        loaded={issues.length}
        onFilter={value => { resetPage(); setStatusFilter(value); setIssueQueueOpen(true); }}
        header={<>
          <h1>{t("nav.dashboard")}</h1>
          <span className={`sync-pill sync-${syncStateTone}`} title={lastSyncAt ? new Date(lastSyncAt).toLocaleString() : undefined}>
            {t("hero.syncStatus", { status: t(`hero.syncStatus${(syncState?.lastSyncStatus ?? "idle").charAt(0).toUpperCase() + (syncState?.lastSyncStatus ?? "idle").slice(1)}`) })}
            {" · "}{lastSyncAt ? new Date(lastSyncAt).toLocaleTimeString() : t("hero.syncWaiting")}
          </span>
          <button type="button" onClick={() => setCommandsOpen(true)}>{t("commands.title", "Commands")} <kbd>Ctrl/⌘ K</kbd></button>
        </>}
        onOpenShortcuts={() => setShowShortcutHelp(true)}
        onToggleAllMetrics={() => setStoredMetrics(value => value === "true" ? "false" : "true")}
        aiStatusIndicator={<AiStatusIndicator />}
      />

      {syncState?.lastSyncStatus === "failed" && (
        <p className="sync-error-inline">Last sync error: {summarizeSyncError(syncState.lastError, t)}</p>
      )}
      <DashboardFiltersPanel
        project={<label className="filter-field">Project<ProjectFilter issues={issues} selectedProject={selectedProject}
          onChange={project => { setSelectedProject(project); resetPage(); }} /></label>}
        extraFilters={[
          ...(selectedProject ? [{ key: "project", label: selectedProject, remove: () => setSelectedProject(null) }] : []),
          ...(showFavoritesOnly ? [{ key: "favorites", label: t("queue.favorites", "Favorites"), remove: () => setShowFavoritesOnly(false) }] : []),
          ...(advancedFilters.assignedToMe ? [{ key: "mine", label: t("queue.myWork", "My work"), remove: () => setAdvancedFilters({ ...advancedFilters, assignedToMe: false }) }] : []),
        ]}
        presets={<SessionPresets statusFilter={statusFilter} priorityFilter={priorityFilter} search={search}
          showFavoritesOnly={showFavoritesOnly} assignedToMe={advancedFilters.assignedToMe}
          onApplyPreset={preset => {
            // A preset only stores these fields, so leave project, sort,
            // search mode and the other advanced filters as they are.
            setStatusFilter(preset.statusFilter);
            setPriorityFilter(preset.priorityFilter);
            setSearch(preset.search);
            setShowFavoritesOnly(preset.showFavoritesOnly);
            setAdvancedFilters(current => ({ ...current, assignedToMe: Boolean(preset.assignedToMe) }));
            resetPage();
          }} />}
        onResetFilters={resetFilters}
        onSelectResult={setSelectedIssueId}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        statuses={statuses}
        priorityFilter={priorityFilter}
        onPriorityFilterChange={setPriorityFilter}
        priorities={priorities}
        sort={sort}
        onSortChange={setSort}
        search={search}
        onSearchChange={setSearch}
        searchInputRef={searchInputRef}
        searchMode={searchMode}
        onSearchModeChange={mode => {
          if (mode === "fts") setSearch("");
          setSearchMode(mode);
          resetPage();
        }}
        onResetPage={resetPage}
        savedViews={savedViews}
        activeViewId={activeViewId}
        activeViewDirty={activeViewDirty}
        onApplySavedView={applySavedView}
        onDeleteSavedView={deleteSavedView}
        onReorderSavedViews={reorderSavedViews}
        onSaveCurrentView={saveCurrentView}
        onSaveViewChanges={() => {
          const active = savedViews.find((view) => view.id === activeViewId);
          if (active) void saveCurrentView(active.name);
        }}
        onRevertSavedView={revertSavedView}
        viewDraftName={viewDraftName}
        setViewDraftName={setViewDraftName}
        aiSearchOpen={aiSearchOpen}
        aiAvailable={Boolean(aiStatus?.available)}
        onToggleAiSearch={() => setAiSearchOpen(!aiSearchOpen)}
        advancedFilters={advancedFilters}
        onAdvancedFiltersChange={setAdvancedFilters}
        onClearAdvancedFilters={() => setAdvancedFilters(DEFAULT_ADVANCED_FILTERS)}
        advancedPriorities={computedPriorityOptions}
      />

      {aiSearchOpen && aiStatus?.available && (
        <section className="card filters-panel">
          <h3>{t("filters.aiSearch", "AI search")}</h3>
          <AiSearchBar />
        </section>
      )}

      <section className="collapsible-stack">
        <IssueQueueCard
          loading={loading}
          refreshError={refreshError}
          onRetryRefresh={() => void refreshAll()}
          visibleIssues={visibleIssues}
          summary={summary}
          issueQueueOpen={issueQueueOpen}
          onToggleIssueQueueOpen={() => setIssueQueueOpen((current) => !current)}
          selectedIssueIds={selectedIssueIds}
          onClearBulkSelection={() => setSelectedIssueIds([])}
          statuses={statuses}
          bulkStatusId={effectiveBulkStatusId}
          onBulkStatusIdChange={setBulkStatusId}
          bulkPriorityId={bulkPriorityId}
          onBulkPriorityIdChange={setBulkPriorityId}
          computedPriorityOptions={computedPriorityOptions}
          bulkUpdating={bulkUpdating}
          onUpdateBulkStatus={updateBulkStatus}
          onUpdateBulkPriority={updateBulkPriority}
          onUpdateBulkMarkDone={updateBulkMarkDone}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          onResetPage={resetPage}
          priorityFilter={priorityFilter}
          search={search}
          showFavoritesOnly={showFavoritesOnly}
          onShowFavoritesOnlyChange={setShowFavoritesOnly}
          assignedToMe={advancedFilters.assignedToMe}
          onAssignedToMeChange={(value) => setAdvancedFilters((current) => ({ ...current, assignedToMe: value }))}
          onOpenIssueCreateModal={() => setShowIssueCreateModal(true)}
          visibleColumns={visibleColumns}
          onVisibleColumnsChange={setVisibleColumns}
          selectedProject={selectedProject}
          onSelectIssueId={setSelectedIssueId}
          selectedAllVisible={selectedAllVisible}
          onToggleSelectAllVisible={toggleSelectAllVisible}
          onSort={handleSort}
          getSortIndicator={getSortIndicator}
          allowedStatusIdsByIssue={allowedStatusIdsByIssue}
          statusUpdatingIssueIds={statusUpdatingIssueIds}
          selectedIssueId={selectedIssueId}
          page={page}
          onPageChange={setPage}
          pageSize={pageSize}
          onPageSizeChange={setPageSize}
          total={total}
          onOpenInNewTab={openIssueInNewTab}
          onPrefetchIssue={prefetchIssueDetail}
          onToggleIssueSelection={toggleIssueSelection}
          onUpdateStatus={updateStatus}
          onLoadAllowedStatuses={(id) => void loadAllowedStatuses(id)}
          onHoverEnter={scheduleHoverPreview}
          onHoverLeave={cancelHoverPreview}
        />

        <details className="card mix-panel" id="summary-insights" open={mixOpen}
          onToggle={event => { if (event.currentTarget.open !== mixOpen) toggleMix(); }}>
          <summary>{t("insights.statusAndPriority", "Status and priority")}</summary>
          <InsightsGrid
            topStatuses={summary.topStatuses}
            priorityMix={summary.priorityMix}
            totalVisible={summary.totalVisible}
            statusFilter={statusFilter}
            onStatusFilterChange={value => { setStatusFilter(value); resetPage(); setIssueQueueOpen(true); }}
          />
        </details>
        <OpsAlertsCard
          atRisk={summary.atRisk}
          open={opsAlertsOpen}
          onToggleOpen={toggleAlerts}
          onPrefetchIssue={(issue) => prefetchIssueDetail(issueRouteId(issue))}
          onOpenIssue={openIssueInNewTab}
          manualRefreshBusy={manualRefreshBusy}
          onManualPull={handleManualPull}
        />

        <ActivityFeedCard
          recentActivity={summary.recentActivity}
          open={activityFeedOpen}
          onToggleOpen={toggleActivity}
          onPrefetchIssue={prefetchIssueDetail}
          onOpenIssue={openIssueIdInNewTab}
        />

        {/* Analytics Dashboard */}
        <article className="card charts-card">
          <div className="collapsible-head">
            <div>
              <h2>{t('analytics.title')}</h2>
              <p className="muted">{t('analytics.desc')}</p>
            </div>
            <button type="button" className="secondary-button" aria-label={showCharts ? "Collapse analytics" : "Expand analytics"} aria-expanded={showCharts} onClick={toggleCharts}>
              <span aria-hidden="true">{showCharts ? "⌃" : "⌄"}</span>
            </button>
          </div>
          {showCharts && visibleIssues.length > 0 && (
            <DashboardWidgets stats={calculateStats(visibleIssues)} />
          )}
        </article>

        {/* Suppress the delayed preview while the full drawer is open. */}
        <IssueHoverTooltip issue={selectedIssueId === null ? hoveredIssue : null} position={previewPosition} />
      </section>



      {showShortcutHelp && (
        <ShortcutHelp isOpen={showShortcutHelp} onClose={() => setShowShortcutHelp(false)} />
      )}
      
      <IssueCreateModal
        isOpen={showIssueCreateModal}
        onClose={() => setShowIssueCreateModal(false)}
        onCreated={(newIssue) => {
          setIssues((prev) => [newIssue, ...prev]);
          setSelectedIssueId(newIssue.redmineIssueId);
        }}
        statuses={statuses}
        priorities={computedPriorityOptions}
      />

      <IssueQuickPeek
        issueId={selectedIssueId}
        onClose={() => setSelectedIssueId(null)}
        onOpenFullPage={(issue) => openIssueInNewTab(issue)}
        hasPrev={peekNav.hasPrev}
        hasNext={peekNav.hasNext}
        onPrev={peekNav.onPrev}
        onNext={peekNav.onNext}
      />
    </main>
  );
}
