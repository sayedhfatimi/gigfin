import { zid } from "convex-helpers/server/zod";
import { odometerFields, odometerReading } from "../lib/schemas/odometer";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { appError, ERROR_CODES } from "./lib/errors";
import { authedMutation, authedQueryV } from "./lib/functions";
import { requireOwner } from "./lib/owner";

async function assertOwnedVehicle(
  ctx: QueryCtx,
  userId: string,
  vehicleId: Id<"vehicles"> | undefined,
) {
  if (!vehicleId) return;
  requireOwner(userId, await ctx.db.get(vehicleId));
}

function assertValidReadings(start: number, end: number) {
  if (start < 0 || end < 0) {
    throw appError(ERROR_CODES.INVALID_INPUT, "Readings must be non-negative.");
  }
  if (end < start) {
    throw appError(
      ERROR_CODES.INVALID_INPUT,
      "End reading must be greater than or equal to start reading.",
    );
  }
}

const fields = {
  ...odometerFields,
  vehicleId: zid("vehicles").optional(),
};

export const list = authedQueryV({
  args: {},
  handler: async (ctx) =>
    ctx.db
      .query("odometers")
      .withIndex("by_user_date", (q) => q.eq("userId", ctx.userId))
      .order("desc")
      .collect(),
});

export const add = authedMutation({
  args: fields,
  handler: async (ctx, args) => {
    assertValidReadings(args.startReading, args.endReading);
    await assertOwnedVehicle(ctx, ctx.userId, args.vehicleId);
    const now = Date.now();
    return ctx.db.insert("odometers", {
      userId: ctx.userId,
      ...args,
      createdAt: now,
      updatedAt: now,
    });
  },
});

// Live logging: open a reading with just the start (the end is filled in later).
// At most one open reading at a time.
export const start = authedMutation({
  args: {
    date: odometerFields.date,
    startReading: odometerReading,
    vehicleId: zid("vehicles").optional(),
    notes: odometerFields.notes,
  },
  handler: async (ctx, args) => {
    if (args.startReading < 0) {
      throw appError(
        ERROR_CODES.INVALID_INPUT,
        "Reading must be non-negative.",
      );
    }
    await assertOwnedVehicle(ctx, ctx.userId, args.vehicleId);
    const rows = await ctx.db
      .query("odometers")
      .withIndex("by_user_date", (q) => q.eq("userId", ctx.userId))
      .collect();
    if (rows.some((o) => o.endReading === undefined)) {
      throw appError(
        ERROR_CODES.INVALID_INPUT,
        "You already have an open reading. Close it first.",
      );
    }
    const now = Date.now();
    return ctx.db.insert("odometers", {
      userId: ctx.userId,
      date: args.date,
      startReading: args.startReading,
      vehicleId: args.vehicleId,
      notes: args.notes,
      createdAt: now,
      updatedAt: now,
    });
  },
});

// Close an open reading with the end value.
export const end = authedMutation({
  args: { id: zid("odometers"), endReading: odometerReading },
  handler: async (ctx, args) => {
    const reading = requireOwner(ctx.userId, await ctx.db.get(args.id));
    assertValidReadings(reading.startReading, args.endReading);
    await ctx.db.patch(args.id, {
      endReading: args.endReading,
      updatedAt: Date.now(),
    });
  },
});

export const update = authedMutation({
  args: { id: zid("odometers"), ...fields },
  handler: async (ctx, args) => {
    requireOwner(ctx.userId, await ctx.db.get(args.id));
    assertValidReadings(args.startReading, args.endReading);
    await assertOwnedVehicle(ctx, ctx.userId, args.vehicleId);
    const { id, ...rest } = args;
    await ctx.db.patch(id, { ...rest, updatedAt: Date.now() });
  },
});

export const remove = authedMutation({
  args: { id: zid("odometers") },
  handler: async (ctx, args) => {
    requireOwner(ctx.userId, await ctx.db.get(args.id));
    await ctx.db.delete(args.id);
  },
});
