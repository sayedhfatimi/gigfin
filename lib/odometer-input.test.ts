import { describe, expect, it } from "vitest";
import {
  checkTrip,
  LARGE_TRIP_DISTANCE,
  parseOdometerReading,
} from "./odometer-input";

describe("parseOdometerReading", () => {
  it("reads plain readings, with or without a decimal", () => {
    expect(parseOdometerReading("45231")).toBe(45231);
    expect(parseOdometerReading(" 45231.5 ")).toBe(45231.5);
    expect(parseOdometerReading("0")).toBe(0);
  });

  it("strips grouping separators instead of stopping at them (R3-02)", () => {
    // Number.parseFloat("45,231") is 45: the bug this guards.
    expect(Number.parseFloat("45,231")).toBe(45);
    expect(parseOdometerReading("45,231")).toBe(45231);
    expect(parseOdometerReading("1,045,231.4")).toBe(1045231.4);
    expect(parseOdometerReading("45 231")).toBe(45231);
    expect(parseOdometerReading("45\u00a0231")).toBe(45231);
    expect(parseOdometerReading("45\u202f231")).toBe(45231);
    expect(parseOdometerReading("45'231")).toBe(45231);
  });

  it("treats a lone comma with one or two digits as the decimal point", () => {
    expect(parseOdometerReading("45231,5")).toBe(45231.5);
    expect(parseOdometerReading("45231,25")).toBe(45231.25);
    expect(parseOdometerReading("45,23")).toBe(45.23);
  });

  it("rejects anything left over instead of truncating it", () => {
    for (const bad of [
      "",
      "  ",
      "abc",
      "45abc",
      "4,5231",
      "45,2314",
      "1.234,5",
      "45.231.1",
      "-5",
      "12 km",
      "1e5",
      ",5",
      "5.",
    ]) {
      expect(parseOdometerReading(bad), bad).toBeNull();
    }
  });
});

describe("checkTrip", () => {
  it("accepts an ordinary trip", () => {
    expect(checkTrip(45231, 45290)).toEqual({ ok: true, large: false });
  });

  it("rejects an end below the start before it reaches the server", () => {
    const res = checkTrip(45290, 45231);
    expect(res.ok).toBe(false);
  });

  it("flags very large trips for confirmation", () => {
    expect(checkTrip(45, 45290)).toEqual({ ok: true, large: true });
    expect(checkTrip(0, LARGE_TRIP_DISTANCE)).toEqual({
      ok: true,
      large: false,
    });
    expect(checkTrip(0, LARGE_TRIP_DISTANCE + 1)).toEqual({
      ok: true,
      large: true,
    });
  });
});
