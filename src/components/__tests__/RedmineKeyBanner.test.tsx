import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RedmineKeyBanner } from "@/src/components/RedmineKeyBanner";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

vi.mock("@/src/components/I18nProvider", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

function stubStatus(body: unknown, ok = true) {
  const fetchMock = vi.fn().mockResolvedValue({ ok, json: async () => body });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("RedmineKeyBanner", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks the user to reconnect when the Redmine key was rejected", async () => {
    const fetchMock = stubStatus({ redmineKeyRejected: true });

    render(<RedmineKeyBanner />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("auth.redmineKeyRejected");
    expect(screen.getByRole("link", { name: "auth.reconnect" })).toHaveAttribute("href", "/login");
    expect(fetchMock).toHaveBeenCalledWith("/api/sync/status", expect.objectContaining({ cache: "no-store" }));
  });

  it("shows nothing while the key works", async () => {
    const fetchMock = stubStatus({ redmineKeyRejected: false });

    render(<RedmineKeyBanner />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows nothing when the status request fails", async () => {
    const fetchMock = stubStatus({ error: "Unauthorized" }, false);

    render(<RedmineKeyBanner />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
