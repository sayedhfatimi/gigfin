import { describe, expect, it } from "vitest";
import {
  parseNonNegativeAmount,
  parseUnitRate,
  resolveExpenseVendor,
} from "./expense-input";

describe("parseNonNegativeAmount (R3-11)", () => {
  it("returns minor units for an amount", () => {
    expect(parseNonNegativeAmount("20")).toEqual({ ok: true, minor: 2000 });
    expect(parseNonNegativeAmount("0")).toEqual({ ok: true, minor: 0 });
  });

  it("rejects a negative amount with a message", () => {
    const res = parseNonNegativeAmount("-20");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toMatch(/negative/i);
  });

  it("asks for an amount when there isn't one", () => {
    expect(parseNonNegativeAmount("")).toEqual({
      ok: false,
      message: "Enter an amount.",
    });
    expect(parseNonNegativeAmount("abc").ok).toBe(false);
  });
});

const home = {
  _id: "v_home",
  unitRateMinor: 8,
  unitRateUnit: "kwh" as const,
};
const ionity = {
  _id: "v_ionity",
  unitRateMinor: 69,
  unitRateUnit: "kwh" as const,
};
const vendors = [home, ionity];
const tagged = {
  vendorId: "v_home",
  unitRateMinor: 7,
  unitRateUnit: "kwh" as const,
};
const cleared = {
  vendorId: undefined,
  unitRateMinor: undefined,
  unitRateUnit: undefined,
};

describe("resolveExpenseVendor (R3-10)", () => {
  it("an explicit 'No vendor' clears the vendor and unit rate", () => {
    expect(
      resolveExpenseVendor({
        isFuel: true,
        choice: "none",
        vendors,
        initial: tagged,
      }),
    ).toEqual(cleared);
  });

  it("moving away from fuel/charging clears the vendor and unit rate", () => {
    expect(
      resolveExpenseVendor({
        isFuel: false,
        choice: "v_home",
        vendors,
        initial: tagged,
      }),
    ).toEqual(cleared);
  });

  it("choosing a vendor snapshots its current rate", () => {
    expect(
      resolveExpenseVendor({
        isFuel: true,
        choice: "v_ionity",
        vendors,
        initial: tagged,
      }),
    ).toEqual({ vendorId: "v_ionity", unitRateMinor: 69, unitRateUnit: "kwh" });
    expect(
      resolveExpenseVendor({ isFuel: true, choice: "v_home", vendors }),
    ).toEqual({ vendorId: "v_home", unitRateMinor: 8, unitRateUnit: "kwh" });
  });

  it("keeping the same vendor keeps the rate snapshotted when it was logged", () => {
    expect(
      resolveExpenseVendor({
        isFuel: true,
        choice: "v_home",
        vendors,
        initial: tagged,
      }),
    ).toEqual(tagged);
  });

  it("keeps a vendor that is merely not loaded yet", () => {
    expect(
      resolveExpenseVendor({
        isFuel: true,
        choice: "v_home",
        vendors: undefined,
        initial: tagged,
      }),
    ).toEqual(tagged);
  });

  it("keeps a vendor that has since been deleted", () => {
    expect(
      resolveExpenseVendor({
        isFuel: true,
        choice: "v_home",
        vendors: [ionity],
        initial: tagged,
      }),
    ).toEqual(tagged);
  });
});

describe("parseUnitRate (R4-12)", () => {
  it("accepts a positive rate", () => {
    expect(parseUnitRate("0.25")).toEqual({ ok: true, minor: 25 });
  });

  it("rejects zero, negative and sub-minor-unit rates", () => {
    for (const bad of ["0", "-0.25", "0.004"]) {
      const res = parseUnitRate(bad);
      expect(res.ok, bad).toBe(false);
      if (!res.ok) expect(res.message).toMatch(/above zero/);
    }
    expect(parseUnitRate("").ok).toBe(false);
  });
});

describe("parseNonNegativeAmount limits", () => {
  it("refuses amounts beyond safe integer minor units", () => {
    const res = parseNonNegativeAmount("99999999999999999999");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toMatch(/too large/);
  });
});
