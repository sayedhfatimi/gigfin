import { v } from "convex/values";
import { z } from "zod";
import { chunkHash } from "../lib/migrate-v1";
import { minorUnits } from "../lib/schemas/common";
import { expenseFields } from "../lib/schemas/expense";
import { incomeSchema } from "../lib/schemas/income";
import { odometerImportRowSchema } from "../lib/schemas/odometer";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation } from "./_generated/server";
import { authComponent } from "./auth";
import { UNIT_RATE_UNITS, VEHICLE_TYPES } from "./lib/constants";
import { appError, ERROR_CODES } from "./lib/errors";
import { authedMutationV, authedQueryV } from "./lib/functions";
import { requireOwner } from "./lib/owner";

// One-time GigFin v1 import, in two steps so no single transaction has to
// hold the whole ledger (R1-12, R2-09):
//   1. start: vehicles and charging vendors, in one transaction; records a
//      migration run holding the old -> new vehicle id map, the hash of the
//      whole payload and its chunk count, and returns its id. Refused while
//      an earlier run is unfinished, and, unless the caller confirms, when the
//      account already has ledger data or an earlier run (whose vehicles and
//      vendors went in) (R1-13).
//   2. chunk (repeated): income, expenses and odometer readings, each with the
//      run id, the payload hash and its chunk index. A committed chunk records
//      its content hash, so a failed import resumes by re-sending every chunk
//      of the same run: committed ones are skipped, nothing is duplicated, a
//      different file or chunk is refused, and resuming never meets the guard.
//      A run is finished when every chunk has committed, or once discarded.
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
  payloadHash: string;
  chunkCount: number;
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
  payloadHash: string;
  chunkCount: number;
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

// The same file always splits into the same batches (lib/migrate-v1.ts
// migrationChunks, shared by the app and the script), so a different count
// means a different version of the splitting, not a different file.
function batchCountError(expected: number, got: number) {
  return appError(
    ERROR_CODES.INVALID_INPUT,
    `This import was split into ${expected} batches, but this copy of GigFin splits the file into ${got}. Update GigFin and continue it, from the app or the script.`,
  );
}

const isUnfinished = (run: Doc<"migrationRuns">) =>
  run.completedAt === undefined && run.discardedAt === undefined;

