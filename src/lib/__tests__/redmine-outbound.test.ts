import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/src/lib/env", () => ({
  env: {
    redmineAllowedBaseUrls: ["https://redmine.example.com"],
    redmineBaseUrl: undefined,
    redmineInsecureTlsHosts: [],
  },
}));

import { RedmineClient } from "@/src/lib/redmine";
import { RedmineDestinationError } from "@/src/lib/redmine-destination";

describe("RedmineClient outbound policy (CON-65)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refuses to send the API key to a server that is not approved, even with a stored credential", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new RedmineClient("https://attacker.example.net", "secret-key");

    await expect(client.getCurrentUser()).rejects.toBeInstanceOf(RedmineDestinationError);
    await expect(client.downloadAttachment("/attachments/download/1/a.png")).rejects.toBeInstanceOf(RedmineDestinationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks fetch not to follow redirects", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ user: { id: 1, login: "a", firstname: "A", lastname: "B" } }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await new RedmineClient("https://redmine.example.com/", "secret-key").getCurrentUser();

    expect(fetchMock).toHaveBeenCalledWith("https://redmine.example.com/users/current.json", expect.objectContaining({ redirect: "error" }));
  });
});

describe("RedmineClient against a redirecting server", () => {
  it("does not carry the API key to the redirect target and says why it stopped", async () => {
    const seenKeys: Array<string | undefined> = [];
    const target = http.createServer((req, res) => {
      seenKeys.push(req.headers["x-redmine-api-key"] as string | undefined);
      res.end("{}");
    });
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    const targetPort = (target.address() as AddressInfo).port;
    const redirector = http.createServer((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${targetPort}/users/current.json` });
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}`;

    try {
      const { env } = await import("@/src/lib/env");
      env.redmineAllowedBaseUrls.push(base);
      await expect(new RedmineClient(base, "secret-key").getCurrentUser()).rejects.toThrow(/redirect/i);
      expect(seenKeys).toEqual([]);
    } finally {
      redirector.close();
      target.close();
    }
  });
});
