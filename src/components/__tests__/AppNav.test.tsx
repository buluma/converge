import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { AppNav } from "@/src/components/AppNav";

const { mockReplace, mockRefresh } = vi.hoisted(() => ({ mockReplace: vi.fn(), mockRefresh: vi.fn() }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ replace: mockReplace, refresh: mockRefresh }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

vi.mock("@/src/components/I18nProvider", () => ({
  useI18n: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@/src/components/ThemeToggle", () => ({
  ThemeToggle: () => <button type="button">theme</button>,
}));

vi.mock("@/src/components/LanguageSwitcher", () => ({
  LanguageSwitcher: () => <button type="button">language</button>,
}));

describe("AppNav mobile more sheet", () => {
  it("returns focus to More after the sheet closes with Escape", async () => {
    // jsdom 31 applies the component's media queries against a fixed 1024px
    // viewport, where `.nav-mobile-more` is display: none (and so neither
    // accessible nor focusable). Apply the mobile rule that shows it.
    const mobile = document.createElement("style");
    mobile.textContent = ".nav-mobile-more { display: flex !important; }";
    document.head.appendChild(mobile);
    onTestFinished(() => mobile.remove());

    render(<AppNav displayName="Alex" />);

    const more = screen.getByRole("button", { name: "nav.tooltips.more" });
    more.focus();
    fireEvent.click(more);
    const sheet = within(screen.getByRole("dialog", { name: "nav.tooltips.more" }));
    expect(sheet.getByText("Alex")).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: "theme" })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: "auth.logout" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "nav.tooltips.more" })).not.toBeInTheDocument();
      expect(more).toHaveFocus();
    });
  });
});

describe("AppNav logout", () => {
  it("ends the session and goes to the login page", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    render(<AppNav />);
    fireEvent.click(screen.getByRole("button", { name: "auth.logout" }));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/login"));
    expect(fetchMock).toHaveBeenCalledWith("/api/session/me", { method: "DELETE" });
    expect(mockRefresh).toHaveBeenCalled();
  });
});
