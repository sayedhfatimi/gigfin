import { v } from "convex/values";
import { z } from "zod";
import { expenseFields } from "../lib/schemas/expense";
import { incomeSchema } from "../lib/schemas/income";
import { odometerImportRowSchema } from "../lib/schemas/odometer";
import { shiftDuration, shiftImportRowSchema } from "../lib/schemas/shift";
import type { QueryCtx } from "./_generated/server";
import { expenseTypeValidator } from "./lib/constants";
import { authedMutationV, authedQueryV } from "./lib/functions";

// CSV imports check each row against the shared contracts (R1-09); a row that
// fails is skipped and counted rather than failing the whole import, and every
// import returns { inserted, skipped } so the client can report both (R1-06).
export type ImportSummary = { inserted: number; skipped: number };

const expenseImportRowSchema = z.object({
  date: expenseFields.date,
  expenseType: expenseFields.expenseType,
  amountMinor: expenseFields.amountMinor,
  notes: expenseFields.notes,
});

// Whether the user already has an open (live) shift or odometer reading.
async function hasOpenShift(ctx: QueryCtx, userId: string) {
  const rows = await ctx.db
    .query("shifts")
    .withIndex("by_user_date", (q) => q.eq("userId", userId))
    .collect();
  return rows.some((s) => s.endMinutes === undefined);
}

async function hasOpenReading(ctx: QueryCtx, userId: string) {
  const rows = await ctx.db
    .query("odometers")
    .withIndex("by_user_date", (q) => q.eq("userId", userId))
    .collect();
  return rows.some((o) => o.endReading === undefined);
}

export const exportAll = authedQueryV({
  args: {},
  handler: async (ctx) => {
    const [income, expenses, odometers, shifts] = await Promise.all([
      ctx.db
        .query("income")
        .withIndex("by_user_date", (q) => q.eq("userId", ctx.userId))
        .order("desc")
        .collect(),
      ctx.db
        .query("expenses")
        .withIndex("by_user_date", (q) => q.eq("userId", ctx.userId))
        .order("desc")
        .collect(),
      ctx.db
        .query("odometers")
        .withIndex("by_user_date", (q) => q.eq("userId", ctx.userId))
        .order("desc")
        .collect(),
      ctx.db
        .query("shifts")
        .withIndex("by_user_date", (q) => q.eq("userId", ctx.userId))
        .order("desc")
        .collect(),
    ]);
    return { income, expenses, odometers, shifts };
  },
});

export const importIncome = authedMutationV({
  args: {
    rows: v.array(
      v.object({
        date: v.string(),
        platform: v.string(),
        amountMinor: v.number(),
      }),
    ),
  },
  handler: async (ctx, { rows }): Promise<ImportSummary> => {
    const now = Date.now();
    let inserted = 0;
    for (const raw of rows) {
      const r = incomeSchema.safeParse(raw);
      if (!r.success) continue;
      await ctx.db.insert("income", {
        userId: ctx.userId,
        ...r.data,
        createdAt: now,
      });
      inserted++;
    }
    return { inserted, skipped: rows.length - inserted };
  },
});

export const importExpenses = authedMutationV({
  args: {
    rows: v.array(
      v.object({
        date: v.string(),
        expenseType: expenseTypeValidator,
        amountMinor: v.number(),
        notes: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, { rows }): Promise<ImportSummary> => {
    const now = Date.now();
    let inserted = 0;
    for (const raw of rows) {
      const r = expenseImportRowSchema.safeParse(raw);
      if (!r.success) continue;
      await ctx.db.insert("expenses", {
        userId: ctx.userId,
        ...r.data,
        createdAt: now,
        updatedAt: now,
      });
      inserted++;
    }
    return { inserted, skipped: rows.length - inserted };
  },
});

// At most one open reading: an open row is skipped when the user already has
// one, or when an earlier row of the import was open.
export const importOdometers = authedMutationV({
  args: {
    rows: v.array(
      v.object({
        date: v.string(),
        startReading: v.number(),
        endReading: v.optional(v.number()),
        notes: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, { rows }): Promise<ImportSummary> => {
    const now = Date.now();
    let openTaken = await hasOpenReading(ctx, ctx.userId);
    let inserted = 0;
    for (const raw of rows) {
      const r = odometerImportRowSchema.safeParse(raw);
      if (!r.success) continue;
      if (r.data.endReading === undefined) {
        if (openTaken) continue;
        openTaken = true;
      }
      await ctx.db.insert("odometers", {
        userId: ctx.userId,
        ...r.data,
        createdAt: now,
        updatedAt: now,
      });
      inserted++;
    }
    return { inserted, skipped: rows.length - inserted };
  },
});

// Durations use the same midnight wrap as shifts.add; at most one open shift,
// as for odometer readings.
export const importShifts = authedMutationV({
  args: {
    rows: v.array(
      v.object({
        date: v.string(),
        startMinutes: v.number(),
        endMinutes: v.optional(v.number()),
        platform: v.optional(v.string()),
        notes: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, { rows }): Promise<ImportSummary> => {
    const now = Date.now();
    let openTaken = await hasOpenShift(ctx, ctx.userId);
    let inserted = 0;
    for (const raw of rows) {
      const r = shiftImportRowSchema.safeParse(raw);
      if (!r.success) continue;
      const { endMinutes } = r.data;
      if (endMinutes === undefined) {
        if (openTaken) continue;
        openTaken = true;
      }
      await ctx.db.insert("shifts", {
        userId: ctx.userId,
        ...r.data,
        durationMin:
          endMinutes === undefined
            ? undefined
            : shiftDuration(r.data.startMinutes, endMinutes),
        createdAt: now,
        updatedAt: now,
      });
      inserted++;
    }
    return { inserted, skipped: rows.length - inserted };
  },
});
