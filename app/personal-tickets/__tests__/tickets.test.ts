import { describe, expect, it } from "vitest";
import { quickDraft, nextDate, threadKey, matchesView, type Ticket } from "../tickets";

describe("personal ticket planning", () => {
  it("only parses an explicit trailing date shortcut", () => {
    expect(quickDraft("Ship tomorrow", "2026-12-31")).toEqual({ subject: "Ship tomorrow" });
    expect(quickDraft("Ship @tomorrow", "2026-12-31")).toEqual({ subject: "Ship", dueDate: "2027-01-01" });
  });
  it("clamps monthly repeats and handles leap years", () => {
    expect(nextDate("2028-01-31", "monthly")).toBe("2028-02-29");
    expect(nextDate("2026-12-31", "weekly")).toBe("2027-01-07");
  });
  it("recognizes reply chains without changing original titles", () => {
    expect(threadKey("[Email] Re: Fwd:  VPN down")).toBe(threadKey("[Email] VPN DOWN"));
    expect(threadKey("[Email] VPN down")).not.toBe(threadKey("[Email] VPN up"));
  });
  it("keeps archived and snoozed mail out of today's inbox", () => {
    const ticket = { subject: "[Email] Alert", statusName: "New", dueDate: "2026-12-17", plan: {} } as Ticket;
    expect(matchesView(ticket, "Inbox", "2026-12-17")).toBe(true);
    expect(matchesView(ticket, "Today", "2026-12-17")).toBe(true);
    expect(matchesView(ticket, "Overdue", "2026-12-17")).toBe(false);
    expect(matchesView({ ...ticket, plan: { snooze: "2026-12-18" } }, "Inbox", "2026-12-17")).toBe(false);
    expect(matchesView({ ...ticket, plan: { archived: true } }, "Today", "2026-12-17")).toBe(false);
    expect(matchesView({ ...ticket, statusName: "Closed" }, "Overdue", "2026-12-18")).toBe(false);
  });
});
