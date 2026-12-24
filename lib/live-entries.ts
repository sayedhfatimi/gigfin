// Helpers for live-logged entries: a shift started with one tap and not yet
// ended, or an odometer reading with a start but no end.

export const isOpenShift = (row: { endMinutes?: number }) =>
  row.endMinutes === undefined;

export const isOpenReading = (row: { endReading?: number }) =>
  row.endReading === undefined;

type ShiftStart = { date: string; startMinutes: number };

const MINUTES_PER_DAY = 1440;

// The shift's start as a local instant (shifts store the local calendar date
// and local minutes from midnight).
function startedAt({ date, startMinutes }: ShiftStart): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(
    y,
    m - 1,
    d,
    Math.floor(startMinutes / 60),
    startMinutes % 60,
  );
}

function rawElapsed(shift: ShiftStart, now: Date): number {
  return Math.floor((now.getTime() - startedAt(shift).getTime()) / 60_000);
}

// Minutes since the shift started, counted from its date and start time, so a
// shift that crosses midnight keeps counting (R3-05).
export function shiftElapsedMinutes(shift: ShiftStart, now: Date): number {
  return Math.max(0, rawElapsed(shift, now));
}

// Whether "End shift" can end it at the current time. The backend stores only
// an end time of day and wraps past midnight, so it can record at most a day.
// A shift that started a day or more ago (so not from today or yesterday, or
// from yesterday but already 24 h long), or one dated in the future, would be
// stored with a wrong duration: ask for its end time instead.
export function shiftEndMode(shift: ShiftStart, now: Date): "now" | "ask" {
  const elapsed = rawElapsed(shift, now);
  return elapsed >= 0 && elapsed < MINUTES_PER_DAY ? "now" : "ask";
}
