// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// Recurring schedules end to end: R1-03 (validated dates, per-template fan-out
// so one bad row can't fail the cron), R1-04 (anchor day), R1-10 (full
// catch-up in batches), R1-11 (client "today"), R3-06 (resume skips ahead),
// R3-12 (a template due today materialises at once).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { expectCode, expectInvalidArgs, setup, stubAuth } from "./test.helpers";

const A = "user_a";
const B = "user_b";

beforeEach(() => {
  stubAuth();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

type T = ReturnType<typeof setup>["t"];

const expenseDates = (t: T, userId: string) =>
  t.run(async (ctx) =>
    (
      await ctx.db
        .query("expenses")
        .withIndex("by_user_date", (q) => q.eq("userId", userId))
        .collect()
    )
      .map((e) => e.date)
      .sort(),
  );

const incomeDates = (t: T, userId: string) =>
  t.run(async (ctx) =>
    (
      await ctx.db
        .query("income")
        .withIndex("by_user_date", (q) => q.eq("userId", userId))
        .collect()
    )
      .map((e) => e.date)
      .sort(),
  );

const drain = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

describe("R1-03: validated due dates and a fanned-out cron", () => {
  it("recurring.add refuses a malformed nextDueDate", async () => {
    const { as } = setup();
    for (const nextDueDate of ["2026-01-01x", "2026-02-30", ""]) {
      await expectInvalidArgs(
        as(A).mutation(api.recurring.add, {
          expenseType: "phone",
          amountMinor: 100,
          cadence: "weekly",
          nextDueDate,
        }),
      );
      await expectInvalidArgs(
        as(A).mutation(api.recurringIncome.add, {
          platform: "Retainer",
          amountMinor: 100,
          cadence: "weekly",
          nextDueDate,
        }),
      );
    }
  });

  it("add refuses a first due date more than 366 days ago", async () => {
    const { t, as } = setup();
    // Today is 2026-12-24; 2025-12-23 is 366 days before it.
    await expectCode(
      as(A).mutation(api.recurring.add, {
        expenseType: "phone",
        amountMinor: 100,
        cadence: "weekly",
        nextDueDate: "2025-12-22",
      }),
      "INVALID_INPUT",
    );
    await expectCode(
      as(A).mutation(api.recurringIncome.add, {
        platform: "Retainer",
        amountMinor: 100,
        cadence: "weekly",
        nextDueDate: "2020-01-01",
      }),
      "INVALID_INPUT",
    );
    await as(A).mutation(api.recurring.add, {
      expenseType: "phone",
      amountMinor: 100,
      cadence: "monthly",
      nextDueDate: "2025-12-23",
    });
    await drain(t);
    expect(await expenseDates(t, A)).toHaveLength(13);
  });

  it("one corrupt template doesn't stop the cron for other users", async () => {
    const { t } = setup();
    await t.run(async (ctx) => {
      const base = {
        expenseType: "phone" as const,
        amountMinor: 100,
        cadence: "weekly" as const,
        active: true,
        createdAt: 0,
        updatedAt: 0,
      };
      // A pre-validation row with a corrupt date (what R1-03 found).
      await ctx.db.insert("recurringExpenses", {
        ...base,
        userId: B,
        nextDueDate: "2026-01-01x",
      });
      await ctx.db.insert("recurringExpenses", {
        ...base,
        userId: A,
        nextDueDate: "2026-12-17",
      });
      await ctx.db.insert("recurringIncome", {
        userId: B,
        platform: "Bad",
        amountMinor: 1,
        cadence: "weekly",
        active: true,
        createdAt: 0,
        updatedAt: 0,
        nextDueDate: "2026-01-01x",
      });
      await ctx.db.insert("recurringIncome", {
        userId: A,
        platform: "Retainer",
        amountMinor: 1,
        cadence: "weekly",
        active: true,
        createdAt: 0,
        updatedAt: 0,
        nextDueDate: "2026-12-17",
      });
    });
    await t.mutation(internal.recurring.materializeDue, {});
    await t.mutation(internal.recurringIncome.materializeDue, {});
    await drain(t);
    expect(await expenseDates(t, A)).toEqual(["2026-12-17", "2026-12-24"]);
    expect(await incomeDates(t, A)).toEqual(["2026-12-17", "2026-12-24"]);
    expect(await expenseDates(t, B)).toEqual([]);
  });

  it("the cron pages through many due templates", async () => {
    const { t } = setup();
    await t.run(async (ctx) => {
      for (let i = 0; i < 250; i++) {
        await ctx.db.insert("recurringExpenses", {
          userId: `user_${i}`,
          expenseType: "phone",
          amountMinor: 100,
          cadence: "monthly",
          nextDueDate: "2026-12-24",
          active: true,
          createdAt: 0,
          updatedAt: 0,
        });
      }
    });
    await t.mutation(internal.recurring.materializeDue, {});
    await drain(t);
    const n = await t.run(
      async (ctx) => (await ctx.db.query("expenses").collect()).length,
    );
    expect(n).toBe(250);
  });
});

describe("R1-10: full catch-up, in batches", () => {
  it("a long-dormant weekly template catches up fully via the cron", async () => {
    const { t } = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("recurringExpenses", {
        userId: A,
        expenseType: "phone",
        amountMinor: 100,
        cadence: "weekly",
        nextDueDate: "2020-01-02", // a Thursday
        active: true,
        createdAt: 0,
        updatedAt: 0,
      });
    });
    await t.mutation(internal.recurring.materializeDue, {});
    await drain(t);
    const dates = await expenseDates(t, A);
    // Every Thursday from 2020-01-02 to 2026-12-24 inclusive.
    expect(dates[0]).toBe("2020-01-02");
    expect(dates.at(-1)).toBe("2026-12-24");
    expect(dates).toHaveLength(365);
    expect(new Set(dates).size).toBe(365);
    const tpl = await t.run((ctx) => ctx.db.query("recurringExpenses").first());
    expect(tpl?.nextDueDate).toBe("2026-12-31");
  });

  it("materializeMine catches up fully too (first batch inline)", async () => {
    const { t, as } = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("recurringIncome", {
        userId: A,
        platform: "Retainer",
        amountMinor: 100,
        cadence: "weekly",
        nextDueDate: "2020-01-02",
        active: true,
        createdAt: 0,
        updatedAt: 0,
      });
    });
    await as(A).mutation(api.recurringIncome.materializeMine, {});
    expect(await incomeDates(t, A)).toHaveLength(60);
    await drain(t);
    expect(await incomeDates(t, A)).toHaveLength(365);
  });
});

