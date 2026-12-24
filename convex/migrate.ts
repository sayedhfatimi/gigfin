import { v } from "convex/values";
import { z } from "zod";
import { minorUnits } from "../lib/schemas/common";
import { expenseFields } from "../lib/schemas/expense";
import { incomeSchema } from "../lib/schemas/income";
import { odometerImportRowSchema } from "../lib/schemas/odometer";
import { components } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { internalMutation } from "./_generated/server";
import { authComponent } from "./auth";
import { UNIT_RATE_UNITS, VEHICLE_TYPES } from "./lib/constants";
import { appError, ERROR_CODES } from "./lib/errors";
import { authedMutationV } from "./lib/functions";
import { requireOwner } from "./lib/owner";

// One-time GigFin v1 import, in two steps so no single transaction has to
// hold the whole ledger (R1-12, R2-09):
//   1. start: vehicles and charging vendors, in one transaction; records a
//      migration run holding the old -> new vehicle id map and returns its id.
//      Refused when the account already has ledger data unless the caller
//      confirms (R1-13).
//   2. chunk (repeated): income, expenses and odometer readings, each with the
//      run id and its chunk index. A committed chunk is recorded, so a failed
//      import resumes by re-sending every chunk of the same run: committed
//      ones are skipped, nothing is duplicated, and resuming never meets the
//      re-run guard.
// The browser dialog calls importStart/importChunk for the signed-in user; the
// operator CLI (scripts/migrate-sqlite.ts) calls the internal startForUser /
// importForUser with the deployment admin key, so there's no public endpoint
// or shared secret (R2-18). Rows are mapped from v1 by lib/migrate-v1.ts.
//
// Every row is checked against the shared contracts (R1-09); one that fails
// is skipped and counted, so one bad v1 row can't abort the migration.

const vehicleRow = z.object({
  oldId: z.string(),
  label: z.string().trim().min(1).max(80),
  vehicleType: z.enum(VEHICLE_TYPES),
  isDefault: z.boolean(),
});
// v1 could store fractional unit rates (e.g. 7.5p/kWh); round them to whole
// minor units rather than dropping the row.
const roundedRate = z.preprocess(
  (n) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n) : n),
  minorUnits,
);
const chargingRow = z.object({
  label: z.string().trim().min(1).max(80),
  unitRateMinor: roundedRate,
  unitRateUnit: z.enum(UNIT_RATE_UNITS),
});
const expenseRow = z.object({
  ...expenseFields,
  unitRateMinor: roundedRate.optional(),
  oldVehicleId: z.string().optional(),
});
const odometerRow = odometerImportRowSchema.and(
  z.object({ oldVehicleId: z.string().optional() }),
);

// Loose Convex arg validators: shapes only, so values are checked per row.
const vehiclesArg = v.array(
  v.object({
    oldId: v.string(),
    label: v.string(),
    vehicleType: v.string(),
    isDefault: v.boolean(),
  }),
);
const chargingArg = v.array(
  v.object({
    label: v.string(),
    unitRateMinor: v.number(),
    unitRateUnit: v.string(),
  }),
);
const ledgerArgs = {
  income: v.array(
    v.object({
      platform: v.string(),
      amountMinor: v.number(),
      date: v.string(),
    }),
  ),
  expenses: v.array(
    v.object({
      expenseType: v.string(),
      amountMinor: v.number(),
      date: v.string(),
      oldVehicleId: v.optional(v.string()),
      notes: v.optional(v.string()),
      unitRateMinor: v.optional(v.number()),
      unitRateUnit: v.optional(v.string()),
    }),
  ),
  odometers: v.array(
    v.object({
      date: v.string(),
      startReading: v.number(),
      endReading: v.optional(v.number()), // absent: an open reading (R4-13)
      oldVehicleId: v.optional(v.string()),
      notes: v.optional(v.string()),
    }),
  ),
};

