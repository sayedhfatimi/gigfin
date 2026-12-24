import { z } from "zod";
import { taxYearRange } from "../lib/dates";
import { categoryDistribution, sumExpenseMinor } from "../lib/expenses-agg";
import { platformDistribution, sumIncomeMinor } from "../lib/income";
import { distanceOf, totalDistance } from "../lib/odometer";
import { authedQuery } from "./lib/functions";

// Reactive reports aggregation for one tax year: totals plus breakdowns (by
// month / platform / category) and business distance. `year` is the year the
// tax year starts in: with `jurisdiction: "UK"` that is 6 April `year` to
// 5 April `year + 1` (2026 = 2026/27); otherwise (US, or omitted) the calendar
// year. Queries are bounded to the window via the by_user_date index rather
// than scanning all history. The client passes the year so the query stays
// deterministic.
export const summary = authedQuery({
  args: {
    year: z.number().int(),
    jurisdiction: z.enum(["UK", "US"]).optional(),
  },
  handler: async (ctx, { year, jurisdiction }) => {
    const { start, end } = taxYearRange(jurisdiction ?? "US", year);

    const [yearIncomes, yearExpenses, odometers, shifts] = await Promise.all([
      ctx.db
        .query("income")
        .withIndex("by_user_date", (q) =>
          q.eq("userId", ctx.userId).gte("date", start).lte("date", end),
        )
        .collect(),
      ctx.db
        .query("expenses")
        .withIndex("by_user_date", (q) =>
          q.eq("userId", ctx.userId).gte("date", start).lte("date", end),
        )
        .collect(),
      ctx.db
        .query("odometers")
        .withIndex("by_user_date", (q) =>
          q.eq("userId", ctx.userId).gte("date", start).lte("date", end),
        )
        .collect(),
      ctx.db
        .query("shifts")
        .withIndex("by_user_date", (q) =>
          q.eq("userId", ctx.userId).gte("date", start).lte("date", end),
        )
        .collect(),
    ]);

    // Aggregations reuse the shared pure functions in lib/ so the reports page
    // and the dashboard widgets compute these figures from one implementation.
    const yearIncomeMinor = sumIncomeMinor(yearIncomes);
    const yearExpenseMinor = sumExpenseMinor(yearExpenses);

    // One entry per calendar month the window touches, in order: 12 for a
    // calendar year, 13 for a UK tax year (April to April, both partial).
    // Distance per month lets the client price US mileage, whose rate can
    // change mid-year.
    const byMonth: {
      year: number;
      month: number;
      incomeMinor: number;
      expenseMinor: number;
      distance: number;
    }[] = [];
    const monthIndex = new Map<string, number>();
    let y = Number(start.slice(0, 4));
    let m = Number(start.slice(5, 7));
    const lastMonth = end.slice(0, 7);
    for (;;) {
      const key = `${y}-${String(m).padStart(2, "0")}`;
      if (key > lastMonth) break;
      monthIndex.set(key, byMonth.length);
      byMonth.push({
        year: y,
        month: m,
        incomeMinor: 0,
        expenseMinor: 0,
        distance: 0,
      });
      if (m === 12) {
        m = 1;
        y += 1;
      } else m += 1;
    }
    const bucket = (date: string) => {
      const i = monthIndex.get(date.slice(0, 7));
      return i === undefined ? undefined : byMonth[i];
    };
    for (const r of yearIncomes) {
      const b = bucket(r.date);
      if (b) b.incomeMinor += r.amountMinor;
    }
    for (const r of yearExpenses) {
      const b = bucket(r.date);
      if (b) b.expenseMinor += r.amountMinor;
    }
    for (const r of odometers) {
      const b = bucket(r.date);
      if (b) b.distance += distanceOf(r);
    }

    const byPlatform = platformDistribution(yearIncomes);
    const byCategory = categoryDistribution(yearExpenses);
    const yearDistance = totalDistance(odometers);
    const yearMinutes = shifts.reduce(
      (acc, s) => acc + (s.durationMin ?? 0),
      0,
    );

    return {
      year,
      start,
      end,
      yearIncomeMinor,
      yearExpenseMinor,
      yearNetMinor: yearIncomeMinor - yearExpenseMinor,
      yearDistance,
      yearMinutes,
      byMonth,
      byPlatform,
      byCategory,
    };
  },
});