describe("R1-04: month-end schedules keep their anchor day", () => {
  it("a 31st monthly schedule runs on the last day of each month", async () => {
    const { t, as } = setup();
    vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
    await as(A).mutation(api.recurring.add, {
      expenseType: "insurance",
      amountMinor: 100,
      cadence: "monthly",
      nextDueDate: "2026-01-31",
    });
    vi.setSystemTime(new Date("2026-05-31T12:00:00Z"));
    await t.mutation(internal.recurring.materializeDue, {});
    await drain(t);
    expect(await expenseDates(t, A)).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
    ]);
  });

  it("a row stored before anchors existed still materialises", async () => {
    const { t, as } = setup();
    vi.setSystemTime(new Date("2026-04-30T12:00:00Z"));
    await t.run(async (ctx) => {
      await ctx.db.insert("recurringIncome", {
        userId: A,
        platform: "Retainer",
        amountMinor: 100,
        cadence: "monthly",
        nextDueDate: "2026-02-28",
        active: true,
        createdAt: 0,
        updatedAt: 0,
      });
    });
    await as(A).mutation(api.recurringIncome.materializeMine, {});
    // No anchor: it is taken from the current due date (the 28th here).
    expect(await incomeDates(t, A)).toEqual([
      "2026-02-28",
      "2026-03-28",
      "2026-04-28",
    ]);
  });
});

