"use client";

import { useI18n } from "@/src/components/I18nProvider";

export function ChatHeader({ busy, onHistory, onReset }: { busy: boolean; onHistory: () => void; onReset: () => void }) {
  const { t } = useI18n();
  return (
    <header className="assistant-header">
      <h1>{t("chat.title")}</h1>
      <button disabled={busy} onClick={onHistory}>{t("chat.history")}</button>
      <button disabled={busy} onClick={onReset}>＋ {t("chat.start")}</button>
    </header>
  );
}
