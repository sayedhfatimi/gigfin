import type { GenericId } from "convex/values";
import { isIsoDate } from "../../lib/schemas/common";
import type { MutationCtx } from "../_generated/server";
import type { RecurringCadence } from "./constants";
import {
  anchorDayOf,
  dueDates,
  firstOnOrAfter,
  INLINE_TEMPLATES,
  MATERIALIZE_BATCH,
} from "./recurring";

// The shared engine behind recurring expenses and recurring income: both
// modules pass their own table, row insert and "materialise one template"
// scheduler reference.
type Table = "recurringExpenses" | "recurringIncome";

export type Template<TN extends Table> = {
  _id: GenericId<TN>;
  userId: string;
  cadence: RecurringCadence;
  nextDueDate: string;
  anchorDay?: number;
  active: boolean;
};

export type Engine<TN extends Table, Row extends Template<TN>> = {
  table: TN;
  // Insert the ledger row for one due date.
  insert: (
    ctx: MutationCtx,
    row: Row,
    date: string,
    now: number,
  ) => Promise<unknown>;
  // Schedule the next batch for a template that still has periods due.
  scheduleOne: (
    ctx: MutationCtx,
    id: GenericId<TN>,
    today: string,
  ) => Promise<unknown>;
};

// Insert one batch of due periods per template (at most MATERIALIZE_BATCH),
// advance each schedule, and schedule a follow-up batch for any template that
// is still behind, so a long catch-up completes over several transactions
// instead of failing one (R1-10). A row with a corrupt date is skipped with a
// warning rather than throwing, so it can't fail anyone else's run (R1-03).
export async function materializeTemplates<
  TN extends Table,
  Row extends Template<TN>,
>(ctx: MutationCtx, engine: Engine<TN, Row>, rows: Row[], today: string) {
  const now = Date.now();
  for (const r of rows) {
    if (!isIsoDate(r.nextDueDate)) {
      console.warn(
        `Skipping ${engine.table} ${r._id}: invalid nextDueDate ${JSON.stringify(r.nextDueDate)}`,
      );
      continue;
    }
    const anchorDay = anchorFor(r);
    const { dates, next } = dueDates(
      r.nextDueDate,
      r.cadence,
      anchorDay,
      today,
      MATERIALIZE_BATCH,
    );
    if (dates.length === 0) continue;
    for (const date of dates) await engine.insert(ctx, r, date, now);
    // biome-ignore lint/suspicious/noExplicitAny: patch on a union of tables
    await ctx.db.patch(r._id as any, {
      nextDueDate: next,
      anchorDay,
      updatedAt: now,
    });
    if (next <= today) await engine.scheduleOne(ctx, r._id, today);
  }
}

// Materialise one template's next batch, if it is still active and due.
export async function materializeOne<
  TN extends Table,
  Row extends Template<TN>,
>(ctx: MutationCtx, engine: Engine<TN, Row>, id: GenericId<TN>, today: string) {
  const row = (await ctx.db.get(id)) as Row | null;
  if (!row || !row.active || row.nextDueDate > today) return;
  await materializeTemplates(ctx, engine, [row], today);
}

// A user's own due templates: the first few inline (so they show at once), the
// rest handed to the scheduler.
export async function materializeForUser<
  TN extends Table,
  Row extends Template<TN>,
>(ctx: MutationCtx, engine: Engine<TN, Row>, rows: Row[], today: string) {
  const due = rows.filter((r) => r.active && r.nextDueDate <= today);
  await materializeTemplates(
    ctx,
    engine,
    due.slice(0, INLINE_TEMPLATES),
    today,
  );
  for (const r of due.slice(INLINE_TEMPLATES)) {
    await engine.scheduleOne(ctx, r._id, today);
  }
}

// A template's anchor day. Templates stored before anchors existed get one from
// their current due date the first time they are materialised, paused or
// resumed (a schedule that has already drifted to the 28th stays there).
function anchorFor(r: { nextDueDate: string; anchorDay?: number }) {
  return r.anchorDay ?? anchorDayOf(r.nextDueDate);
}

// Fields for a newly added template: its anchor day comes from the first due
// date (R1-04).
export function newTemplateFields(nextDueDate: string, now: number) {
  return {
    anchorDay: anchorDayOf(nextDueDate),
    active: true,
    createdAt: now,
    updatedAt: now,
  };
}

// Pause or resume a template. Resuming a paused one skips the periods it was
// paused for: nextDueDate moves to the first due date on or after today, and
// if that is today, today's row is created at once (R3-06).
export async function setTemplateActive<
  TN extends Table,
  Row extends Template<TN>,
>(
  ctx: MutationCtx,
  engine: Engine<TN, Row>,
  row: Row,
  active: boolean,
  today: string,
) {
  const now = Date.now();
  // biome-ignore lint/suspicious/noExplicitAny: patch on a union of tables
  const id = row._id as any;
  if (!isIsoDate(row.nextDueDate)) {
    // Repair a corrupt pre-validation row: restart it from today.
    const repaired = { nextDueDate: today, anchorDay: anchorDayOf(today) };
    await ctx.db.patch(id, { active, ...repaired, updatedAt: now });
    if (active) {
      await materializeTemplates(
        ctx,
        engine,
        [{ ...row, active, ...repaired }],
        today,
      );
    }
    return;
  }
  const anchorDay = anchorFor(row);
  if (!active || row.active) {
    await ctx.db.patch(id, { active, anchorDay, updatedAt: now });
    return;
  }
  const nextDueDate = firstOnOrAfter(
    row.nextDueDate,
    row.cadence,
    anchorDay,
    today,
  );
  await ctx.db.patch(id, {
    active: true,
    nextDueDate,
    anchorDay,
    updatedAt: now,
  });
  if (nextDueDate <= today) {
    await materializeTemplates(
      ctx,
      engine,
      [{ ...row, active: true, nextDueDate, anchorDay }],
      today,
    );
  }
}