describe("R1-04: templates stored before anchors get one", () => {
  it("is anchored from its nextDueDate when first materialised", async () => {
    const { t, as } = setup();
    vi.setSystemTime(new Date("2026-05-31T12:00:00Z"));
    const id = await t.run((ctx) =>
      ctx.db.insert("recurringExpenses", {
        userId: A,
        expenseType: "insurance",
        amountMinor: 100,
        cadence: "monthly",
        nextDueDate: "2026-01-31",
        active: true,
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    await as(A).mutation(api.recurring.materializeMine, {});
    await drain(t);
    expect(await expenseDates(t, A)).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
    ]);
    expect((await t.run((ctx) => ctx.db.get(id)))?.anchorDay).toBe(31);
  });

  it("is anchored when paused or resumed", async () => {
    const { t, as } = setup();
    const id = await t.run((ctx) =>
      ctx.db.insert("recurringIncome", {
        userId: A,
        platform: "Retainer",
        amountMinor: 100,
        cadence: "monthly",
        nextDueDate: "2027-01-30",
        active: true,
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    await as(A).mutation(api.recurringIncome.setActive, { id, active: false });
    expect((await t.run((ctx) => ctx.db.get(id)))?.anchorDay).toBe(30);
  });
});

describe("R3-12: a template due today or earlier materialises at once", () => {
  it("recurring.add with today's date creates today's expense", async () => {
    const { t, as } = setup();
    await as(A).mutation(api.recurring.add, {
      expenseType: "phone",
      amountMinor: 100,
      cadence: "monthly",
      nextDueDate: "2026-12-24",
    });
    expect(await expenseDates(t, A)).toEqual(["2026-12-24"]);
    const [tpl] = await as(A).query(api.recurring.list, {});
    expect(tpl.nextDueDate).toBe("2027-01-24");
  });

  it("recurringIncome.add with a past date catches up at once", async () => {
    const { t, as } = setup();
    await as(A).mutation(api.recurringIncome.add, {
      platform: "Retainer",
      amountMinor: 100,
      cadence: "weekly",
      nextDueDate: "2026-12-10",
    });
    expect(await incomeDates(t, A)).toEqual([
      "2026-12-10",
      "2026-12-17",
      "2026-12-24",
    ]);
  });

  it("a future date materialises nothing yet", async () => {
    const { t, as } = setup();
    await as(A).mutation(api.recurring.add, {
      expenseType: "phone",
      amountMinor: 100,
      cadence: "monthly",
      nextDueDate: "2026-12-25",
    });
    expect(await expenseDates(t, A)).toEqual([]);
  });
});

describe("R3-06: resuming a paused template skips the paused periods", () => {
  it("advances nextDueDate to the first due date on or after today", async () => {
    const { t, as } = setup();
    vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
    const id = await as(A).mutation(api.recurring.add, {
      expenseType: "phone",
      amountMinor: 100,
      cadence: "weekly",
      nextDueDate: "2026-06-08", // a Monday
    });
    await as(A).mutation(api.recurring.setActive, { id, active: false });
    vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
    await as(A).mutation(api.recurring.setActive, { id, active: true });
    await as(A).mutation(api.recurring.materializeMine, {});
    await drain(t);
    expect(await expenseDates(t, A)).toEqual([]);
    const [tpl] = await as(A).query(api.recurring.list, {});
    expect(tpl.nextDueDate).toBe("2026-12-28");
  });

  it("a resumed income template due today materialises today only", async () => {
    const { t, as } = setup();
    vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
    const id = await as(A).mutation(api.recurringIncome.add, {
      platform: "Retainer",
      amountMinor: 100,
      cadence: "weekly",
      nextDueDate: "2026-06-04", // a Thursday
    });
    await as(A).mutation(api.recurringIncome.setActive, { id, active: false });
    vi.setSystemTime(new Date("2026-12-24T12:00:00Z")); // a Thursday
    await as(A).mutation(api.recurringIncome.setActive, { id, active: true });
    expect(await incomeDates(t, A)).toEqual(["2026-12-24"]);
    const [tpl] = await as(A).query(api.recurringIncome.list, {});
    expect(tpl.nextDueDate).toBe("2026-12-31");
  });

  it("pausing, or re-sending active=true, leaves the schedule alone", async () => {
    const { as } = setup();
    const id = await as(A).mutation(api.recurring.add, {
      expenseType: "phone",
      amountMinor: 100,
      cadence: "monthly",
      nextDueDate: "2027-03-01",
    });
    await as(A).mutation(api.recurring.setActive, { id, active: true });
    await as(A).mutation(api.recurring.setActive, { id, active: false });
    const [tpl] = await as(A).query(api.recurring.list, {});
    expect(tpl.nextDueDate).toBe("2027-03-01");
  });
});

describe("R1-11: materializeMine takes the client's local today", () => {
  it("uses the client date instead of the UTC date", async () => {
    const { t, as } = setup();
    // 02:00 UTC on Jan 1 is still Dec 31 evening in the US.
    vi.setSystemTime(new Date("2027-01-01T02:00:00Z"));
    await t.run(async (ctx) => {
      await ctx.db.insert("recurringExpenses", {
        userId: A,
        expenseType: "phone",
        amountMinor: 100,
        cadence: "monthly",
        nextDueDate: "2027-01-01",
        active: true,
        createdAt: 0,
        updatedAt: 0,
      });
    });
    await as(A).mutation(api.recurring.materializeMine, {
      today: "2026-12-31",
    });
    expect(await expenseDates(t, A)).toEqual([]);
    await as(A).mutation(api.recurring.materializeMine, {});
    expect(await expenseDates(t, A)).toEqual(["2027-01-01"]);
  });

  it("refuses a client date more than a day from the server's", async () => {
    const { as } = setup();
    await expectCode(
      as(A).mutation(api.recurring.materializeMine, { today: "2026-12-22" }),
      "INVALID_INPUT",
    );
    await expectCode(
      as(A).mutation(api.recurringIncome.materializeMine, {
        today: "2026-12-26",
      }),
      "INVALID_INPUT",
    );
    await expectInvalidArgs(
      as(A).mutation(api.recurring.materializeMine, { today: "24/12/2026" }),
    );
  });
});
