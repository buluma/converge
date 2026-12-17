"use client";

import type { ReactNode } from "react";

import { useI18n } from "@/src/components/I18nProvider";

export interface DashboardHeroStats {
  totalVisible: number;
  total: number;
  dueToday: number;
  avgOpenAgeDays: number;
  open: number;
  inProgress: number;
  overdue: number;
  dueSoon: number;
  completion: number;
  done: number;
  avgDoneRatio: number;
  blocked: number;
  stale: number;
}

interface DashboardHeroProps {
  stats: DashboardHeroStats;
  aiSummaryCount: number;
  loading: boolean;
  manualRefreshBusy: boolean;
  showAllMetrics: boolean;
  onManualPull: () => void;
  statusFilter: string;
  loaded: number;
  onFilter: (value: string) => void;
  header: ReactNode;
  onOpenShortcuts: () => void;
  onToggleAllMetrics: () => void;
  aiStatusIndicator: ReactNode;
}

export function DashboardHero({
  stats,
  aiSummaryCount,
  loading,
  manualRefreshBusy,
  showAllMetrics,
  onManualPull,
  statusFilter, loaded, onFilter, header,
  onOpenShortcuts,
  onToggleAllMetrics,
  aiStatusIndicator,
}: DashboardHeroProps) {
  const { t } = useI18n();
  const metrics = [
    ["Open", t("metrics.openLabel"), stats.open],
    ["@progress", t("metrics.inProgressLabel", "In progress"), stats.inProgress],
    ["Overdue", t("metrics.overdueLabel", "Overdue"), stats.overdue],
    ["Blocked", t("metrics.blockedLabel"), stats.blocked],
    ["@stale", t("metrics.staleLabel", "Stale · 3d+"), stats.stale],
    ["@completed", t("metrics.completedLabel", "Completed"), stats.done],
  ] as const;

  return (
    <section className="overview">
      <div className="hero-actions">
        {header}
        {aiStatusIndicator}
        <span style={{ flex: "1" }} />
        <button
          className="secondary-button"
          type="button"
          onClick={onManualPull}
          disabled={manualRefreshBusy}
        >
          {manualRefreshBusy ? t("hero.refreshing") : t("hero.forceRefresh")}
        </button>
        <button className="secondary-button" type="button" onClick={onOpenShortcuts}>
          {t("hero.shortcutsBtn")}
        </button>
        <button
          className="secondary-button"
          type="button"
          onClick={onToggleAllMetrics}
          aria-expanded={showAllMetrics}
          aria-controls="metrics-grid"
        >
          {showAllMetrics
            ? t("metrics.collapseAll", "Show less")
            : t("metrics.expandAll", "All metrics")}
        </button>
      </div>

      <div className="metric-strip" aria-busy={loading}>
        {metrics.map(([key, label, count]) => (
          <button type="button" key={key} data-metric={key} aria-pressed={statusFilter === key}
            onClick={() => onFilter(statusFilter === key ? "" : key)}>
            <span>{label}</span><strong>{count}</strong>
          </button>
        ))}
      </div>
      <div className="scope-line">
        <span>{t("metrics.scope", { visible: stats.totalVisible, loaded, total: stats.total }, "Metrics cover {visible} issues before status filtering · {loaded} of {total} loaded")}
          {loaded < stats.total && ` · ${t("metrics.scopeNarrow", "Narrow search to include other matches")}`}</span>
        {showAllMetrics && (
          <div id="metrics-grid">
            <span>{t("metrics.dueTodayInfo", { count: stats.dueToday })} · {t("metrics.dueSoonInfo", { count: stats.dueSoon }, "Due soon {count}")}</span>
            <span>{t("metrics.avgOpenAgeInfo", { days: stats.avgOpenAgeDays })}</span>
            <span>{t("metrics.completionInfo", { completion: stats.completion, progress: stats.avgDoneRatio }, "{completion}% completed by status · {progress}% average reported progress")}</span>
            <a href="/ai-summaries">{t("metrics.aiInsightsLabel")} ({aiSummaryCount})</a>
          </div>
        )}
      </div>
    </section>
  );
}
