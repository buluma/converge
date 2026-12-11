"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useI18n } from "./I18nProvider";

const POLL_INTERVAL_MS = 60_000;

/**
 * Tells the signed-in user that Redmine rejected their stored API key (the
 * latest sync failed with a 401), which otherwise only shows as sync
 * failures. Reconnecting on /login replaces the key and clears the banner.
 */
export function RedmineKeyBanner() {
  const { t } = useI18n();
  const [rejected, setRejected] = useState(false);

  useEffect(() => {
    let controller: AbortController | null = null;

    const check = async () => {
      controller?.abort();
      const current = new AbortController();
      controller = current;
      try {
        const res = await fetch("/api/sync/status", { cache: "no-store", signal: current.signal });
        if (!res.ok) return;
        const data = (await res.json()) as { redmineKeyRejected?: boolean };
        if (!current.signal.aborted) setRejected(data.redmineKeyRejected === true);
      } catch {
        // Offline or aborted: keep the last known state.
      }
    };

    void check();
    const interval = setInterval(check, POLL_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      controller?.abort();
    };
  }, []);

  if (!rejected) return null;

  return (
    <div className="redmine-key-banner" role="alert">
      <span>{t("auth.redmineKeyRejected")}</span>
      <Link href="/login" className="redmine-key-banner-link">
        {t("auth.reconnect")}
      </Link>
      <style>{`
        .redmine-key-banner {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 0.5rem 1rem;
          margin: 0 0 1rem;
          padding: 0.6rem 1rem;
          border: 1px solid var(--error-border);
          border-radius: 8px;
          background: var(--error-bg);
          color: var(--error-text);
          font-size: 0.88rem;
          font-weight: 600;
        }
        .redmine-key-banner-link {
          color: inherit;
          text-decoration: underline;
        }
      `}</style>
    </div>
  );
}
