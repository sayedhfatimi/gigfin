import { describe, expect, it } from "vitest";
import {
  addDaysISO,
  getTimeframeRange,
  inRange,
  taxYearLabel,
  taxYearOf,
  taxYearRange,
  timeframeLabel,
} from "./dates";

// 2026-06-11 is a Thursday (Jan 1 2026 = Thursday).
const REF = "2026-06-11";

describe("getTimeframeRange", () => {
  it("today / yesterday", () => {
    expect(getTimeframeRange("today", REF)).toEqual({
      start: "2026-06-11",
      end: "2026-06-11",
    });
    expect(getTimeframeRange("yesterday", REF)).toEqual({
      start: "2026-06-10",
      end: "2026-06-10",
    });
  });

  it("weekly starts on Monday", () => {
    expect(getTimeframeRange("weekly", REF)).toEqual({
      start: "2026-06-08",
      end: "2026-06-11",
    });
  });

  it("monthly / yearToDate", () => {
    expect(getTimeframeRange("monthly", REF)).toEqual({
      start: "2026-06-01",
      end: "2026-06-11",
    });
    expect(getTimeframeRange("yearToDate", REF)).toEqual({
      start: "2026-01-01",
      end: "2026-06-11",
    });
  });

  it("last12Months covers exactly the last 12 months, one anniversary only", () => {
    expect(getTimeframeRange("last12Months", REF)).toEqual({
      start: "2025-06-12",
      end: "2026-06-11",
    });
    // Month and leap-day ends: 365 or 366 days, never both anniversaries.
    expect(getTimeframeRange("last12Months", "2026-01-31").start).toBe(
      "2025-02-01",
    );
    expect(getTimeframeRange("last12Months", "2028-02-29").start).toBe(
      "2027-03-01",
    );
    expect(getTimeframeRange("last12Months", "2026-12-31").start).toBe(
      "2026-01-01",
    );
  });

  it("consecutive last12Months windows never count a day twice", () => {
    const today = getTimeframeRange("last12Months", "2026-06-11");
    const yearAgo = getTimeframeRange("last12Months", "2025-06-11");
    expect(inRange(yearAgo.end, today)).toBe(false);
    expect(addDaysISO(yearAgo.end, 1)).toBe(today.start);
  });

  it("all covers everything up to the reference", () => {
    expect(getTimeframeRange("all", REF)).toEqual({
      start: "0000-01-01",
      end: "2026-06-11",
    });
  });
});

describe("inRange", () => {
  it("is inclusive of both bounds", () => {
    const r = getTimeframeRange("monthly", REF);
    expect(inRange("2026-06-01", r)).toBe(true);
    expect(inRange("2026-06-11", r)).toBe(true);
    expect(inRange("2026-05-31", r)).toBe(false);
    expect(inRange("2026-06-12", r)).toBe(false);
  });
});

describe("addDaysISO", () => {
  it("crosses month boundaries", () => {
    expect(addDaysISO("2026-06-30", 1)).toBe("2026-07-01");
    expect(addDaysISO("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("timeframeLabel", () => {
  it("returns the option label", () => {
    expect(timeframeLabel("monthly")).toBe("This month");
    expect(timeframeLabel("all")).toBe("All time");
  });
});

describe("tax years", () => {
  it("UK tax years run 6 April to 5 April, named by their first year", () => {
    expect(taxYearOf("UK", "2026-04-05")).toBe(2025);
    expect(taxYearOf("UK", "2026-04-06")).toBe(2026);
    expect(taxYearOf("UK", "2026-12-24")).toBe(2026);
    expect(taxYearOf("UK", "2027-01-01")).toBe(2026);
    expect(taxYearRange("UK", 2026)).toEqual({
      start: "2026-04-06",
      end: "2027-04-05",
    });
    expect(taxYearLabel("UK", 2026)).toBe("2026/27");
    expect(taxYearLabel("UK", 2099)).toBe("2099/00");
  });

  it("US tax years are calendar years", () => {
    expect(taxYearOf("US", "2026-01-01")).toBe(2026);
    expect(taxYearOf("US", "2026-12-31")).toBe(2026);
    expect(taxYearRange("US", 2026)).toEqual({
      start: "2026-01-01",
      end: "2026-12-31",
    });
    expect(taxYearLabel("US", 2026)).toBe("2026");
  });

  it("windows of consecutive tax years meet without a gap or overlap", () => {
    for (const j of ["UK", "US"] as const) {
      const a = taxYearRange(j, 2025);
      const b = taxYearRange(j, 2026);
      expect(addDaysISO(a.end, 1)).toBe(b.start);
      expect(taxYearOf(j, a.end)).toBe(2025);
      expect(taxYearOf(j, b.start)).toBe(2026);
    }
  });
});
