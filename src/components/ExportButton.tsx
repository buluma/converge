"use client";

import { useCallback } from "react";
import { useI18n, type I18nContextType } from "./I18nProvider";
import { encodeCsvCell } from "@/src/lib/csv";
import { issueDisplayId } from "@/src/lib/issue-utils";

interface ExportOptions {
  issues: {
    redmineIssueId: number | null;
    localIssueNumber?: number | null;
    subject: string;
    statusName: string;
    priorityName?: string | null;
    projectName?: string | null;
    assignedToName?: string | null;
    dueDate?: string | null;
    updatedAt: string;
  }[];
  format: "csv" | "print";
}

export function ExportButton({ issues, format }: ExportOptions) {
  const { t, formatDate } = useI18n();

  const handleExport = useCallback(() => {
    if (format === "csv") {
      exportCSV(issues, t, formatDate);
    } else {
      printIssues(issues, t, formatDate);
    }
  }, [issues, format, t, formatDate]);

  return (
    <button type="button" onClick={handleExport} className="export-btn">
      {format === "csv" ? t("export.csvBtn") : t("export.printBtn")}
    </button>
  );
}

function exportCSV(issues: ExportOptions["issues"], t: I18nContextType["t"], formatDate: I18nContextType["formatDate"]) {
  const headers = [
    t("export.colId"),
    t("export.colSubject"),
    t("export.colStatus"),
    t("export.colPriority"),
    t("export.colProject"),
    t("export.colAssignee"),
    t("export.colDue"),
    t("export.colUpdated")
  ];
  const rows = issues.map((i) => [
    encodeCsvCell(issueDisplayId(i)),
    encodeCsvCell(i.subject, { alwaysQuote: true }),
    encodeCsvCell(i.statusName),
    encodeCsvCell(i.priorityName),
    encodeCsvCell(i.projectName),
    encodeCsvCell(i.assignedToName),
    encodeCsvCell(i.dueDate),
    encodeCsvCell(formatDate(i.updatedAt)),
  ]);

  const csv = [headers.map((header) => encodeCsvCell(header)), ...rows]
    .map((row) => row.join(","))
    .join("\n");

  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `issues-${new Date().toISOString().split("T")[0]}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function printIssues(issues: ExportOptions["issues"], t: I18nContextType["t"], formatDate: I18nContextType["formatDate"]) {
  const win = window.open("", "_blank");
  if (!win) return;

  const doc = win.document;
  if (!doc.doctype) {
    doc.insertBefore(doc.implementation.createDocumentType("html", "", ""), doc.documentElement);
  }

  const reportTitle = t("export.reportTitle");
  const title = doc.createElement("title");
  title.textContent = reportTitle;
  const style = doc.createElement("style");
  style.textContent = `
      body { font-family: system-ui, sans-serif; padding: 2rem; }
      h1 { margin-bottom: 1rem; }
      table { width: 100%; border-collapse: collapse; margin-top: 1rem; }
      th, td { border: 1px solid #ccc; padding: 0.5rem; text-align: left; }
      th { background: #f5f5f5; }
      tr:nth-child(even) { background: #fafafa; }
      .print-date { color: #666; margin-bottom: 1rem; }
      @media print {
        body { padding: 0; }
        button { display: none; }
      }
  `;
  doc.head.replaceChildren(title, style);

  const heading = doc.createElement("h1");
  heading.textContent = reportTitle;
  const printDate = doc.createElement("p");
  printDate.className = "print-date";
  printDate.textContent = t("export.generatedAt", { date: new Date().toLocaleString() });

  const table = doc.createElement("table");
  const header = table.createTHead().insertRow();
  for (const key of [
    "export.colId",
    "export.colSubject",
    "export.colStatus",
    "export.colPriority",
    "export.colProject",
    "export.colAssignee",
    "export.colDue",
  ] as const) {
    const cell = doc.createElement("th");
    cell.textContent = t(key);
    header.append(cell);
  }

  const body = table.createTBody();
  for (const issue of issues) {
    const row = body.insertRow();
    for (const value of [
      issueDisplayId(issue),
      issue.subject,
      issue.statusName,
      issue.priorityName ?? "-",
      issue.projectName ?? "-",
      issue.assignedToName ?? "-",
      issue.dueDate ? formatDate(issue.dueDate) : "-",
    ]) {
      row.insertCell().textContent = value;
    }
  }

  const printButton = doc.createElement("button");
  printButton.textContent = t("export.printBtnAction");
  const print = () => win.print();
  printButton.addEventListener("click", print);
  doc.body.replaceChildren(heading, printDate, table, printButton);

  if (doc.readyState === "complete") {
    print();
  } else {
    win.addEventListener("load", print, { once: true });
  }
}
