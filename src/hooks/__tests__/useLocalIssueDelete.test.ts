import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLocalIssueDelete } from "@/src/hooks/useLocalIssueDelete";

const { router } = vi.hoisted(() => ({ router: { push: vi.fn(), replace: vi.fn() } }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));

const t = (key: string) => key;

function setup(ok = true) {
  let resolveFetch: (value: { ok: boolean }) => void = () => {};
  const fetchMock = vi.fn(
    () => new Promise<{ ok: boolean }>((resolve) => {
      resolveFetch = resolve;
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const onError = vi.fn();
  const hook = renderHook(() => useLocalIssueDelete({ issueId: "local-1", t, onError }));
  return { hook, fetchMock, onError, respond: () => resolveFetch({ ok }) };
}

describe("useLocalIssueDelete", () => {
  beforeEach(() => {
    router.push.mockClear();
    router.replace.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("deletes once and replaces the history entry so Back can't reopen the issue", async () => {
    const { hook, fetchMock, onError, respond } = setup();

    let first!: Promise<void>;
    act(() => {
      first = hook.result.current.deleteIssue();
    });
    expect(hook.result.current.deleting).toBe(true);

    // A second click while the first request runs does nothing.
    await act(async () => {
      await hook.result.current.deleteIssue();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      respond();
      await first;
    });

    expect(fetchMock).toHaveBeenCalledWith("/api/issues/local/local-1", { method: "DELETE" });
    expect(router.replace).toHaveBeenCalledWith("/");
    expect(router.push).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    // Stays disabled until the page unmounts, so a click during navigation can't delete again.
    expect(hook.result.current.deleting).toBe(true);
    await act(async () => {
      await hook.result.current.deleteIssue();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports a failed delete with the delete message and allows a retry", async () => {
    const { hook, fetchMock, onError, respond } = setup(false);

    await act(async () => {
      const pending = hook.result.current.deleteIssue();
      respond();
      await pending;
    });

    expect(onError).toHaveBeenCalledWith("issues.messages.deleteFailed");
    expect(router.replace).not.toHaveBeenCalled();
    expect(hook.result.current.deleting).toBe(false);

    act(() => {
      void hook.result.current.deleteIssue();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports a network error with the delete message", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const onError = vi.fn();
    const { result } = renderHook(() => useLocalIssueDelete({ issueId: "local-1", t, onError }));

    await act(async () => {
      await result.current.deleteIssue();
    });

    expect(onError).toHaveBeenCalledWith("issues.messages.deleteFailed");
    expect(result.current.deleting).toBe(false);
  });
});
