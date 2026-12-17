import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { CommandPalette } from "@/src/components/dashboard/CommandPalette";

vi.mock("@/src/components/I18nProvider", () => ({
  useI18n: () => ({
    t: (key: string, vars?: Record<string, string | number> | string, fallback?: string) => {
      if (typeof vars === "string") return vars;
      return fallback ?? key;
    },
  }),
}));

describe("CommandPalette", () => {
  // jsdom does not implement scrollIntoView, which the arrow keys call.
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });
  afterEach(() => { Element.prototype.scrollIntoView = originalScrollIntoView; });

  it("runs the last remaining command when the list shrinks under the cursor", () => {
    const first = vi.fn();
    const second = vi.fn();
    const onClose = vi.fn();
    const commands = [
      { label: "Reset filters", run: first },
      { label: "View · Mine", run: second },
      { label: "View · Overdue", run: vi.fn() },
    ];
    const { rerender } = render(<CommandPalette commands={commands} onClose={onClose} />);
    const input = screen.getByLabelText("Find a command");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });

    rerender(<CommandPalette commands={commands.slice(0, 2)} onClose={onClose} />);
    expect(screen.getByRole("button", { name: "View · Mine" })).toHaveAttribute("aria-current", "true");
    fireEvent.keyDown(input, { key: "Enter" });

    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
