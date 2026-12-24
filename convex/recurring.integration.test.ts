// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Doc } from "./_generated/dataModel";
import { materializeRows } from "./recurring";
import schema from "./schema";

// convex-test needs the module map for this convex dir.
const modules = import.meta.glob("./**/*.ts");

// materializeRows schedules follow-up batches; fake timers let each test drain
// them (finishAllScheduledFunctions) instead of leaving them to run after the
// test environment is torn down.
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// Build an in-db recurringExpenses template and return its doc.
async function seedTemplate(
  // biome-ignore lint/suspicious/noExplicitAny: convex-test run ctx
  ctx: any,
  over: Partial<Doc<"recurringExpenses">> = {},
): Promise<Doc<"recurringExpenses">> {
  const id = await ctx.db.insert("recurringExpenses", {
    userId: "user_1",
    expenseType: "insurance",
    amountMinor: 5000,
    cadence: "monthly",
    nextDueDate: "2026-01-15",
    active: true,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  });
  return ctx.db.get(id);
}

describe("convex-test harness", () => {
  it("initializes and round-trips a row", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const tpl = await seedTemplate(ctx);
      expect(tpl).not.toBeNull();
    });
  });
});

describe("materializeRows", () => {
  it("inserts one expense per due period up to and including today, then advances", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const tpl = await seedTemplate(ctx, { nextDueDate: "2026-01-15" });
      await materializeRows(ctx, [tpl], "2026-04-15");
    });

    const expenses = await t.run(async (ctx) =>
      ctx.db
        .query("expenses")
        .withIndex("by_user_date", (q) => q.eq("userId", "user_1"))
        .collect(),
    );
    // Jan 15, Feb 15, Mar 15, Apr 15 — four due periods.
    expect(expenses.map((e) => e.date).sort()).toEqual([
      "2026-01-15",
      "2026-02-15",
      "2026-03-15",
      "2026-04-15",
    ]);

    const tpl = await t.run(async (ctx) =>
      ctx.db
        .query("recurringExpenses")
        .withIndex("by_user", (q) => q.eq("userId", "user_1"))
        .first(),
    );
    // Advanced past today.
    expect(tpl?.nextDueDate).toBe("2026-05-15");
  });

  it("copies template fields onto each materialized expense", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const tpl = await seedTemplate(ctx, {
        nextDueDate: "2026-04-15",
        expenseType: "phone",
        amountMinor: 1299,
        notes: "monthly plan",
      });
      await materializeRows(ctx, [tpl], "2026-04-15");
    });

    const [exp] = await t.run(async (ctx) =>
      ctx.db
        .query("expenses")
        .withIndex("by_user_date", (q) => q.eq("userId", "user_1"))
        .collect(),
    );
    expect(exp).toMatchObject({
      userId: "user_1",
      expenseType: "phone",
      amountMinor: 1299,
      date: "2026-04-15",
      notes: "monthly plan",
    });
  });

  // One pass inserts one batch of 60; the rest of the catch-up runs in
  // scheduled follow-up batches (R1-10, see recurringSchedule.integration).
  it("caps one pass at 60 insertions for a long-stale schedule", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const tpl = await seedTemplate(ctx, {
        nextDueDate: "2020-01-01",
        cadence: "weekly",
      });
      await materializeRows(ctx, [tpl], "2026-04-15");
    });

    const expenses = await t.run(async (ctx) =>
      ctx.db
        .query("expenses")
        .withIndex("by_user_date", (q) => q.eq("userId", "user_1"))
        .collect(),
    );
    expect(expenses).toHaveLength(60);

    // One batch in — next due date is still well before today, and a
    // follow-up batch is scheduled.
    const tpl = await t.run(async (ctx) =>
      ctx.db
        .query("recurringExpenses")
        .withIndex("by_user", (q) => q.eq("userId", "user_1"))
        .first(),
    );
    expect(tpl !== null && tpl.nextDueDate < "2026-04-15").toBe(true);

    // Draining the scheduled follow-up batches completes the catch-up:
    // every Wednesday from 2020-01-01 to 2026-04-15.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const all = await t.run(async (ctx) =>
      ctx.db
        .query("expenses")
        .withIndex("by_user_date", (q) => q.eq("userId", "user_1"))
        .collect(),
    );
    expect(all).toHaveLength(329);
  });
});
