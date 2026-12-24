import { localDateOf } from "./local-day";

// Helpers for live-logged entries: a shift started with one tap and not yet
// ended, or an odometer reading with a start but no end.

export const isOpenShift = (row: { endMinutes?: number }) =>
  row.endMinutes === undefined;

export const isOpenReading = (row: { endReading?: number }) =>
  row.endReading === undefined;

type ShiftStart = { date: string; startMinutes: number };

const MINUTES_PER_DAY = 1440;

const dayNumber = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
};

// Wall-clock minutes from the shift's start to `now`: whole calendar days
// times 1440, plus the difference in local time of day. This is what the
// backend will log when the shift is ended (it stores the end's local minutes
// and wraps past midnight), so across a DST change the card shows the
// duration that will be stored, not the real elapsed time.
function wallClockElapsed(shift: ShiftStart, now: Date): number {
  const days = dayNumber(localDateOf(now)) - dayNumber(shift.date);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return days * MINUTES_PER_DAY + nowMinutes - shift.startMinutes;
}

// Minutes since the shift started, counted from its date and start time, so a
// shift that crosses midnight keeps counting (R3-05).
export function shiftElapsedMinutes(shift: ShiftStart, now: Date): number {
  return Math.max(0, wallClockElapsed(shift, now));
}

// Whether "End shift" can end it at the current time. The backend stores only
// an end time of day and wraps past midnight, so it can record less than a
// day. A shift that started a day or more ago (so not from today or
// yesterday, or from yesterday but already 24 h long on the wall clock), or
// one dated in the future, would be stored with a wrong duration: ask for its
// end time instead.
export function shiftEndMode(shift: ShiftStart, now: Date): "now" | "ask" {
  const elapsed = wallClockElapsed(shift, now);
  return elapsed >= 0 && elapsed < MINUTES_PER_DAY ? "now" : "ask";
}

// What pressing "End shift" should do at `now`. The card's mode refreshes
// every 30 s, so it is decided again at the click: a shift that has just
// reached a full day would otherwise be stored as 0 minutes.
export function endShiftAt(
  shift: ShiftStart,
  now: Date,
): { mode: "now"; endMinutes: number } | { mode: "ask" } {
  if (shiftEndMode(shift, now) === "ask") return { mode: "ask" };
  return { mode: "now", endMinutes: now.getHours() * 60 + now.getMinutes() };
}
