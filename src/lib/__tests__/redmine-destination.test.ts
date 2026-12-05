import { describe, expect, it } from "vitest";
import { assertRedmineBaseUrlAllowed, RedmineDestinationError } from "@/src/lib/redmine-destination";

const prod = { allowed: [] as string[], configuredBaseUrl: undefined as string | undefined, production: true };
const dev = { ...prod, production: false };

describe("assertRedmineBaseUrlAllowed", () => {
  it("accepts a listed server, ignoring a trailing slash on either side", () => {
    const policy = { ...prod, allowed: ["https://redmine.example.com/"] };
    expect(() => assertRedmineBaseUrlAllowed("https://redmine.example.com", policy)).not.toThrow();
    expect(() => assertRedmineBaseUrlAllowed("https://redmine.example.com/", policy)).not.toThrow();
  });

  it("refuses a server that is not listed", () => {
    const policy = { ...prod, allowed: ["https://redmine.example.com"] };
    expect(() => assertRedmineBaseUrlAllowed("https://attacker.example.net", policy)).toThrow(RedmineDestinationError);
    expect(() => assertRedmineBaseUrlAllowed("https://redmine.example.com.attacker.example.net", policy)).toThrow(
      "Redmine base URL is not allowed in this environment",
    );
  });

  it("refuses a listed host on another scheme, port or path", () => {
    const policy = { ...prod, allowed: ["https://redmine.example.com"] };
    for (const url of ["http://redmine.example.com", "https://redmine.example.com:8443", "https://redmine.example.com/other"]) {
      expect(() => assertRedmineBaseUrlAllowed(url, policy), url).toThrow(RedmineDestinationError);
    }
  });

  it("always approves the server configured in REDMINE_BASE_URL", () => {
    const policy = { ...prod, allowed: ["https://other.example.com"], configuredBaseUrl: "https://redmine.example.com/" };
    expect(() => assertRedmineBaseUrlAllowed("https://redmine.example.com", policy)).not.toThrow();
  });

  it("keeps an explicitly listed private server working", () => {
    const policy = { ...prod, allowed: ["http://10.0.0.5:3000/redmine"] };
    expect(() => assertRedmineBaseUrlAllowed("http://10.0.0.5:3000/redmine", policy)).not.toThrow();
  });

  it("refuses every server in production when nothing is approved", () => {
    expect(() => assertRedmineBaseUrlAllowed("https://redmine.example.com", prod)).toThrow(/REDMINE_ALLOWED_BASE_URLS/);
  });

  it("in production with no list, approves only REDMINE_BASE_URL", () => {
    const policy = { ...prod, configuredBaseUrl: "https://redmine.example.com" };
    expect(() => assertRedmineBaseUrlAllowed("https://redmine.example.com", policy)).not.toThrow();
    expect(() => assertRedmineBaseUrlAllowed("https://attacker.example.net", policy)).toThrow(RedmineDestinationError);
  });

  it("outside production with no list, allows any http(s) server", () => {
    expect(() => assertRedmineBaseUrlAllowed("http://localhost:3000", dev)).not.toThrow();
  });

  it("refuses non-http schemes and URLs carrying credentials even when nothing is enforced", () => {
    for (const url of ["file:///etc/passwd", "ftp://redmine.example.com", "https://user:pass@redmine.example.com", "not a url"]) {
      expect(() => assertRedmineBaseUrlAllowed(url, dev), url).toThrow(RedmineDestinationError);
    }
  });
});