type StartData = {
  vehicles: {
    oldId: string;
    label: string;
    vehicleType: string;
    isDefault: boolean;
  }[];
  charging: { label: string; unitRateMinor: number; unitRateUnit: string }[];
  confirm?: boolean;
};
type ChunkData = {
  runId: Id<"migrationRuns">;
  index: number;
  income: unknown[];
  expenses: unknown[];
  odometers: unknown[];
};

async function hasLedgerData(ctx: MutationCtx, userId: string) {
  for (const table of ["income", "expenses", "odometers", "shifts"] as const) {
    const row = await ctx.db
      .query(table)
      .withIndex("by_user_date", (q) => q.eq("userId", userId))
      .first();
    if (row) return true;
  }
  return false;
}

async function hasOpenReading(ctx: MutationCtx, userId: string) {
  const rows = await ctx.db
    .query("odometers")
    .withIndex("by_user_date", (q) => q.eq("userId", userId))
    .collect();
  return rows.some((o) => o.endReading === undefined);
}

export async function applyStart(
  ctx: MutationCtx,
  userId: string,
  data: StartData,
) {
  if (!data.confirm && (await hasLedgerData(ctx, userId))) {
    throw appError(
      ERROR_CODES.CONFIRM_REQUIRED,
      "This account already has income, expenses, mileage or shifts. Importing again adds a second copy of your v1 data.",
    );
  }
  const now = Date.now();
  const vehicles = data.vehicles.flatMap((raw) => {
    const r = vehicleRow.safeParse(raw);
    return r.success ? [r.data] : [];
  });
  // At most one default vehicle: the first imported default replaces any
  // existing one (R1-13).
  const firstDefault = vehicles.findIndex((vh) => vh.isDefault);
  if (firstDefault >= 0) {
    const current = await ctx.db
      .query("vehicles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const vh of current) {
      if (vh.isDefault) await ctx.db.patch(vh._id, { isDefault: false });
    }
  }
  const vehicleIds: { oldId: string; id: Id<"vehicles"> }[] = [];
  for (const [i, vh] of vehicles.entries()) {
    const id = await ctx.db.insert("vehicles", {
      userId,
      label: vh.label,
      vehicleType: vh.vehicleType,
      isDefault: i === firstDefault,
      createdAt: now,
      updatedAt: now,
    });
    vehicleIds.push({ oldId: vh.oldId, id });
  }
  let charging = 0;
  for (const raw of data.charging) {
    const r = chargingRow.safeParse(raw);
    if (!r.success) continue;
    await ctx.db.insert("chargingVendors", {
      userId,
      ...r.data,
      createdAt: now,
      updatedAt: now,
    });
    charging++;
  }
  return {
    runId: await ctx.db.insert("migrationRuns", {
      userId,
      vehicleIds,
      createdAt: now,
    }),
    vehicles: vehicles.length,
    charging,
    skipped:
      data.vehicles.length - vehicles.length + data.charging.length - charging,
  };
}

