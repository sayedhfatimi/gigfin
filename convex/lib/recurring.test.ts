import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { advance, dueDates, firstOnOrAfter, resolveToday } from "./recurring";

describe("advance", () => {
  it("adds 7 days for weekly (crossing a month boundary)", () => {
    expect(advance("2025-01-01", "weekly")).toBe("2025-01-08");
    expect(advance("2025-01-28", "weekly")).toBe("2025-02-04");
  });

  it("adds 14 days for biweekly", () => {
    expect(advance("2025-01-01", "biweekly")).toBe("2025-01-15");
  });

  it("adds a month for monthly, clamping at month-end", () => {
    expect(advance("2025-01-15", "monthly")).toBe("2025-02-15");
    expect(advance("2025-01-31", "monthly")).toBe("2025-02-28"); // not Mar 3
    expect(advance("2024-01-31", "monthly")).toBe("2024-02-29"); // leap year
    expect(advance("2025-03-31", "monthly")).toBe("2025-04-30"); // Apr has 30
    expect(advance("2025-12-31", "monthly")).toBe("2026-01-31"); // year rollover
  });

  it("adds three months for quarterly, clamping", () => {
    expect(advance("2025-01-15", "quarterly")).toBe("2025-04-15");
    expect(advance("2024-11-30", "quarterly")).toBe("2025-02-28"); // Feb clamps
  });

  it("adds a year for yearly, clamping Feb 29", () => {
    expect(advance("2025-03-10", "yearly")).toBe("2026-03-10");
    expect(advance("2024-02-29", "yearly")).toBe("2025-02-28"); // non-leap target
  });
});

describe("advance with an anchor day (R1-04)", () => {
  it("returns to the 31st after a short month", () => {
    expect(advance("2026-01-31", "monthly", 31)).toBe("2026-02-28");
    expect(advance("2026-02-28", "monthly", 31)).toBe("2026-03-31");
    expect(advance("2026-03-31", "monthly", 31)).toBe("2026-04-30");
    expect(advance("2026-04-30", "monthly", 31)).toBe("2026-05-31");
  });

  it("keeps a 30th schedule on the 30th after February", () => {
    expect(advance("2026-02-28", "monthly", 30)).toBe("2026-03-30");
  });

  it("returns a yearly Feb 29 schedule to the 29th in leap years", () => {
    expect(advance("2024-02-29", "yearly", 29)).toBe("2025-02-28");
    expect(advance("2025-02-28", "yearly", 29)).toBe("2026-02-28");
    expect(advance("2027-02-28", "yearly", 29)).toBe("2028-02-29");
  });

  it("anchors quarterly schedules too", () => {
    expect(advance("2025-11-30", "quarterly", 31)).toBe("2026-02-28");
    expect(advance("2026-02-28", "quarterly", 31)).toBe("2026-05-31");
  });

  it("ignores the anchor for weekly and biweekly", () => {
    expect(advance("2026-01-31", "weekly", 31)).toBe("2026-02-07");
    expect(advance("2026-01-31", "biweekly", 31)).toBe("2026-02-14");
  });

  it("without an anchor (rows created before anchors) keeps the old clamp", () => {
    expect(advance("2026-02-28", "monthly")).toBe("2026-03-28");
  });
});

describe("dueDates", () => {
  it("lists due dates up to today, capped, and the next date", () => {
    expect(dueDates("2026-01-31", "monthly", 31, "2026-05-31", 60)).toEqual({
      dates: [
        "2026-01-31",
        "2026-02-28",
        "2026-03-31",
        "2026-04-30",
        "2026-05-31",
      ],
      next: "2026-06-30",
    });
    expect(dueDates("2026-01-01", "weekly", 1, "2026-12-31", 2)).toEqual({
      dates: ["2026-01-01", "2026-01-08"],
      next: "2026-01-15",
    });
    expect(dueDates("2027-01-01", "weekly", 1, "2026-12-31", 60)).toEqual({
      dates: [],
      next: "2027-01-01",
    });
  });
});

describe("firstOnOrAfter (R3-06)", () => {
  it("skips paused periods to the first due date on or after today", () => {
    // Mondays from 2026-06-01; today is Thursday 2026-12-24.
    expect(firstOnOrAfter("2026-06-01", "weekly", 1, "2026-12-24")).toBe(
      "2026-12-28",
    );
    expect(firstOnOrAfter("2026-06-01", "weekly", 1, "2026-12-28")).toBe(
      "2026-12-28",
    );
    expect(firstOnOrAfter("2026-01-31", "monthly", 31, "2026-04-15")).toBe(
      "2026-04-30",
    );
    expect(firstOnOrAfter("2027-03-01", "monthly", 1, "2026-12-24")).toBe(
      "2027-03-01",
    );
  });
});

describe("resolveToday (R1-11)", () => {
  const now = Date.UTC(2027, 0, 1, 2, 0); // 2027-01-01 02:00 UTC
  it("defaults to the UTC date", () => {
    expect(resolveToday(undefined, now)).toBe("2027-01-01");
  });
  it("accepts a client date within one day of UTC", () => {
    expect(resolveToday("2026-12-31", now)).toBe("2026-12-31");
    expect(resolveToday("2027-01-02", now)).toBe("2027-01-02");
  });
  it("refuses a client date further away or malformed", () => {
    expect(() => resolveToday("2026-12-30", now)).toThrow();
    expect(() => resolveToday("2027-01-03", now)).toThrow();
    expect(() => resolveToday("2027-02-30", now)).toThrow();
  });
});

describe("firstOnOrAfter runaway guard (R1-04 follow-up)", () => {
  it("throws a ConvexError rather than a plain Error", () => {
    expect(() =>
      firstOnOrAfter("1000-01-01", "weekly", undefined, "9000-01-01"),
    ).toThrow(ConvexError);
  });
});
