import { zid } from "convex-helpers/server/zod";
import { chargingVendorFields as fields } from "../lib/schemas/charging-vendor";
import { authedMutation, authedQueryV } from "./lib/functions";
import { requireOwner } from "./lib/owner";

export const list = authedQueryV({
  args: {},
  handler: async (ctx) =>
    ctx.db
      .query("chargingVendors")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .collect(),
});

export const add = authedMutation({
  args: fields,
  handler: async (ctx, args) => {
    const now = Date.now();
    return ctx.db.insert("chargingVendors", {
      userId: ctx.userId,
      label: args.label.trim(),
      unitRateMinor: args.unitRateMinor,
      unitRateUnit: args.unitRateUnit,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const update = authedMutation({
  args: { id: zid("chargingVendors"), ...fields },
  handler: async (ctx, args) => {
    requireOwner(ctx.userId, await ctx.db.get(args.id));
    await ctx.db.patch(args.id, {
      label: args.label.trim(),
      unitRateMinor: args.unitRateMinor,
      unitRateUnit: args.unitRateUnit,
      updatedAt: Date.now(),
    });
  },
});

export const remove = authedMutation({
  args: { id: zid("chargingVendors") },
  handler: async (ctx, args) => {
    requireOwner(ctx.userId, await ctx.db.get(args.id));
    await ctx.db.delete(args.id);
  },
});
