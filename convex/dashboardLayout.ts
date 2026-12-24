import {
  dashboardLayoutFields,
  hasCustomLayout,
} from "../lib/schemas/dashboard-layout";
import { authedMutation, authedQuery } from "./lib/functions";

// One layout row per user (upserted). Ownership is implicit: every query is
// scoped to ctx.userId via the by_user index, mirroring profiles.ts.

// The widget layout fields are left out until the user has customised (a
// timeframe-only save stores empty arrays because the table requires them), so
// clients fall back to the registry defaults, default-hidden widgets included
// (R3-07).
export const getMine = authedQuery({
  args: {},
  handler: async (ctx) => {
    const row = await ctx.db
      .query("dashboardLayouts")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .unique();
    if (!row || hasCustomLayout(row)) return row;
    const { order: _order, hidden: _hidden, ...rest } = row;
    return rest;
  },
});

// Patch-merge: only the provided fields change, so the timeframe and the widget
// layout can be saved independently.
export const save = authedMutation({
  args: dashboardLayoutFields,
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("dashboardLayouts")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .unique();
    const now = Date.now();
    if (existing) {
      const patch: Record<string, unknown> = { updatedAt: now };
      for (const [key, value] of Object.entries(args)) {
        if (value !== undefined) patch[key] = value;
      }
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    }
    // A first save that carries only the timeframe stores empty layout arrays,
    // which getMine and the client read as "not customised".
    return ctx.db.insert("dashboardLayouts", {
      userId: ctx.userId,
      order: args.order ?? [],
      hidden: args.hidden ?? [],
      timeframe: args.timeframe,
      updatedAt: now,
    });
  },
});

// Drop the saved layout so the dashboard falls back to registry defaults.
export const reset = authedMutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("dashboardLayouts")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .unique();
    if (existing) await ctx.db.delete(existing._id);
  },
});
