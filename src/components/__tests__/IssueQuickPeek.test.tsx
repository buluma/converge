import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IssueQuickPeek } from "../IssueQuickPeek";

const widthKey = "converge.issueQuickPeek.width";

vi.mock("../I18nProvider", () => ({
  useI18n: () => ({
    t: (_key: string, variables?: Record<string, string | number> | string, fallback?: string) =>
      typeof variables === "string" ? variables : fallback ?? _key,
  }),
}));

const props = { issueId: 42, onClose: vi.fn(), onOpenFullPage: vi.fn() };

function resizeViewport(width: number) {
  act(() => {
    vi.stubGlobal("innerWidth", width);
    window.dispatchEvent(new Event("resize"));
  });
}

function handle() {
  return screen.getByRole("separator", { name: "Resize ticket panel" });
}

beforeEach(() => {
  resizeViewport(1200);
  window.localStorage.removeItem(widthKey);
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("drags the left edge and restores the saved width after reopening", () => {
  const view = render(<IssueQuickPeek {...props} />);
  const grip = handle();
  grip.setPointerCapture = vi.fn();

  expect(screen.getByRole("dialog")).toHaveStyle({ width: "560px" });
  fireEvent.pointerDown(grip, { pointerId: 1, isPrimary: true, button: 0, clientX: 640 });
  expect(grip.setPointerCapture).toHaveBeenCalledWith(1);
  fireEvent.pointerMove(grip, { pointerId: 1, clientX: 420 });
  expect(screen.getByRole("dialog")).toHaveStyle({ width: "780px" });
  expect(window.localStorage.getItem(widthKey)).toBeNull();

  fireEvent.pointerUp(grip, { pointerId: 1, clientX: 420 });
  expect(window.localStorage.getItem(widthKey)).toBe("780");

  view.rerender(<IssueQuickPeek {...props} issueId={null} />);
  view.rerender(<IssueQuickPeek {...props} issueId={43} />);
  expect(screen.getByRole("dialog")).toHaveStyle({ width: "780px" });

  view.unmount();
  render(<IssueQuickPeek {...props} />);
  expect(screen.getByRole("dialog")).toHaveStyle({ width: "780px" });
});

it("supports keyboard resizing and clamps the width at both ends", () => {
  render(<IssueQuickPeek {...props} />);

  fireEvent.keyDown(handle(), { key: "ArrowLeft" });
  expect(handle()).toHaveAttribute("aria-valuenow", "584");
  fireEvent.keyDown(handle(), { key: "ArrowRight" });
  expect(handle()).toHaveAttribute("aria-valuenow", "560");
  fireEvent.keyDown(handle(), { key: "End" });
  fireEvent.keyDown(handle(), { key: "ArrowLeft" });
  expect(handle()).toHaveAttribute("aria-valuenow", "1152");
  fireEvent.keyDown(handle(), { key: "Home" });
  fireEvent.keyDown(handle(), { key: "ArrowRight" });
  expect(handle()).toHaveAttribute("aria-valuenow", "360");
  expect(window.localStorage.getItem(widthKey)).toBe("360");
});

it("fits the viewport without losing the saved desktop width", () => {
  window.localStorage.setItem(widthKey, "1050");
  render(<IssueQuickPeek {...props} />);

  resizeViewport(800);
  expect(handle()).toHaveAttribute("aria-valuenow", "752");
  expect(screen.getByRole("dialog")).toHaveStyle({ width: "752px" });

  resizeViewport(400);
  expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  expect(screen.getByRole("dialog")).toHaveStyle({ width: "100%" });

  resizeViewport(1200);
  expect(handle()).toHaveAttribute("aria-valuenow", "1050");
  expect(window.localStorage.getItem(widthKey)).toBe("1050");
});

it("restores the previous width when a drag is cancelled", () => {
  window.localStorage.setItem(widthKey, "700");
  render(<IssueQuickPeek {...props} />);
  const grip = handle();
  grip.setPointerCapture = vi.fn();

  fireEvent.pointerDown(grip, { pointerId: 1, isPrimary: true, button: 0, clientX: 500 });
  fireEvent.pointerMove(grip, { pointerId: 1, clientX: 300 });
  expect(grip).toHaveAttribute("aria-valuenow", "900");
  fireEvent.pointerCancel(grip, { pointerId: 1 });
  expect(grip).toHaveAttribute("aria-valuenow", "700");
  expect(window.localStorage.getItem(widthKey)).toBe("700");
});

it("ignores an invalid saved width and tolerates unavailable storage", () => {
  window.localStorage.setItem(widthKey, "Infinity");
  const view = render(<IssueQuickPeek {...props} />);
  expect(handle()).toHaveAttribute("aria-valuenow", "560");
  view.unmount();

  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Storage unavailable", "SecurityError");
  });
  render(<IssueQuickPeek {...props} />);
  fireEvent.keyDown(handle(), { key: "ArrowLeft" });
  expect(handle()).toHaveAttribute("aria-valuenow", "584");

  // The preference hook keeps that width in module memory; drop it so later tests read storage again.
  vi.restoreAllMocks();
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key: widthKey })); });
  expect(handle()).toHaveAttribute("aria-valuenow", "560");
});

it("resets to the default width on double-click", () => {
  window.localStorage.setItem(widthKey, "900");
  render(<IssueQuickPeek {...props} />);
  expect(handle()).toHaveAttribute("aria-valuenow", "900");

  fireEvent.doubleClick(handle());
  expect(handle()).toHaveAttribute("aria-valuenow", "560");
  expect(screen.getByRole("dialog")).toHaveStyle({ width: "560px" });
  expect(window.localStorage.getItem(widthKey)).toBe("560");
});

it("follows a width saved in another tab", () => {
  render(<IssueQuickPeek {...props} />);
  expect(handle()).toHaveAttribute("aria-valuenow", "560");

  act(() => {
    window.localStorage.setItem(widthKey, "820");
    window.dispatchEvent(new StorageEvent("storage", { key: widthKey, newValue: "820" }));
  });
  expect(handle()).toHaveAttribute("aria-valuenow", "820");
  expect(screen.getByRole("dialog")).toHaveStyle({ width: "820px" });
});

it("keeps the current preview when a previous request resolves late", async () => {
  const first = Promise.withResolvers<Response>();
  vi.mocked(fetch).mockReturnValueOnce(first.promise).mockResolvedValueOnce(Response.json({}));
  const view = render(<IssueQuickPeek {...props} />);
  view.rerender(<IssueQuickPeek {...props} issueId="local-ticket" />);
  await screen.findByText("Issue not found");
  await act(async () => first.resolve(Response.json({ issue: { id: "earlier", redmineIssueId: 42, subject: "Earlier", journals: [], githubLinks: [] } })));
  expect(screen.queryByText("#42")).toBeNull();
  expect(screen.getByText("Issue not found")).toBeInTheDocument();
});
