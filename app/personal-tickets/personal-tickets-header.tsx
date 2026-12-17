"use client";

import { useI18n } from "@/src/components/I18nProvider";

export function PersonalTicketsHeader({ count, create, brief }: { count: number; create: () => void; brief: () => void }) {
  const { t } = useI18n();
  return (
    <header className="pt-line pt-heading">
      <h1>{t("personalTickets.title")} <small>{count}</small></h1>
      <span className="pt-badge" title="Personal edits stay in Converge. Linked Redmine mirrors open in their own editor.">Local workspace</span>
      <button type="button" onClick={brief}>Daily brief</button>
      <button type="button" className="pt-primary" onClick={create}>+ New ticket</button>
    </header>
  );
}
