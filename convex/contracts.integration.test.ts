// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// R1-09 / R3-11: every Convex write path enforces the shared contracts:
// integer non-negative minor units, real calendar ISO dates and ISO 4217
// currency codes. Negative expense and recurring amounts are rejected.
import { beforeEach, describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import { expectCode, expectInvalidArgs, setup, stubAuth } from "./test.helpers";

beforeEach(stubAuth);

const U = "user_1";

describe("money and date contracts on every write path", () => {
  const badAmounts = [12.345, -500, Number.NaN];
  const badDates = ["2026-02-31", "2026-13-01", "2026-01-01x", "10/01/2026"];

  it.each(badAmounts)("expenses.add rejects amountMinor %s", async (amt) => {
    const { as } = setup();
    await expectInvalidArgs(
      as(U).mutation(api.expenses.add, {
        expenseType: "parking",
        amountMinor: amt,
        date: "2026-01-01",
      }),
    );
  });

  it.each(badDates)("expenses.add rejects date %s", async (date) => {
    const { as } = setup();
    await expectInvalidArgs(
      as(U).mutation(api.expenses.add, {
        expenseType: "parking",
        amountMinor: 100,
        date,
      }),
    );
  });

  it("expenses.add rejects a fractional unit rate", async () => {
    const { as } = setup();
    await expectInvalidArgs(
      as(U).mutation(api.expenses.add, {
        expenseType: "fuel_charging",
        amountMinor: 100,
        date: "2026-01-01",
        unitRateMinor: 7.5,
        unitRateUnit: "kwh",
      }),
    );
  });

  it("expenses.update rejects a negative amount", async () => {
    const { as } = setup();
    const id = await as(U).mutation(api.expenses.add, {
      expenseType: "parking",
      amountMinor: 100,
      date: "2026-01-01",
    });
    await expectInvalidArgs(
      as(U).mutation(api.expenses.update, {
        id,
        expenseType: "parking",
        amountMinor: -2000,
        date: "2026-01-01",
      }),
    );
  });

  it.each(badAmounts)("recurring.add rejects amountMinor %s", async (amt) => {
    const { as } = setup();
    await expectInvalidArgs(
      as(U).mutation(api.recurring.add, {
        expenseType: "phone",
        amountMinor: amt,
        cadence: "monthly",
        nextDueDate: "2099-01-01",
      }),
    );
  });

  it.each(badAmounts)(
    "recurringIncome.add rejects amountMinor %s",
    async (amt) => {
      const { as } = setup();
      await expectInvalidArgs(
        as(U).mutation(api.recurringIncome.add, {
          platform: "Retainer",
          amountMinor: amt,
          cadence: "monthly",
          nextDueDate: "2099-01-01",
        }),
      );
    },
  );

  it("recurringIncome.add rejects a blank platform", async () => {
    const { as } = setup();
    await expectInvalidArgs(
      as(U).mutation(api.recurringIncome.add, {
        platform: "   ",
        amountMinor: 100,
        cadence: "monthly",
        nextDueDate: "2099-01-01",
      }),
    );
  });

  it("goals.add rejects fractional targets and impossible dates", async () => {
    const { as } = setup();
    await expectInvalidArgs(
      as(U).mutation(api.goals.add, {
        type: "income",
        period: "weekly",
        targetMinor: 10.5,
        startDate: "2026-01-01",
      }),
    );
    await expectInvalidArgs(
      as(U).mutation(api.goals.add, {
        type: "income",
        period: "custom",
        targetMinor: 1000,
        startDate: "2026-01-01",
        endDate: "2026-02-30",
      }),
    );
  });

  it("budgets.add rejects negative limits", async () => {
    const { as } = setup();
    await expectInvalidArgs(
      as(U).mutation(api.budgets.add, { period: "monthly", limitMinor: -1 }),
    );
  });

  it("chargingVendors.add/update reject fractional rates", async () => {
    const { as } = setup();
    await expectInvalidArgs(
      as(U).mutation(api.chargingVendors.add, {
        label: "Home",
        unitRateMinor: 0.5,
        unitRateUnit: "kwh",
      }),
    );
    const id = await as(U).mutation(api.chargingVendors.add, {
      label: "Home",
      unitRateMinor: 25,
      unitRateUnit: "kwh",
    });
    await expectInvalidArgs(
      as(U).mutation(api.chargingVendors.update, {
        id,
        label: "Home",
        unitRateMinor: -25,
        unitRateUnit: "kwh",
      }),
    );
  });

  it.each(["gbp", "XYZ", "POUNDS", ""])(
    "profiles.updateSettings rejects currency %j",
    async (currency) => {
      const { as } = setup();
      await as(U).mutation(api.profiles.ensure, {});
      await expectInvalidArgs(
        as(U).mutation(api.profiles.updateSettings, { currency }),
      );
    },
  );

  it("profiles.updateSettings accepts a real ISO 4217 code", async () => {
    const { as } = setup();
    await as(U).mutation(api.profiles.ensure, {});
    await as(U).mutation(api.profiles.updateSettings, { currency: "JPY" });
    const p = await as(U).query(api.profiles.getMine, {});
    expect(p?.currency).toBe("JPY");
  });

  it("income.add rejects an impossible calendar date", async () => {
    const { as } = setup();
    await expectInvalidArgs(
      as(U).mutation(api.income.add, {
        platform: "Uber",
        amountMinor: 100,
        date: "2026-02-31",
      }),
    );
  });

  it("shifts.add rejects an impossible calendar date", async () => {
    const { as } = setup();
    await expectInvalidArgs(
      as(U).mutation(api.shifts.add, {
        date: "2026-04-31",
        startMinutes: 60,
        endMinutes: 120,
      }),
    );
  });

  it("odometers add/start/update/end refuse bad dates and readings", async () => {
    const { as } = setup();
    const c = as(U);
    await expectInvalidArgs(
      c.mutation(api.odometers.add, {
        date: "2026-02-30",
        startReading: 1,
        endReading: 2,
      }),
    );
    await expectInvalidArgs(
      c.mutation(api.odometers.add, {
        date: "2026-01-01",
        startReading: Number.NaN,
        endReading: 2,
      }),
    );
    await expectInvalidArgs(
      c.mutation(api.odometers.start, { date: "2026-13-01", startReading: 1 }),
    );
    await expectInvalidArgs(
      c.mutation(api.odometers.start, { date: "2026-01-01", startReading: -1 }),
    );
    const id = await c.mutation(api.odometers.add, {
      date: "2026-01-01",
      startReading: 1,
      endReading: 2,
    });
    await expectInvalidArgs(
      c.mutation(api.odometers.update, {
        id,
        date: "1969-01-01",
        startReading: 1,
        endReading: 2,
      }),
    );
    const open = await c.mutation(api.odometers.start, {
      date: "2026-01-02",
      startReading: 5,
    });
    await expectInvalidArgs(
      c.mutation(api.odometers.end, {
        id: open,
        endReading: Number.POSITIVE_INFINITY,
      }),
    );
  });

  it.each(["", "   ", "x".repeat(81)])(
    "vehicles.add/update refuse label %j",
    async (label) => {
      const { as } = setup();
      await expectInvalidArgs(
        as(U).mutation(api.vehicles.add, {
          label,
          vehicleType: "EV",
          isDefault: false,
        }),
      );
      const id = await as(U).mutation(api.vehicles.add, {
        label: "Car",
        vehicleType: "EV",
        isDefault: false,
      });
      await expectInvalidArgs(
        as(U).mutation(api.vehicles.update, {
          id,
          label,
          vehicleType: "EV",
          isDefault: false,
        }),
      );
    },
  );

  it("a stored negative expense explains how to save it", async () => {
    const { t, as } = setup();
    const id = await t.run((ctx) =>
      ctx.db.insert("expenses", {
        userId: U,
        expenseType: "parking",
        amountMinor: -2000,
        date: "2026-01-01",
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    const edit = (amountMinor: number) =>
      as(U).mutation(api.expenses.update, {
        id,
        expenseType: "parking",
        amountMinor,
        date: "2026-01-02",
      });
    const err = await edit(-2000).catch((e) => e);
    expect(err.data).toEqual({
      code: "INVALID_INPUT",
      message: "Amounts can't be negative: change the amount to save.",
    });
    await edit(2000);
    expect((await t.run((ctx) => ctx.db.get(id)))?.amountMinor).toBe(2000);
  });

  it("an unchanged fractional rate snapshot doesn't block an edit", async () => {
    const { t, as } = setup();
    const id = await t.run((ctx) =>
      ctx.db.insert("expenses", {
        userId: U,
        expenseType: "fuel_charging",
        amountMinor: 900,
        date: "2026-01-01",
        unitRateMinor: 7.5,
        unitRateUnit: "kwh",
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    const edit = (unitRateMinor: number) =>
      as(U).mutation(api.expenses.update, {
        id,
        expenseType: "fuel_charging",
        amountMinor: 1000,
        date: "2026-01-01",
        unitRateMinor,
        unitRateUnit: "kwh",
      });
    await edit(7.5);
    expect((await t.run((ctx) => ctx.db.get(id)))?.amountMinor).toBe(1000);
    await expectCode(edit(8.5), "INVALID_INPUT");
    await edit(8);
    expect((await t.run((ctx) => ctx.db.get(id)))?.unitRateMinor).toBe(8);
  });

  it("a Zod failure reaches the client as a readable INVALID_INPUT message", async () => {
    const { as } = setup();
    const c = as(U);
    expect(
      await expectInvalidArgs(
        c.mutation(api.vehicles.add, {
          label: "  ",
          vehicleType: "EV",
          isDefault: false,
        }),
      ),
    ).toBe("Label: Enter a label.");
    expect(
      await expectInvalidArgs(
        c.mutation(api.odometers.add, {
          date: "1969-12-31",
          startReading: 1,
          endReading: 2,
        }),
      ),
    ).toBe(
      "Date: Expected a real calendar date (YYYY-MM-DD) between 1970 and 2100.",
    );
    expect(
      await expectInvalidArgs(
        c.mutation(api.expenses.add, {
          expenseType: "parking",
          amountMinor: 12.5,
          date: "2026-01-01",
        }),
      ),
    ).toBe("Amount: Amounts are whole minor units (pence/cents).");
  });

  it("a stored over-long vehicle label doesn't block Make default", async () => {
    const { t, as } = setup();
    const long = "x".repeat(120);
    const id = await t.run((ctx) =>
      ctx.db.insert("vehicles", {
        userId: U,
        label: long,
        vehicleType: "EV",
        isDefault: false,
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    await as(U).mutation(api.vehicles.update, {
      id,
      label: long,
      vehicleType: "EV",
      isDefault: true,
    });
    expect((await t.run((ctx) => ctx.db.get(id)))?.isDefault).toBe(true);
    // A changed label must meet the contract.
    expect(
      await expectInvalidArgs(
        as(U).mutation(api.vehicles.update, {
          id,
          label: "y".repeat(81),
          vehicleType: "EV",
          isDefault: true,
        }),
      ),
    ).toMatch(/^Label: /);
  });

  it("valid writes still succeed", async () => {
    const { t, as } = setup();
    const c = as(U);
    await c.mutation(api.expenses.add, {
      expenseType: "fuel_charging",
      amountMinor: 0,
      date: "2024-02-29",
      unitRateMinor: 25,
      unitRateUnit: "kwh",
    });
    await c.mutation(api.goals.add, {
      type: "savings",
      period: "custom",
      targetMinor: 100000,
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });
    await c.mutation(api.budgets.add, {
      period: "weekly",
      limitMinor: 5000,
      expenseType: "parking",
    });
    const rows = await t.run(async (ctx) => ({
      e: await ctx.db.query("expenses").collect(),
      g: await ctx.db.query("goals").collect(),
      b: await ctx.db.query("budgets").collect(),
    }));
    expect([rows.e.length, rows.g.length, rows.b.length]).toEqual([1, 1, 1]);
  });
});
