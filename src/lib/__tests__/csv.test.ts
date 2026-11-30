import { describe, expect, it } from "vitest";
import { encodeCsvCell } from "../csv";

describe("encodeCsvCell", () => {
  it.each([
    ['=HYPERLINK("http://x")', `"'=HYPERLINK(""http://x"")"`],
    ["+1+1", "'+1+1"],
    ["-2", "'-2"],
    ["@SUM(A1)", "'@SUM(A1)"],
    [" \tcmd", "' \tcmd"],
    ["\r=1", "\"'\r=1\""],
    ["  +1", "'  +1"],
    ['a,"b"\nc', '"a,""b""\nc"'],
    ["a\rb", '"a\rb"'],
    ["Plain text", "Plain text"],
    [-2, "-2"],
    [null, ""],
  ])("encodes %j as %j", (input, expected) => {
    expect(encodeCsvCell(input)).toBe(expected);
  });

  it("preserves the usual string representation of dates", () => {
    const date = new Date("2026-11-30T00:00:00Z");
    expect(encodeCsvCell(date)).toBe(String(date));
  });
});
