import { v } from "convex/values";
import { zid } from "convex-helpers/server/zod";
import { z } from "zod";
import { isoDate } from "../lib/schemas/common";
import { recurringIncomeFields } from "../lib/schemas/recurring";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { internalMutation } from "./_generated/server";
import { authedMutation, authedQueryV } from "./lib/functions";
import {
  type Engine,
  materializeForUser,
  materializeOne as materializeOneTemplate,
  materializeTemplates,
  newTemplateFields,
  setTemplateActive,
} from "./lib/materialize";
import { requireOwner } from "./lib/owner";
import {
  assertRecentDueDate,
  FANOUT_PAGE,
  resolveToday,
  utcToday,
} from "./lib/recurring";

const fields = recurringIncomeFields;

// Optional client local date (R1-11); validated within ±1 day of UTC.
const todayArg = { today: isoDate.optional() };

const engine: Engine<"recurringIncome", Doc<"recurringIncome">> = {
  table: "recurringIncome",
  insert: (ctx, r, date, now) =>
    ctx.db.insert("income", {
      userId: r.userId,
      platform: r.platform,
      amountMinor: r.amountMinor,
      date,
      createdAt: now,
    }),
  scheduleOne: (ctx, id, today) =>
    ctx.scheduler.runAfter(0, internal.recurringIncome.materializeOne, {
      id,
      today,
    }),
};

export const list = authedQueryV({
  args: {},
  handler: async (ctx) =>
    ctx.db
      .query("recurringIncome")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .collect(),
});

// Add a template. One due today or earlier materialises at once (R3-12).
export const add = authedMutation({
  args: { ...fields, ...todayArg },
  handler: async (ctx, { today: clientToday, ...args }) => {
    const today = resolveToday(clientToday);
    assertRecentDueDate(args.nextDueDate, today);
    const id = await ctx.db.insert("recurringIncome", {
      userId: ctx.userId,
      ...args,
      ...newTemplateFields(args.nextDueDate, Date.now()),
    });
    const row = await ctx.db.get(id);
    if (row) await materializeTemplates(ctx, engine, [row], today);
    return id;
  },
});

export const setActive = authedMutation({
  args: {
    id: zid("recurringIncome"),
    active: z.boolean(),
    ...todayArg,
  },
  handler: async (ctx, args) => {
    const row = requireOwner(ctx.userId, await ctx.db.get(args.id));
    await setTemplateActive(
      ctx,
      engine,
      row,
      args.active,
      resolveToday(args.today),
    );
  },
});

export const remove = authedMutation({
  args: { id: zid("recurringIncome") },
  handler: async (ctx, args) => {
    requireOwner(ctx.userId, await ctx.db.get(args.id));
    await ctx.db.delete(args.id);
  },
});

// Insert one batch of due periods for each template, advance each schedule and
// schedule a follow-up batch for any template still behind (full catch-up in
// batches, R1-10).
export function materializeRows(
  ctx: MutationCtx,
  rows: Doc<"recurringIncome">[],
  today: string,
) {
  return materializeTemplates(ctx, engine, rows, today);
}

// One template's next batch. Each template runs in its own transaction, so a
// bad row or a large catch-up can't fail anyone else's (R1-03).
export const materializeOne = internalMutation({
  args: { id: v.id("recurringIncome"), today: v.string() },
  handler: (ctx, { id, today }) =>
    materializeOneTemplate(ctx, engine, id, today),
});

// Cron target: page through due templates across all users (via the
// active+date index) and schedule each one separately (R1-03).
export const materializeDue = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    today: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const today = args.today ?? utcToday();
    const page = await ctx.db
      .query("recurringIncome")
      .withIndex("by_active_due", (q) =>
        q.eq("active", true).lte("nextDueDate", today),
      )
      .paginate({ numItems: FANOUT_PAGE, cursor: args.cursor ?? null });
    for (const r of page.page) await engine.scheduleOne(ctx, r._id, today);
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.recurringIncome.materializeDue, {
        cursor: page.continueCursor,
        today,
      });
    }
  },
});

// Called on app load so a user's due recurring income appears immediately,
// without waiting for the daily cron. Scoped to the signed-in user; takes the
// client's local date when given (R1-11).
export const materializeMine = authedMutation({
  args: todayArg,
  handler: async (ctx, args) => {
    const today = resolveToday(args.today);
    const rows = await ctx.db
      .query("recurringIncome")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .collect();
    await materializeForUser(ctx, engine, rows, today);
  },
});