export async function applyChunk(
  ctx: MutationCtx,
  userId: string,
  data: ChunkData,
) {
  const run = requireOwner(userId, await ctx.db.get(data.runId));
  if (!Number.isInteger(data.index) || data.index < 0) {
    throw appError(ERROR_CODES.INVALID_INPUT, "Invalid chunk index.");
  }
  // Already committed (a resume re-sends every chunk): report, don't re-insert.
  const done = await ctx.db
    .query("migrationChunks")
    .withIndex("by_run_index", (q) =>
      q.eq("runId", run._id).eq("index", data.index),
    )
    .unique();
  if (done) {
    return {
      income: done.income,
      expenses: done.expenses,
      odometers: done.odometers,
      skipped: done.skipped,
      alreadyImported: true,
    };
  }

  const now = Date.now();
  // Vehicles from the run's start step that still exist.
  const vmap = new Map<string, Id<"vehicles">>();
  for (const { oldId, id } of run.vehicleIds) {
    const vehicle = await ctx.db.get(id);
    if (vehicle?.userId === userId) vmap.set(oldId, id);
  }
  const vehicleFor = (oldId?: string) =>
    oldId === undefined ? undefined : vmap.get(oldId);

  let income = 0;
  for (const raw of data.income) {
    const r = incomeSchema.safeParse(raw);
    if (!r.success) continue;
    await ctx.db.insert("income", { userId, ...r.data, createdAt: now });
    income++;
  }

  let expenses = 0;
  for (const raw of data.expenses) {
    const r = expenseRow.safeParse(raw);
    if (!r.success) continue;
    const { oldVehicleId, ...row } = r.data;
    await ctx.db.insert("expenses", {
      userId,
      ...row,
      vehicleId: vehicleFor(oldVehicleId),
      createdAt: now,
      updatedAt: now,
    });
    expenses++;
  }

  // At most one open reading, as for live logging and CSV import.
  let openTaken = await hasOpenReading(ctx, userId);
  let odometers = 0;
  for (const raw of data.odometers) {
    const r = odometerRow.safeParse(raw);
    if (!r.success) continue;
    if (r.data.endReading === undefined) {
      if (openTaken) continue;
      openTaken = true;
    }
    const { oldVehicleId, ...row } = r.data;
    await ctx.db.insert("odometers", {
      userId,
      ...row,
      vehicleId: vehicleFor(oldVehicleId),
      createdAt: now,
      updatedAt: now,
    });
    odometers++;
  }

  const counts = {
    income,
    expenses,
    odometers,
    skipped:
      data.income.length +
      data.expenses.length +
      data.odometers.length -
      income -
      expenses -
      odometers,
  };
  await ctx.db.insert("migrationChunks", {
    runId: run._id,
    index: data.index,
    ...counts,
  });
  return { ...counts, alreadyImported: false };
}

// In-app import for the signed-in user (the "Migrate from GigFin v1" dialog).
export const importStart = authedMutationV({
  args: {
    vehicles: vehiclesArg,
    charging: chargingArg,
    confirm: v.optional(v.boolean()),
  },
  handler: (ctx, args) => applyStart(ctx, ctx.userId, args),
});

const chunkArgs = {
  runId: v.id("migrationRuns"),
  index: v.number(),
  ...ledgerArgs,
};

// One chunk of a run. Re-sending a committed chunk is a no-op, so after a
// failure the caller resumes by sending every chunk again with the same run.
export const importChunk = authedMutationV({
  args: chunkArgs,
  handler: (ctx, args) => applyChunk(ctx, ctx.userId, args),
});

// The CLI names the target account by its sign-in email, or by user id. The
// user must exist.
async function resolveUser(
  ctx: MutationCtx,
  target: { userId?: string; email?: string },
): Promise<string> {
  if (target.email) {
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: target.email.trim().toLowerCase() }],
    });
    if (user) return String(user._id);
  } else if (target.userId) {
    // A malformed id fails to decode: treat it like an unknown one.
    const user = await authComponent
      .getAnyUserById(ctx, target.userId)
      .catch(() => null);
    if (user) return target.userId;
  }
  throw appError(
    ERROR_CODES.NOT_FOUND,
    "No GigFin account matches that email or user id. Sign up in the app first.",
  );
}

// CLI (scripts/migrate-sqlite.ts): step 1 for an account named by email or id.
// Internal: only callable with the deployment admin key (`convex run`).
export const startForUser = internalMutation({
  args: {
    userId: v.optional(v.string()),
    email: v.optional(v.string()),
    vehicles: vehiclesArg,
    charging: chargingArg,
    confirm: v.optional(v.boolean()),
  },
  handler: async (ctx, { userId, email, ...data }) => {
    const resolved = await resolveUser(ctx, { userId, email });
    return { userId: resolved, ...(await applyStart(ctx, resolved, data)) };
  },
});

// CLI step 2, once per chunk, against the run startForUser returned.
export const importForUser = internalMutation({
  args: chunkArgs,
  handler: async (ctx, data) => {
    const run = await ctx.db.get(data.runId);
    if (!run) throw appError(ERROR_CODES.NOT_FOUND, "Migration run not found.");
    return applyChunk(ctx, run.userId, data);
  },
});
