import { zid } from "convex-helpers/server/zod";
import { expenseFields } from "../lib/schemas/expense";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { authedMutation, authedQueryV } from "./lib/functions";
import { requireOwner } from "./lib/owner";

// Guard: an optional vehicle reference must belong to the same user.
async function assertOwnedVehicle(
  ctx: QueryCtx,
  userId: string,
  vehicleId: Id<"vehicles"> | undefined,
) {
  if (!vehicleId) return;
  requireOwner(userId, await ctx.db.get(vehicleId));
}

// Guard: an optional charging-vendor reference must belong to the same user.
async function assertOwnedVendor(
  ctx: QueryCtx,
  userId: string,
  vendorId: Id<"chargingVendors"> | undefined,
) {
  if (!vendorId) return;
  requireOwner(userId, await ctx.db.get(vendorId));
}

const fields = {
  ...expenseFields,
  vehicleId: zid("vehicles").optional(),
  vendorId: zid("chargingVendors").optional(),
};

export const list = authedQueryV({
  args: {},
  handler: async (ctx) =>
    ctx.db
      .query("expenses")
      .withIndex("by_user_date", (q) => q.eq("userId", ctx.userId))
      .order("desc")
      .collect(),
});

export const add = authedMutation({
  args: fields,
  handler: async (ctx, args) => {
    await assertOwnedVehicle(ctx, ctx.userId, args.vehicleId);
    await assertOwnedVendor(ctx, ctx.userId, args.vendorId);
    const now = Date.now();
    return ctx.db.insert("expenses", {
      userId: ctx.userId,
      ...args,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const update = authedMutation({
  args: { id: zid("expenses"), ...fields },
  handler: async (ctx, args) => {
    const existing = requireOwner(ctx.userId, await ctx.db.get(args.id));
    await assertOwnedVehicle(ctx, ctx.userId, args.vehicleId);
    const { id, ...rest } = args;
    // A vendor deleted before vendor deletes cleared their expenses can still
    // be on the row, and the form resends it: tolerate that one id (and drop
    // it, keeping the rate snapshot) instead of failing the edit (R1-05).
    const vendorGone =
      args.vendorId !== undefined &&
      args.vendorId === existing.vendorId &&
      (await ctx.db.get(args.vendorId)) === null;
    if (vendorGone) {
      rest.vendorId = undefined;
    } else {
      await assertOwnedVendor(ctx, ctx.userId, args.vendorId);
    }
    await ctx.db.patch(id, { ...rest, updatedAt: Date.now() });
  },
});

// Deleting an expense deletes its receipts and their stored files (R1-07).
export const remove = authedMutation({
  args: { id: zid("expenses") },
  handler: async (ctx, args) => {
    requireOwner(ctx.userId, await ctx.db.get(args.id));
    const receipts = await ctx.db
      .query("receipts")
      .withIndex("by_expense", (q) => q.eq("expenseId", args.id))
      .collect();
    for (const r of receipts) {
      if (await ctx.db.system.get(r.storageId)) {
        await ctx.storage.delete(r.storageId);
      }
      await ctx.db.delete(r._id);
    }
    await ctx.db.delete(args.id);
  },
});