// The caller's runs, newest first.
async function runsOf(ctx: QueryCtx, userId: string) {
  return ctx.db
    .query("migrationRuns")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .order("desc")
    .collect();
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
  if (!Number.isInteger(data.chunkCount) || data.chunkCount < 0) {
    throw appError(ERROR_CODES.INVALID_INPUT, "Invalid chunk count.");
  }
  const runs = await runsOf(ctx, userId);
  const unfinished = runs.find(isUnfinished);
  if (unfinished) {
    throw appError(
      ERROR_CODES.MIGRATION_IN_PROGRESS,
      `An earlier import (run ${unfinished._id}) hasn't finished. Continue it with the same file, or discard it, before starting another.`,
    );
  }
  if (
    !data.confirm &&
    (runs.length > 0 || (await hasLedgerData(ctx, userId)))
  ) {
    throw appError(
      ERROR_CODES.CONFIRM_REQUIRED,
      "This account already has imported or logged data. Importing again adds a second copy of your v1 data.",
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
      payloadHash: data.payloadHash,
      chunkCount: data.chunkCount,
      committed: 0,
      vehicles: vehicles.length,
      charging,
      createdAt: now,
      // A file with no ledger rows is finished at once.
      completedAt: data.chunkCount === 0 ? now : undefined,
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
  if (data.payloadHash !== run.payloadHash) {
    throw appError(
      ERROR_CODES.INVALID_INPUT,
      "This isn't the same v1 file as the import you're continuing. Choose the original file, or discard that import.",
    );
  }
  if (data.chunkCount !== run.chunkCount) {
    throw batchCountError(run.chunkCount, data.chunkCount);
  }
  if (
    !Number.isInteger(data.index) ||
    data.index < 0 ||
    data.index >= run.chunkCount
  ) {
    throw appError(ERROR_CODES.INVALID_INPUT, "Invalid chunk index.");
  }
  const hash = await chunkHash(data);
  // Already committed (a resume re-sends every chunk): report, don't re-insert.
  const done = await ctx.db
    .query("migrationChunks")
    .withIndex("by_run_index", (q) =>
      q.eq("runId", run._id).eq("index", data.index),
    )
    .unique();
  if (done) {
    if (done.hash !== hash) {
      throw appError(
        ERROR_CODES.INVALID_INPUT,
        "This batch doesn't match the one already imported for this run. Continue with the original v1 file, from the app or the script.",
      );
    }
    return {
      income: done.income,
      expenses: done.expenses,
      odometers: done.odometers,
      skipped: done.skipped,
      alreadyImported: true,
    };
  }

  if (run.discardedAt !== undefined) {
    throw appError(
      ERROR_CODES.INVALID_INPUT,
      "This import was discarded and can't be continued.",
    );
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
    hash,
    ...counts,
  });
  const committed = run.committed + 1;
  await ctx.db.patch(run._id, {
    committed,
    completedAt: committed >= run.chunkCount ? now : undefined,
  });
  return { ...counts, alreadyImported: false };
}

// In-app import for the signed-in user (the "Migrate from GigFin v1" dialog).
const startArgs = {
  vehicles: vehiclesArg,
  charging: chargingArg,
  payloadHash: v.string(),
  chunkCount: v.number(),
  confirm: v.optional(v.boolean()),
};

export const importStart = authedMutationV({
  args: startArgs,
  handler: (ctx, args) => applyStart(ctx, ctx.userId, args),
});

const chunkArgs = {
  runId: v.id("migrationRuns"),
  payloadHash: v.string(),
  chunkCount: v.number(),
  index: v.number(),
  ...ledgerArgs,
};

// One chunk of a run. Re-sending a committed chunk is a no-op, so after a
// failure the caller resumes by sending every chunk again with the same run.
export const importChunk = authedMutationV({
  args: chunkArgs,
  handler: (ctx, args) => applyChunk(ctx, ctx.userId, args),
});

async function runSummary(ctx: QueryCtx, run: Doc<"migrationRuns">) {
  const chunks = await ctx.db
    .query("migrationChunks")
    .withIndex("by_run_index", (q) => q.eq("runId", run._id))
    .collect();
  return {
    runId: run._id,
    payloadHash: run.payloadHash,
    chunkCount: run.chunkCount,
    committedIndices: chunks.map((c) => c.index),
    vehicles: run.vehicles,
    charging: run.charging,
    imported: {
      income: chunks.reduce((n, c) => n + c.income, 0),
      expenses: chunks.reduce((n, c) => n + c.expenses, 0),
      odometers: chunks.reduce((n, c) => n + c.odometers, 0),
    },
    createdAt: run.createdAt,
  };
}

// The caller's latest unfinished run, if any, so the dialog can offer to
// continue it (with the same file) or discard it, even after a reload.
export const unfinishedRun = authedQueryV({
  args: {},
  handler: async (ctx) => {
    const run = (await runsOf(ctx, ctx.userId)).find(isUnfinished);
    return run ? runSummary(ctx, run) : null;
  },
});

// Give up on an unfinished run: what it imported stays; it can't be
// continued, and a new import needs the usual confirmation.
async function discard(ctx: MutationCtx, run: Doc<"migrationRuns">) {
  if (isUnfinished(run)) {
    await ctx.db.patch(run._id, { discardedAt: Date.now() });
  }
}

export const discardRun = authedMutationV({
  args: { runId: v.id("migrationRuns") },
  handler: async (ctx, { runId }) =>
    discard(ctx, requireOwner(ctx.userId, await ctx.db.get(runId))),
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
const targetArgs = {
  userId: v.optional(v.string()),
  email: v.optional(v.string()),
};

export const startForUser = internalMutation({
  args: { ...targetArgs, ...startArgs },
  handler: async (ctx, { userId, email, ...data }) => {
    const resolved = await resolveUser(ctx, { userId, email });
    return { userId: resolved, ...(await applyStart(ctx, resolved, data)) };
  },
});

// CLI resume: the run must belong to the account the operator names, and the
// file must be the one the run started with.
export const resumeForUser = internalMutation({
  args: {
    ...targetArgs,
    runId: v.id("migrationRuns"),
    payloadHash: v.string(),
    chunkCount: v.number(),
  },
  handler: async (ctx, { userId, email, runId, payloadHash, chunkCount }) => {
    const owner = await resolveUser(ctx, { userId, email });
    const run = requireOwner(owner, await ctx.db.get(runId));
    if (run.payloadHash !== payloadHash) {
      throw appError(
        ERROR_CODES.INVALID_INPUT,
        "This isn't the same v1 file as the import you're continuing. Use the original file, or discard that import.",
      );
    }
    if (run.chunkCount !== chunkCount) {
      throw batchCountError(run.chunkCount, chunkCount);
    }
    if (run.discardedAt !== undefined) {
      throw appError(
        ERROR_CODES.INVALID_INPUT,
        "This import was discarded and can't be continued.",
      );
    }
    return runSummary(ctx, run);
  },
});

// CLI: discard an unfinished run of the named account.
export const discardForUser = internalMutation({
  args: { ...targetArgs, runId: v.id("migrationRuns") },
  handler: async (ctx, { userId, email, runId }) => {
    const owner = await resolveUser(ctx, { userId, email });
    await discard(ctx, requireOwner(owner, await ctx.db.get(runId)));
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
