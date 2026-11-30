import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExportButton } from "../ExportButton";
import { exportToCSV } from "../CustomReports";

vi.mock("../I18nProvider", () => ({
  useI18n: () => ({
    t: (key: string) => key,
    formatDate: (value: string) => value === "2026-11-30" ? value : "Nov 30, 2026",
  }),
}));

const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:csv");
const headers = "export.colId,export.colSubject,export.colStatus,export.colPriority,export.colProject,export.colAssignee,export.colDue,export.colUpdated";
const issue = {
  redmineIssueId: 42,
  subject: "Fix export",
  statusName: "Open",
  priorityName: "Normal",
  projectName: "Platform",
  assignedToName: "Alex",
  dueDate: "2026-12-01",
  updatedAt: "2026-11-30",
};

beforeEach(() => {
  createObjectURL.mockClear();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, {
    createObjectURL,
    revokeObjectURL: vi.fn(),
  }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function readDownload() {
  const blob = createObjectURL.mock.calls[0][0];
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

it("preserves the plain dashboard CSV byte for byte", async () => {
  render(<ExportButton issues={[issue]} format="csv" />);
  fireEvent.click(screen.getByRole("button", { name: "export.csvBtn" }));

  expect(await readDownload()).toBe(
    headers + '\n#42,"Fix export",Open,Normal,Platform,Alex,2026-12-01,2026-11-30',
  );
});

it("neutralizes formulas and quotes delimiters in dashboard issue fields", async () => {
  render(<ExportButton format="csv" issues={[
    {
      ...issue,
      subject: '=HYPERLINK("http://x")',
      statusName: "+1+1",
      updatedAt: "2026-11-30T12:00:00Z",
      priorityName: "-2",
      projectName: "@SUM(A1)",
      assignedToName: "\tcmd",
    },
    {
      ...issue,
      subject: "Title",
      statusName: "\r=1",
      projectName: 'Team, "North"\nPlatform',
    },
  ]} />);
  fireEvent.click(screen.getByRole("button", { name: "export.csvBtn" }));

  expect(await readDownload()).toBe([
    headers,
    `#42,"'=HYPERLINK(""http://x"")",'+1+1,'-2,'@SUM(A1),'\tcmd,2026-12-01,"Nov 30, 2026"`,
    `#42,"Title","'\r=1",Normal,"Team, ""North""\nPlatform",Alex,2026-12-01,2026-11-30`,
  ].join("\n"));
});

it("encodes free-form issue and project fields in custom reports", async () => {
  exportToCSV([
    { title: "Fix export", description: "Plain text", project: "Platform", hours: 2 },
    { title: "@SUM(A1)", description: 'Quoted "text"\nNext line', project: " +1,2", hours: -2 },
  ], "issues");

  expect(await readDownload()).toBe([
    "title,description,project,hours",
    "Fix export,Plain text,Platform,2",
    `'@SUM(A1),"Quoted ""text""\nNext line","' +1,2",-2`,
  ].join("\n"));
});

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
