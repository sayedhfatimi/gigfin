import { isIsoDate } from "../../lib/schemas/common";
import type { RecurringCadence } from "./constants";
import { appError, ERROR_CODES } from "./errors";

// Periods one materialisation pass inserts per template. A template with more
// periods due reschedules itself for the next batch (full catch-up, R1-10).
export const MATERIALIZE_BATCH = 60;

// Templates the daily cron hands to the scheduler per page (R1-03).
export const FANOUT_PAGE = 100;

// Templates `materializeMine` materialises inline; the rest are scheduled.
export const INLINE_TEMPLATES = 25;

// Advance an ISO date (YYYY-MM-DD) by one cadence period, in UTC calendar terms.
// Month/quarter/year steps clamp the day to the last valid day of the target
// month, so a schedule dated on the 29th-31st never overflows into the
// following month (e.g. Jan 31 + monthly -> Feb 28/29, not Mar 3).
//
// `anchorDay` is the day of month the schedule was created on (R1-04): the
// clamp is taken against it, not against the previous (possibly clamped) due
// date, so a 31st schedule runs Jan 31, Feb 28, Mar 31 rather than drifting to
// the 28th forever. Rows created before anchors existed pass no anchor and keep
// the old behaviour.
export function advance(
  dateStr: string,
  cadence: RecurringCadence,
  anchorDay?: number,
): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (cadence === "weekly") return addDays(y, m - 1, d, 7);
  if (cadence === "biweekly") return addDays(y, m - 1, d, 14);
  const day = anchorDay ?? d;
  if (cadence === "monthly") return addMonths(y, m - 1, day, 1);
  if (cadence === "quarterly") return addMonths(y, m - 1, day, 3);
  return addMonths(y, m - 1, day, 12); // yearly
}

// The day of month a schedule starting on `date` is anchored to.
export function anchorDayOf(date: string): number {
  return Number(date.slice(8, 10));
}

// The due dates from `next` up to and including `today` (at most `max`), and
// the due date after the last one listed.
export function dueDates(
  next: string,
  cadence: RecurringCadence,
  anchorDay: number | undefined,
  today: string,
  max: number,
): { dates: string[]; next: string } {
  const dates: string[] = [];
  let due = next;
  while (due <= today && dates.length < max) {
    dates.push(due);
    due = advance(due, cadence, anchorDay);
  }
  return { dates, next: due };
}

// The first due date on or after `today` (R3-06: resuming a paused template
// skips the periods it was paused for).
export function firstOnOrAfter(
  next: string,
  cadence: RecurringCadence,
  anchorDay: number | undefined,
  today: string,
): string {
  let due = next;
  for (let i = 0; due < today; i++) {
    if (i > 100_000) {
      throw appError(
        ERROR_CODES.INVALID_INPUT,
        `This schedule's next due date (${next}) is too far in the past.`,
      );
    }
    due = advance(due, cadence, anchorDay);
  }
  return due;
}

// Today's date in UTC (what the cron uses).
export function utcToday(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

const DAY_MS = 86_400_000;

// How far in the past a new template's first due date may be: a year of
// catch-up at most, so adding a template can't create thousands of rows.
export const MAX_BACKFILL_DAYS = 366;

export function assertRecentDueDate(nextDueDate: string, today: string) {
  if (
    Date.parse(today) - Date.parse(nextDueDate) >
    MAX_BACKFILL_DAYS * DAY_MS
  ) {
    throw appError(
      ERROR_CODES.INVALID_INPUT,
      "The first due date can be at most a year ago. Log older entries one by one instead.",
    );
  }
}

// The "today" a user-triggered materialisation runs against (R1-11): the
// client's local date when given, which must be a real date within one day of
// the server's UTC date (every time zone is within ±14h of UTC); otherwise UTC.
export function resolveToday(
  clientToday: string | undefined,
  now: number = Date.now(),
): string {
  const utc = utcToday(now);
  if (clientToday === undefined) return utc;
  const offset = isIsoDate(clientToday)
    ? Math.abs(Date.parse(clientToday) - Date.parse(utc))
    : Number.POSITIVE_INFINITY;
  if (offset > DAY_MS) {
    throw appError(
      ERROR_CODES.INVALID_INPUT,
      "Your device's date is more than a day away from the server's. Check its clock.",
    );
  }
  return clientToday;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function addDays(y: number, m0: number, d: number, days: number): string {
  const dt = new Date(Date.UTC(y, m0, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

// Add `months` calendar months, clamping the resulting day to the last day of
// the target month (no overflow). `m0` is a 0-based month index.
function addMonths(y: number, m0: number, d: number, months: number): string {
  const total = m0 + months;
  const ny = y + Math.floor(total / 12);
  const nm0 = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(ny, nm0 + 1, 0)).getUTCDate();
  const nd = Math.min(d, lastDay);
  return `${ny}-${pad(nm0 + 1)}-${pad(nd)}`;
}
