// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// CSV imports (R1-06, R1-09, R4-05): rows are checked against the shared
// contracts; invalid rows are skipped and counted; overnight shifts wrap
// midnight; at most one open shift and one open odometer reading.
import { beforeEach, describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import { setup, stubAuth } from "./test.helpers";

beforeEach(stubAuth);

const A = "user_a";

describe("importShifts", () => {
  it("wraps an overnight shift past midnight like shifts.add", async () => {
    const { t, as } = setup();
    const res = await as(A).mutation(api.data.importShifts, {
      rows: [{ date: "2026-01-10", startMinutes: 1320, endMinutes: 120 }],
    });
    expect(res).toEqual({ inserted: 1, skipped: 0 });
    const [row] = await t.run((ctx) => ctx.db.query("shifts").collect());
    expect(row.durationMin).toBe(240);
  });

  it("skips and counts rows with out-of-range minutes or bad dates", async () => {
    const { t, as } = setup();
    const res = await as(A).mutation(api.data.importShifts, {
      rows: [
        { date: "2026-01-10", startMinutes: 60, endMinutes: 120 },
        { date: "2026-01-10", startMinutes: 1500, endMinutes: 120 },
        { date: "2026-01-10", startMinutes: -5, endMinutes: 120 },
        { date: "2026-01-10", startMinutes: 60, endMinutes: 12.5 },
        { date: "2026-02-30", startMinutes: 60, endMinutes: 120 },
      ],
    });
    expect(res).toEqual({ inserted: 1, skipped: 4 });
    const rows = await t.run((ctx) => ctx.db.query("shifts").collect());
    expect(rows).toHaveLength(1);
  });

  it("imports at most one open shift", async () => {
    const { t, as } = setup();
    const res = await as(A).mutation(api.data.importShifts, {
      rows: [
        { date: "2026-01-10", startMinutes: 60 },
        { date: "2026-01-11", startMinutes: 60 },
        { date: "2026-01-12", startMinutes: 60, endMinutes: 90 },
      ],
    });
    expect(res).toEqual({ inserted: 2, skipped: 1 });
    const open = await t.run(async (ctx) =>
      (await ctx.db.query("shifts").collect()).filter(
        (s) => s.endMinutes === undefined,
      ),
    );
    expect(open).toHaveLength(1);
  });

  it("imports no open shift when one is already running", async () => {
    const { as } = setup();
    await as(A).mutation(api.shifts.start, {
      date: "2026-01-10",
      startMinutes: 60,
    });
    const res = await as(A).mutation(api.data.importShifts, {
      rows: [{ date: "2026-01-11", startMinutes: 60 }],
    });
    expect(res).toEqual({ inserted: 0, skipped: 1 });
  });
});

describe("importOdometers", () => {
  it("imports at most one open reading and skips bad rows", async () => {
    const { t, as } = setup();
    const res = await as(A).mutation(api.data.importOdometers, {
      rows: [
        { date: "2026-01-10", startReading: 100 },
        { date: "2026-01-11", startReading: 200 },
        { date: "2026-01-12", startReading: 300, endReading: 250 },
        { date: "2026-13-01", startReading: 1, endReading: 2 },
        { date: "2026-01-13", startReading: -1, endReading: 2 },
        { date: "2026-01-14", startReading: 10, endReading: 20 },
      ],
    });
    expect(res).toEqual({ inserted: 2, skipped: 4 });
    const rows = await t.run((ctx) => ctx.db.query("odometers").collect());
    expect(rows.filter((r) => r.endReading === undefined)).toHaveLength(1);
  });
});

describe("importIncome", () => {
  it("applies the income contract and skips invalid rows", async () => {
    const { t, as } = setup();
    const res = await as(A).mutation(api.data.importIncome, {
      rows: [
        { date: "2026-01-10", platform: " Uber ", amountMinor: 1200 },
        { date: "10/01/2026", platform: "Uber", amountMinor: 1 },
        { date: "2026-13-45", platform: "Uber", amountMinor: 1 },
        { date: "2026-01-10", platform: "Uber", amountMinor: -500 },
        { date: "2026-01-10", platform: "Uber", amountMinor: 12.5 },
        { date: "2026-01-10", platform: "x".repeat(81), amountMinor: 1 },
        { date: "2026-01-10", platform: "  ", amountMinor: 1 },
      ],
    });
    expect(res).toEqual({ inserted: 1, skipped: 6 });
    const [row] = await t.run((ctx) => ctx.db.query("income").collect());
    expect(row.platform).toBe("Uber");
  });
});

describe("importExpenses", () => {
  it("skips negative, fractional and badly dated rows", async () => {
    const { t, as } = setup();
    const res = await as(A).mutation(api.data.importExpenses, {
      rows: [
        { date: "2026-01-10", expenseType: "parking", amountMinor: 500 },
        { date: "2026-01-10", expenseType: "parking", amountMinor: -500 },
        { date: "2026-01-10", expenseType: "parking", amountMinor: 0.5 },
        { date: "2026-04-31", expenseType: "parking", amountMinor: 5 },
      ],
    });
    expect(res).toEqual({ inserted: 1, skipped: 3 });
    expect(
      await t.run(
        async (ctx) => (await ctx.db.query("expenses").collect()).length,
      ),
    ).toBe(1);
  });
});
