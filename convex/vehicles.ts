import { zid } from "convex-helpers/server/zod";
import { z } from "zod";
import { vehicleFields } from "../lib/schemas/vehicle";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { appError, ERROR_CODES } from "./lib/errors";
import { authedMutation, authedQueryV } from "./lib/functions";
import { requireOwner } from "./lib/owner";

async function clearDefaults(ctx: MutationCtx, userId: string) {
  const current = await ctx.db
    .query("vehicles")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .filter((q) => q.eq(q.field("isDefault"), true))
    .collect();
  await Promise.all(
    current.map((v) => ctx.db.patch(v._id, { isDefault: false })),
  );
}

// On delete, null out references rather than leaving dangling ids.
async function clearVehicleRefs(ctx: MutationCtx, vehicleId: Id<"vehicles">) {
  for (const table of ["expenses", "odometers"] as const) {
    const refs = await ctx.db
      .query(table)
      .withIndex("by_vehicle_date", (q) => q.eq("vehicleId", vehicleId))
      .collect();
    await Promise.all(
      refs.map((r) => ctx.db.patch(r._id, { vehicleId: undefined })),
    );
  }
  for (const table of ["shifts", "recurringExpenses"] as const) {
    const refs = await ctx.db
      .query(table)
      .withIndex("by_vehicle", (q) => q.eq("vehicleId", vehicleId))
      .collect();
    await Promise.all(
      refs.map((r) => ctx.db.patch(r._id, { vehicleId: undefined })),
    );
  }
}

export const list = authedQueryV({
  args: {},
  handler: async (ctx) =>
    ctx.db
      .query("vehicles")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .collect(),
});

export const add = authedMutation({
  args: vehicleFields,
  handler: async (ctx, args) => {
    if (args.isDefault) await clearDefaults(ctx, ctx.userId);
    const now = Date.now();
    return ctx.db.insert("vehicles", {
      userId: ctx.userId,
      label: args.label.trim(),
      vehicleType: args.vehicleType,
      isDefault: args.isDefault,
      createdAt: now,
      updatedAt: now,
    });
  },
});

// A label stored before the 1-80 character contract is sent back unchanged by
// "Make default" and other edits: accept it as it is, and hold any changed
// label to the contract.
export const update = authedMutation({
  args: { id: zid("vehicles"), ...vehicleFields, label: z.string() },
  handler: async (ctx, args) => {
    const existing = requireOwner(ctx.userId, await ctx.db.get(args.id));
    let label = existing.label;
    if (args.label !== existing.label) {
      const parsed = vehicleFields.label.safeParse(args.label);
      if (!parsed.success) {
        throw appError(
          ERROR_CODES.INVALID_INPUT,
          `Label: ${parsed.error.issues[0].message.replace(/\.$/, "")}.`,
        );
      }
      label = parsed.data;
    }
    if (args.isDefault) await clearDefaults(ctx, ctx.userId);
    await ctx.db.patch(args.id, {
      label,
      vehicleType: args.vehicleType,
      isDefault: args.isDefault,
      updatedAt: Date.now(),
    });
  },
});

export const remove = authedMutation({
  args: { id: zid("vehicles") },
  handler: async (ctx, args) => {
    requireOwner(ctx.userId, await ctx.db.get(args.id));
    await clearVehicleRefs(ctx, args.id);
    await ctx.db.delete(args.id);
  },
});
