import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { ExportButton } from "@/src/components/ExportButton";

vi.mock("@/src/components/I18nProvider", () => ({
  useI18n: () => ({
    t: (key: string) => key,
    formatDate: (date: string) => date,
  }),
}));

it("renders markup-like issue fields as literal text in the print window", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const popup = frame.contentWindow!;
  const print = vi.spyOn(popup, "print").mockImplementation(() => {});
  const open = vi.spyOn(window, "open").mockReturnValue(popup);

  try {
    const issue = {
      redmineIssueId: 42,
      subject: "<img src=x>",
      description: "<p>Issue description</p>",
      statusName: '<script type="text/plain">window.__xss=1</script>',
      assignedToName: "<b>Assignee &amp; team</b>",
      updatedAt: "2026-11-30",
    };
    render(<ExportButton issues={[issue]} format="print" />);
    fireEvent.click(screen.getByRole("button", { name: "export.printBtn" }));

    const doc = popup.document;
    expect(doc.querySelector("tbody img, tbody script")).toBeNull();
    expect(doc.querySelectorAll("script")).toHaveLength(0);
    expect(Array.from(doc.querySelectorAll("tbody td"), (cell) => cell.textContent)).toEqual([
      "#42", issue.subject, issue.statusName, "-", "-", issue.assignedToName, "-",
    ]);
    expect(popup).not.toHaveProperty("__xss");

    expect(doc.title).toBe("export.reportTitle");
    expect(doc.querySelector("h1")?.textContent).toBe(doc.title);
    expect(doc.querySelector(".print-date")?.textContent).toBe("export.generatedAt");
    expect(doc.querySelector("style")?.textContent).toContain("@media print");
    expect(Array.from(doc.querySelectorAll("th"), (cell) => cell.textContent)).toEqual([
      "export.colId", "export.colSubject", "export.colStatus", "export.colPriority",
      "export.colProject", "export.colAssignee", "export.colDue",
    ]);

    if (doc.readyState !== "complete") {
      popup.dispatchEvent(new Event("load"));
    }
    expect(print).toHaveBeenCalledTimes(1);

    const printButton = doc.querySelector("button")!;
    expect(printButton.textContent).toBe("export.printBtnAction");
    printButton.click();
    expect(print).toHaveBeenCalledTimes(2);
  } finally {
    open.mockRestore();
    print.mockRestore();
    frame.remove();
  }
});
