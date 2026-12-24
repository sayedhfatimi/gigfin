import { describe, expect, it } from "vitest";
import { currencyCode, isIsoDate, minorUnits } from "./common";
import { odometerImportRowSchema } from "./odometer";
import { shiftDuration } from "./shift";

describe("isIsoDate", () => {
  it.each([
    "2026-01-01",
    "2024-02-29",
    "2026-12-31",
    "1970-01-01",
    "2100-12-31",
  ])("accepts %s", (d) => expect(isIsoDate(d)).toBe(true));
  it.each([
    "2026-02-29",
    "1969-12-31",
    "2101-01-01",
    "0001-01-01",
    "2026-02-31",
    "2026-04-31",
    "2026-13-01",
    "2026-00-10",
    "2026-01-00",
    "2026-01-01x",
    "2026-1-1",
    "01/06/2025",
    "",
  ])("refuses %j", (d) => expect(isIsoDate(d)).toBe(false));
});

describe("minorUnits", () => {
  it.each([0, 1, 4150])("accepts %s", (n) =>
    expect(minorUnits.safeParse(n).success).toBe(true),
  );
  it.each([-1, 12.345, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses %s",
    (n) => expect(minorUnits.safeParse(n).success).toBe(false),
  );
});

describe("currencyCode", () => {
  it.each(["GBP", "USD", "EUR", "JPY", "XCG"])("accepts %s", (c) =>
    expect(currencyCode.safeParse(c).success).toBe(true),
  );
  it.each(["gbp", "XYZ", "XXX", "GBPX", ""])("refuses %j", (c) =>
    expect(currencyCode.safeParse(c).success).toBe(false),
  );
});

describe("shiftDuration", () => {
  it("wraps across midnight", () => {
    expect(shiftDuration(1320, 120)).toBe(240);
    expect(shiftDuration(60, 120)).toBe(60);
  });
});

describe("odometerImportRowSchema", () => {
  it("accepts an open reading and refuses an end below the start", () => {
    expect(
      odometerImportRowSchema.safeParse({ date: "2026-01-01", startReading: 5 })
        .success,
    ).toBe(true);
    expect(
      odometerImportRowSchema.safeParse({
        date: "2026-01-01",
        startReading: 5,
        endReading: 4,
      }).success,
    ).toBe(false);
  });
});
