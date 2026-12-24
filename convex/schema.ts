import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  budgetPeriodValidator,
  expenseTypeValidator,
  goalPeriodValidator,
  goalTypeValidator,
  odometerUnitValidator,
  recurringCadenceValidator,
  taxJurisdictionValidator,
  unitRateUnitValidator,
  unitSystemValidator,
  vehicleTypeValidator,
  volumeUnitValidator,
} from "./lib/constants";

// Conventions:
// - `userId` is the Better Auth user id (string), keyed via the auth component.
// - All money is integer minor units (pence/cents).
// - All calendar dates are ISO `YYYY-MM-DD` strings.
// - Auth tables (user/session/account/twoFactor) live in the betterAuth component,
//   NOT here.
export default defineSchema({
  // App-specific user settings (auth identity is in the betterAuth component).
  profiles: defineTable({
    userId: v.string(),
    currency: v.string(), // ISO 4217, e.g. "GBP"
    unitSystem: unitSystemValidator,
    volumeUnit: volumeUnitValidator,
    odometerUnit: odometerUnitValidator,
    taxJurisdiction: taxJurisdictionValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  income: defineTable({
    userId: v.string(),
    platform: v.string(),
    amountMinor: v.number(),
    date: v.string(),
    createdAt: v.number(),
  }).index("by_user_date", ["userId", "date"]),

  expenses: defineTable({
    userId: v.string(),
    expenseType: expenseTypeValidator,
    amountMinor: v.number(),
    date: v.string(),
    vehicleId: v.optional(v.id("vehicles")),
    // Charging/fuel vendor this expense was logged against (display + the
    // unit-rate snapshot below). Optional; absent for non-fuel expenses and for
    // legacy/migrated rows (which carry the vendor name in `notes`).
    vendorId: v.optional(v.id("chargingVendors")),
    notes: v.optional(v.string()),
    unitRateMinor: v.optional(v.number()),
    unitRateUnit: v.optional(unitRateUnitValidator),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user_date", ["userId", "date"])
    .index("by_vehicle_date", ["vehicleId", "date"])
    .index("by_vendor", ["vendorId"]),

  vehicles: defineTable({
    userId: v.string(),
    label: v.string(),
    vehicleType: vehicleTypeValidator,
    isDefault: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  odometers: defineTable({
    userId: v.string(),
    date: v.string(),
    startReading: v.number(),
    endReading: v.optional(v.number()), // absent while the reading is open (live)
    vehicleId: v.optional(v.id("vehicles")),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user_date", ["userId", "date"])
    .index("by_vehicle_date", ["vehicleId", "date"]),

  chargingVendors: defineTable({
    userId: v.string(),
    label: v.string(),
    unitRateMinor: v.number(),
    unitRateUnit: unitRateUnitValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  // --- Expanded vision ---

  shifts: defineTable({
    userId: v.string(),
    date: v.string(),
    startMinutes: v.number(), // minutes from local midnight
    endMinutes: v.optional(v.number()), // absent while the shift is open (live)
    durationMin: v.optional(v.number()), // computed on end
    platform: v.optional(v.string()),
    vehicleId: v.optional(v.id("vehicles")),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user_date", ["userId", "date"])
    .index("by_vehicle", ["vehicleId"]),

  goals: defineTable({
    userId: v.string(),
    type: goalTypeValidator,
    period: goalPeriodValidator,
    targetMinor: v.number(),
    startDate: v.string(),
    endDate: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  budgets: defineTable({
    userId: v.string(),
    expenseType: v.optional(expenseTypeValidator), // absent = overall budget
    period: budgetPeriodValidator,
    limitMinor: v.number(),
    alertThresholdPct: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  recurringExpenses: defineTable({
    userId: v.string(),
    expenseType: expenseTypeValidator,
    amountMinor: v.number(),
    cadence: recurringCadenceValidator,
    nextDueDate: v.string(),
    // Day of month the schedule was created on, so month-end schedules return
    // to the 31st after a short month (R1-04). Absent on rows created before
    // anchors existed; those clamp from the previous due date as before.
    anchorDay: v.optional(v.number()),
    vehicleId: v.optional(v.id("vehicles")),
    notes: v.optional(v.string()),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_active_due", ["active", "nextDueDate"])
    .index("by_vehicle", ["vehicleId"]),

  recurringIncome: defineTable({
    userId: v.string(),
    platform: v.string(),
    amountMinor: v.number(),
    cadence: recurringCadenceValidator,
    nextDueDate: v.string(),
    anchorDay: v.optional(v.number()), // see recurringExpenses.anchorDay
    notes: v.optional(v.string()),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_active_due", ["active", "nextDueDate"]),

  receipts: defineTable({
    userId: v.string(),
    expenseId: v.optional(v.id("expenses")),
    storageId: v.id("_storage"),
    mime: v.string(),
    uploadedAt: v.number(),
  })
    .index("by_expense", ["expenseId"])
    .index("by_storage", ["storageId"]),

  // One row per upload URL a user asked for; receipts.attach consumes one to
  // accept a blob stored after it, so a user can only attach blobs uploaded
  // through their own upload URLs (R1-08).
  uploadTickets: defineTable({
    userId: v.string(),
    createdAt: v.number(),
  }).index("by_user", ["userId", "createdAt"]),

  // A v1 migration in progress (or done): the vehicle id map from its start
  // step, so ledger chunks can be sent, and re-sent, against the same run.
  migrationRuns: defineTable({
    userId: v.string(),
    vehicleIds: v.array(v.object({ oldId: v.string(), id: v.id("vehicles") })),
    payloadHash: v.string(), // SHA-256 of the whole mapped v1 file
    chunkCount: v.number(),
    committed: v.number(), // chunks committed so far
    vehicles: v.number(), // vehicles and vendors the start step imported
    charging: v.number(),
    createdAt: v.number(),
    completedAt: v.optional(v.number()), // every chunk committed
    discardedAt: v.optional(v.number()), // given up; can't be continued
  }).index("by_user", ["userId"]),

  // One row per committed chunk of a migration run, with what it imported:
  // re-sending a committed chunk (resuming after a failure) is a no-op that
  // returns these counts.
  migrationChunks: defineTable({
    runId: v.id("migrationRuns"),
    index: v.number(),
    hash: v.string(), // SHA-256 of the chunk's rows, checked on a resend
    income: v.number(),
    expenses: v.number(),
    odometers: v.number(),
    skipped: v.number(),
  }).index("by_run_index", ["runId", "index"]),

  // Per-user customizable dashboard: widget order, hidden widget ids, and the
  // selected global timeframe. One row per user (upserted). Widget ids are
  // opaque strings owned by the client-side registry.
  dashboardLayouts: defineTable({
    userId: v.string(),
    order: v.array(v.string()),
    hidden: v.array(v.string()),
    timeframe: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),
});
