import { describe, expect, it } from "vitest";
import { dashboardLayoutSchema, hasCustomLayout } from "./dashboard-layout";

describe("dashboardLayoutSchema", () => {
  it("accepts a full layout", () => {
    const out = dashboardLayoutSchema.parse({
      order: ["stats", "todaySnapshot"],
      hidden: ["fuelMpg"],
      timeframe: "monthly",
    });
    expect(out.order).toEqual(["stats", "todaySnapshot"]);
    expect(out.hidden).toEqual(["fuelMpg"]);
    expect(out.timeframe).toBe("monthly");
  });

  it("treats every field as optional (patch-merge)", () => {
    expect(dashboardLayoutSchema.parse({})).toEqual({});
    const out = dashboardLayoutSchema.parse({ timeframe: "weekly" });
    expect(out).toEqual({ timeframe: "weekly" });
  });

  it("rejects non-array order/hidden", () => {
    expect(() =>
      dashboardLayoutSchema.parse({ order: "stats", hidden: [] }),
    ).toThrow();
    expect(() =>
      dashboardLayoutSchema.parse({ order: [], hidden: 3 }),
    ).toThrow();
  });
});

describe("hasCustomLayout (R3-07)", () => {
  it("is false until a widget order has been saved", () => {
    expect(hasCustomLayout(null)).toBe(false);
    expect(hasCustomLayout({})).toBe(false);
    // A timeframe-only save inserts empty arrays (the table requires them).
    expect(hasCustomLayout({ order: [], hidden: [] })).toBe(false);
  });

  it("is true once the user has customised", () => {
    expect(hasCustomLayout({ order: ["stats"], hidden: [] })).toBe(true);
  });
});
