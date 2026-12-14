import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const { mockLogEvent } = vi.hoisted(() => ({ mockLogEvent: vi.fn() }));
vi.mock("@/src/lib/log", () => ({ logEvent: mockLogEvent }));

import { githubRepoExists, resetGithubRepoCache } from "@/src/lib/github-repos";

const fetchMock = vi.fn();

describe("githubRepoExists", () => {
  const originalToken = process.env.GITHUB_TOKEN;

  beforeEach(() => {
    vi.clearAllMocks();
    resetGithubRepoCache();
    delete process.env.GITHUB_TOKEN;
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = originalToken;
  });

  it("is true when GitHub returns the repository", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    expect(await githubRepoExists("buluma/diffchecker-rs")).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.github.com/repos/buluma/diffchecker-rs",
      expect.objectContaining({
        headers: expect.objectContaining({
          Accept: "application/vnd.github+json",
          "User-Agent": "converge",
        }),
      })
    );
    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it("is false on a 404", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 404 }));

    expect(await githubRepoExists("buluma/redmine-dashboard-ui-polish")).toBe(false);
  });

  it("sends GITHUB_TOKEN when it is set", async () => {
    process.env.GITHUB_TOKEN = "test-token";
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    await githubRepoExists("buluma/private-repo");

    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-token");
  });

  it("caches a definite answer", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    await githubRepoExists("buluma/diffchecker-rs");
    expect(await githubRepoExists("buluma/diffchecker-rs")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is null, logged and not cached when GitHub refuses or errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 403 }));
    expect(await githubRepoExists("buluma/diffchecker-rs")).toBeNull();
    expect(mockLogEvent).toHaveBeenCalledWith(
      "correlation.github_repo_lookup_failed",
      expect.objectContaining({ repositoryFullName: "buluma/diffchecker-rs", status: 403 }),
      "warn"
    );

    fetchMock.mockRejectedValueOnce(new Error("network down"));
    expect(await githubRepoExists("buluma/diffchecker-rs")).toBeNull();

    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 200 }));
    expect(await githubRepoExists("buluma/diffchecker-rs")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("is false without a request for a name that can't be a repository", async () => {
    expect(await githubRepoExists("buluma/2026-12-01 chat session")).toBe(false);
    expect(await githubRepoExists("diffchecker-rs")).toBe(false);
    expect(await githubRepoExists("a/b/c")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
