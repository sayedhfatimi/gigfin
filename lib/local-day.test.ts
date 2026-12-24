import { describe, expect, it } from "vitest";
import { localDateOf, msUntilNextLocalMidnight } from "./local-day";

describe("localDateOf", () => {
  it("formats the local calendar date", () => {
    expect(localDateOf(new Date(2026, 11, 24, 23, 59))).toBe("2026-12-24");
    expect(localDateOf(new Date(2027, 0, 1, 0, 0))).toBe("2027-01-01");
  });
});

describe("msUntilNextLocalMidnight (R3-15, R4-11)", () => {
  it("counts to the next local midnight", () => {
    expect(msUntilNextLocalMidnight(new Date(2026, 11, 24, 23, 59, 0))).toBe(
      60_000,
    );
    expect(msUntilNextLocalMidnight(new Date(2026, 11, 24, 0, 0, 0))).toBe(
      new Date(2026, 11, 25).getTime() - new Date(2026, 11, 24).getTime(),
    );
  });

  it("is always positive", () => {
    expect(
      msUntilNextLocalMidnight(new Date(2026, 11, 24, 23, 59, 59, 999)),
    ).toBe(1);
  });
});
