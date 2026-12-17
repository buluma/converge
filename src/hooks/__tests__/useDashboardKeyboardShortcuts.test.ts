import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { createRef } from "react";

import { useDashboardKeyboardShortcuts } from "@/src/hooks/useDashboardKeyboardShortcuts";

const { router } = vi.hoisted(() => ({ router: { push: vi.fn() } }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));

function fireKey(key: string, opts: Partial<KeyboardEventInit> & { target?: EventTarget } = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, ...opts });
  if (opts.target) {
    Object.defineProperty(event, "target", { value: opts.target, configurable: true });
  }
  window.dispatchEvent(event);
  return event;
}

function baseParams(overrides: Partial<Parameters<typeof useDashboardKeyboardShortcuts>[0]> = {}) {
  return {
    onOpenCommands: vi.fn(),
    showShortcutHelp: false,
    setShowShortcutHelp: vi.fn(),
    selectedIssueId: null,
    setSelectedIssueId: vi.fn(),
    searchInputRef: createRef<HTMLInputElement>(),
    resetFilters: vi.fn(),
    manualRefreshBusy: false,
    onManualPull: vi.fn(),
    aiAvailable: false,
    setAiSearchOpen: vi.fn(),
    ...overrides,
  };
}

describe("useDashboardKeyboardShortcuts", () => {
  beforeEach(() => {
    router.push.mockClear();
  });

  it("opens commands with Ctrl or Cmd K", () => {
    const params = baseParams();
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("k", { ctrlKey: true });
    fireKey("k", { metaKey: true });
    expect(params.onOpenCommands).toHaveBeenCalledTimes(2);
  });

  it("Escape closes shortcut help first if it's open", () => {
    const params = baseParams({ showShortcutHelp: true, selectedIssueId: 5 });
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("Escape");
    expect(params.setShowShortcutHelp).toHaveBeenCalledWith(false);
    expect(params.setSelectedIssueId).not.toHaveBeenCalled();
  });

  it("Escape clears the selected issue when shortcut help is closed", () => {
    const params = baseParams({ showShortcutHelp: false, selectedIssueId: 5 });
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("Escape");
    expect(params.setSelectedIssueId).toHaveBeenCalledWith(null);
  });

  it("/ focuses the search input", () => {
    const params = baseParams();
    const input = document.createElement("input");
    document.body.appendChild(input);
    params.searchInputRef.current = input;
    const focusSpy = vi.spyOn(input, "focus");
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("/");
    expect(focusSpy).toHaveBeenCalled();
    document.body.removeChild(input);
  });

  it("ignores shortcuts while typing in a text field", () => {
    const params = baseParams();
    const input = document.createElement("input");
    document.body.appendChild(input);
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("f", { target: input });
    expect(params.resetFilters).not.toHaveBeenCalled();
    document.body.removeChild(input);
  });

  it("f resets filters", () => {
    const params = baseParams();
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("f");
    expect(params.resetFilters).toHaveBeenCalledTimes(1);
  });

  it("r triggers a manual pull when not already busy", () => {
    const params = baseParams({ manualRefreshBusy: false });
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("r");
    expect(params.onManualPull).toHaveBeenCalledTimes(1);
  });

  it("r does nothing while a manual pull is already busy", () => {
    const params = baseParams({ manualRefreshBusy: true });
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("r");
    expect(params.onManualPull).not.toHaveBeenCalled();
  });

  it("g navigates to /reports", () => {
    const params = baseParams();
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("g");
    expect(router.push).toHaveBeenCalledWith("/reports");
  });

  it("o navigates to /ops", () => {
    const params = baseParams();
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("o");
    expect(router.push).toHaveBeenCalledWith("/ops");
  });

  it.each([
    ["ctrlKey"],
    ["metaKey"],
    ["altKey"],
  ] as const)("leaves single-key shortcuts to the browser while %s is held", (modifier) => {
    const params = baseParams({ aiAvailable: true });
    const input = document.createElement("input");
    params.searchInputRef.current = input;
    const focus = vi.spyOn(input, "focus");
    renderHook(() => useDashboardKeyboardShortcuts(params));

    const events = ["r", "o", "g", "f", "a", "/", "?"].map((key) => fireKey(key, { [modifier]: true, cancelable: true }));

    expect(events.some((event) => event.defaultPrevented)).toBe(false);
    expect(params.onManualPull).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(params.resetFilters).not.toHaveBeenCalled();
    expect(params.setAiSearchOpen).not.toHaveBeenCalled();
    expect(params.setShowShortcutHelp).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });

  it("? toggles shortcut help", () => {
    const params = baseParams();
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("?");
    expect(params.setShowShortcutHelp).toHaveBeenCalledTimes(1);
    const updater = (params.setShowShortcutHelp as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(typeof updater === "function" ? updater(false) : updater).toBe(true);
  });

  it("? closes the shortcut help even though it is an open modal dialog", () => {
    const params = baseParams({ showShortcutHelp: true });
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    try {
      renderHook(() => useDashboardKeyboardShortcuts(params));
      fireKey("?");
      expect(params.setShowShortcutHelp).toHaveBeenCalledWith(false);
    } finally {
      document.body.removeChild(dialog);
    }
  });

  it("a toggles AI search only when AI is available", () => {
    const params = baseParams({ aiAvailable: false });
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("a");
    expect(params.setAiSearchOpen).not.toHaveBeenCalled();
  });

  it("a toggles AI search when AI is available", () => {
    const params = baseParams({ aiAvailable: true });
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("a");
    expect(params.setAiSearchOpen).toHaveBeenCalledTimes(1);
  });

  it("Alt+1 scrolls to the summary-insights section", () => {
    const params = baseParams();
    const el = document.createElement("div");
    el.id = "summary-insights";
    document.body.appendChild(el);
    const scrollSpy = vi.fn();
    // jsdom doesn't implement scrollIntoView at all.
    el.scrollIntoView = scrollSpy;
    renderHook(() => useDashboardKeyboardShortcuts(params));
    fireKey("1", { altKey: true });
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    document.body.removeChild(el);
  });

  it("removes the listener on unmount", () => {
    const params = baseParams();
    const { unmount } = renderHook(() => useDashboardKeyboardShortcuts(params));
    unmount();
    fireKey("f");
    expect(params.resetFilters).not.toHaveBeenCalled();
  });
});
