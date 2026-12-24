// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// The reports query (convex/dashboard.ts `summary`) bounded to a tax year: UK
// 6 April–5 April, US the calendar year. Lives in lib/ beside the tax-year
// helpers it exercises; runs the real Convex function under convex-test.
import { convexTest } from "convex-test";
import { describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

// Replace the Better Auth session lookup with the convex-test identity.
vi.mock("../convex/lib/owner", async (orig) => {
  const mod = (await orig()) as Record<string, unknown>;
  return {
    ...mod,
    requireAuthedUserId: async (ctx: {
      auth: { getUserIdentity: () => Promise<{ subject: string } | null> };
    }) => {
      const id = await ctx.auth.getUserIdentity();
      if (!id) throw new Error("unauthenticated");
      return id.subject;
    },
  };
});

const modules = import.meta.glob("../convex/**/*.ts");

async function seed() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const userId = "user_a";
    for (const [date, amountMinor] of [
      ["2026-04-05", 100], // UK 2025/26
      ["2026-04-06", 1_000], // UK 2026/27, first day
      ["2026-12-31", 10_000],
      ["2027-04-05", 100_000], // UK 2026/27, last day
      ["2027-04-06", 1_000_000], // UK 2027/28
    ] as const) {
      await ctx.db.insert("income", {
        userId,
        platform: "Uber",
        amountMinor,
        date,
        createdAt: 0,
      });
      await ctx.db.insert("expenses", {
        userId,
        expenseType: "phone",
        amountMinor: amountMinor / 10,
        date,
        createdAt: 0,
        updatedAt: 0,
      });
      await ctx.db.insert("odometers", {
        userId,
        date,
        startReading: 0,
        endReading: 10,
        createdAt: 0,
        updatedAt: 0,
      });
    }
    // Another user's row inside the window must not count.
    await ctx.db.insert("income", {
      userId: "user_b",
      platform: "Uber",
      amountMinor: 7,
      date: "2026-06-01",
      createdAt: 0,
    });
  });
  return t.withIdentity({ subject: "user_a" });
}

describe("dashboard.summary tax-year bounds", () => {
  it("sums a UK tax year from 6 April to 5 April", async () => {
    const a = await seed();
    const s = await a.query(api.dashboard.summary, {
      year: 2026,
      jurisdiction: "UK",
    });
    expect(s.start).toBe("2026-04-06");
    expect(s.end).toBe("2027-04-05");
    expect(s.yearIncomeMinor).toBe(111_000);
    expect(s.yearExpenseMinor).toBe(11_100);
    expect(s.yearDistance).toBe(30);
    // Every calendar month the window touches, April 2026 to April 2027.
    expect(s.byMonth.map((m) => `${m.year}-${m.month}`)).toEqual([
      "2026-4",
      "2026-5",
      "2026-6",
      "2026-7",
      "2026-8",
      "2026-9",
      "2026-10",
      "2026-11",
      "2026-12",
      "2027-1",
      "2027-2",
      "2027-3",
      "2027-4",
    ]);
    expect(s.byMonth[0]).toMatchObject({ incomeMinor: 1_000, distance: 10 });
    expect(s.byMonth[12]).toMatchObject({
      incomeMinor: 100_000,
      expenseMinor: 10_000,
    });
  });

  it("sums the calendar year for the US", async () => {
    const a = await seed();
    const s = await a.query(api.dashboard.summary, {
      year: 2026,
      jurisdiction: "US",
    });
    expect(s.start).toBe("2026-01-01");
    expect(s.end).toBe("2026-12-31");
    expect(s.yearIncomeMinor).toBe(11_100);
    expect(s.byMonth).toHaveLength(12);
    expect(s.byMonth[3]).toMatchObject({ year: 2026, month: 4 });
    expect(s.byMonth[3].incomeMinor).toBe(1_100);
  });

  it("keeps the calendar year when no jurisdiction is passed", async () => {
    const a = await seed();
    const s = await a.query(api.dashboard.summary, { year: 2026 });
    expect(s.yearIncomeMinor).toBe(11_100);
  });
});
