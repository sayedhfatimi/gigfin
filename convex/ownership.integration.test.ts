// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// R1-16: every public module refuses another user's ids (FORBIDDEN), a deleted
// id (NOT_FOUND) and a signed-out caller (UNAUTHENTICATED), through real
// `api.*` calls rather than unit-testing `requireOwner` alone.
import { beforeEach, describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { expectCode, setup, stubAuth } from "./test.helpers";

beforeEach(stubAuth);

const A = "user_a";
const B = "user_b";

// Seed one of each user-owned row for user A, straight into the db.
async function seedA(t: ReturnType<typeof setup>["t"]) {
  return t.run(async (ctx) => {
    const base = { userId: A, createdAt: 0, updatedAt: 0 };
    const vehicleId = await ctx.db.insert("vehicles", {
      ...base,
      label: "Car",
      vehicleType: "EV",
      isDefault: true,
    });
    const vendorId = await ctx.db.insert("chargingVendors", {
      ...base,
      label: "Home",
      unitRateMinor: 25,
      unitRateUnit: "kwh",
    });
    const incomeId = await ctx.db.insert("income", {
      userId: A,
      platform: "Uber",
      amountMinor: 100,
      date: "2026-01-01",
      createdAt: 0,
    });
    const expenseId = await ctx.db.insert("expenses", {
      ...base,
      expenseType: "parking",
      amountMinor: 100,
      date: "2026-01-01",
    });
    const odometerId = await ctx.db.insert("odometers", {
      ...base,
      date: "2026-01-01",
      startReading: 10,
    });
    const shiftId = await ctx.db.insert("shifts", {
      ...base,
      date: "2026-01-01",
      startMinutes: 60,
    });
    const goalId = await ctx.db.insert("goals", {
      ...base,
      type: "income",
      period: "weekly",
      targetMinor: 100,
      startDate: "2026-01-01",
    });
    const budgetId = await ctx.db.insert("budgets", {
      ...base,
      period: "monthly",
      limitMinor: 100,
    });
    const recurringId = await ctx.db.insert("recurringExpenses", {
      ...base,
      expenseType: "phone",
      amountMinor: 100,
      cadence: "monthly",
      nextDueDate: "2099-01-01",
      active: true,
    });
    const recurringIncomeId = await ctx.db.insert("recurringIncome", {
      ...base,
      platform: "Retainer",
      amountMinor: 100,
      cadence: "monthly",
      nextDueDate: "2099-01-01",
      active: true,
    });
    const storageId = await ctx.storage.store(new Blob(["receipt"]));
    const receiptId = await ctx.db.insert("receipts", {
      userId: A,
      expenseId,
      storageId,
      mime: "image/png",
      uploadedAt: 0,
    });
    return {
      vehicleId,
      vendorId,
      incomeId,
      expenseId,
      odometerId,
      shiftId,
      goalId,
      budgetId,
      recurringId,
      recurringIncomeId,
      receiptId,
    };
  });
}

type Ids = Awaited<ReturnType<typeof seedA>>;
type Caller = ReturnType<ReturnType<typeof setup>["as"]>;

// One entry per id-taking public function: how to call it with A's ids.
const cases: [string, (c: Caller, ids: Ids) => Promise<unknown>][] = [
  [
    "income.update",
    (c, i) =>
      c.mutation(api.income.update, {
        id: i.incomeId,
        platform: "Bolt",
        amountMinor: 1,
        date: "2026-01-02",
      }),
  ],
  [
    "income.remove",
    (c, i) => c.mutation(api.income.remove, { id: i.incomeId }),
  ],
  [
    "expenses.update",
    (c, i) =>
      c.mutation(api.expenses.update, {
        id: i.expenseId,
        expenseType: "parking",
        amountMinor: 1,
        date: "2026-01-02",
      }),
  ],
  [
    "expenses.remove",
    (c, i) => c.mutation(api.expenses.remove, { id: i.expenseId }),
  ],
  [
    "expenses.add with A's vehicle",
    (c, i) =>
      c.mutation(api.expenses.add, {
        expenseType: "parking",
        amountMinor: 1,
        date: "2026-01-02",
        vehicleId: i.vehicleId,
      }),
  ],
  [
    "expenses.add with A's vendor",
    (c, i) =>
      c.mutation(api.expenses.add, {
        expenseType: "fuel_charging",
        amountMinor: 1,
        date: "2026-01-02",
        vendorId: i.vendorId,
      }),
  ],
  [
    "vehicles.update",
    (c, i) =>
      c.mutation(api.vehicles.update, {
        id: i.vehicleId,
        label: "X",
        vehicleType: "EV",
        isDefault: false,
      }),
  ],
  [
    "vehicles.remove",
    (c, i) => c.mutation(api.vehicles.remove, { id: i.vehicleId }),
  ],
  [
    "chargingVendors.update",
    (c, i) =>
      c.mutation(api.chargingVendors.update, {
        id: i.vendorId,
        label: "X",
        unitRateMinor: 1,
        unitRateUnit: "kwh",
      }),
  ],
  [
    "chargingVendors.remove",
    (c, i) => c.mutation(api.chargingVendors.remove, { id: i.vendorId }),
  ],
  [
    "odometers.update",
    (c, i) =>
      c.mutation(api.odometers.update, {
        id: i.odometerId,
        date: "2026-01-02",
        startReading: 1,
        endReading: 2,
      }),
  ],
  [
    "odometers.end",
    (c, i) =>
      c.mutation(api.odometers.end, { id: i.odometerId, endReading: 20 }),
  ],
  [
    "odometers.remove",
    (c, i) => c.mutation(api.odometers.remove, { id: i.odometerId }),
  ],
  [
    "shifts.update",
    (c, i) =>
      c.mutation(api.shifts.update, {
        id: i.shiftId,
        date: "2026-01-02",
        startMinutes: 1,
        endMinutes: 2,
      }),
  ],
  [
    "shifts.end",
    (c, i) => c.mutation(api.shifts.end, { id: i.shiftId, endMinutes: 120 }),
  ],
  ["shifts.remove", (c, i) => c.mutation(api.shifts.remove, { id: i.shiftId })],
  ["goals.remove", (c, i) => c.mutation(api.goals.remove, { id: i.goalId })],
  [
    "budgets.remove",
    (c, i) => c.mutation(api.budgets.remove, { id: i.budgetId }),
  ],
  [
    "recurring.setActive",
    (c, i) =>
      c.mutation(api.recurring.setActive, { id: i.recurringId, active: false }),
  ],
  [
    "recurring.remove",
    (c, i) => c.mutation(api.recurring.remove, { id: i.recurringId }),
  ],
  [
    "recurring.add with A's vehicle",
    (c, i) =>
      c.mutation(api.recurring.add, {
        expenseType: "phone",
        amountMinor: 1,
        cadence: "monthly",
        nextDueDate: "2099-01-01",
        vehicleId: i.vehicleId,
      }),
  ],
  [
    "recurringIncome.setActive",
    (c, i) =>
      c.mutation(api.recurringIncome.setActive, {
        id: i.recurringIncomeId,
        active: false,
      }),
  ],
  [
    "recurringIncome.remove",
    (c, i) =>
      c.mutation(api.recurringIncome.remove, { id: i.recurringIncomeId }),
  ],
  [
    "receipts.getForExpense",
    (c, i) => c.query(api.receipts.getForExpense, { expenseId: i.expenseId }),
  ],
  [
    "receipts.remove",
    (c, i) => c.mutation(api.receipts.remove, { id: i.receiptId }),
  ],
];

describe("cross-user access is refused", () => {
  it.each(cases)("%s as user B is FORBIDDEN", async (_name, call) => {
    const { t, as } = setup();
    const ids = await seedA(t);
    await expectCode(call(as(B), ids), "FORBIDDEN");
  });

  it.each(cases)("%s on a deleted id is NOT_FOUND", async (_name, call) => {
    const { t, as } = setup();
    const ids = await seedA(t);
    // Delete every seeded row, then call as the original owner.
    await t.run(async (ctx) => {
      for (const id of Object.values(ids)) {
        await ctx.db.delete(id as Id<"income">);
      }
    });
    await expectCode(call(as(A), ids), "NOT_FOUND");
  });

  it.each(cases)("%s signed out is UNAUTHENTICATED", async (_name, call) => {
    const { t } = setup();
    const ids = await seedA(t);
    await expectCode(call(t as unknown as Caller, ids), "UNAUTHENTICATED");
  });

  it("user B's own A-row is untouched by B's failed calls", async () => {
    const { t, as } = setup();
    const ids = await seedA(t);
    for (const [, call] of cases) {
      await call(as(B), ids).catch(() => {});
    }
    const income = await t.run((ctx) => ctx.db.get(ids.incomeId));
    expect(income?.amountMinor).toBe(100);
    expect(await t.run((ctx) => ctx.db.get(ids.vehicleId))).not.toBeNull();
  });
});

describe("list queries only return the caller's rows", () => {
  it("B sees none of A's rows", async () => {
    const { t, as } = setup();
    await seedA(t);
    const b = as(B);
    expect(await b.query(api.income.list, {})).toEqual([]);
    expect(await b.query(api.expenses.list, {})).toEqual([]);
    expect(await b.query(api.vehicles.list, {})).toEqual([]);
    expect(await b.query(api.chargingVendors.list, {})).toEqual([]);
    expect(await b.query(api.odometers.list, {})).toEqual([]);
    expect(await b.query(api.shifts.list, {})).toEqual([]);
    expect(await b.query(api.recurring.list, {})).toEqual([]);
    expect(await b.query(api.recurringIncome.list, {})).toEqual([]);
    expect(
      await b.query(api.goals.withProgress, { today: "2026-01-01" }),
    ).toEqual([]);
    expect(
      await b.query(api.budgets.withProgress, { today: "2026-01-01" }),
    ).toEqual([]);
    expect(await b.query(api.profiles.getMine, {})).toBeNull();
    const exported = await b.query(api.data.exportAll, {});
    expect(Object.values(exported).every((rows) => rows.length === 0)).toBe(
      true,
    );
  });
});
