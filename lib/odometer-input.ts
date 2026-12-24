// Parsing and sanity checks for typed odometer readings (R3-02).
//
// `Number.parseFloat("45,231")` is 45, so a grouped reading used to become a
// 45 → 45,290 "trip". Readings here accept grouping separators (comma, space,
// no-break and thin spaces, apostrophe) between groups of three digits, a "."
// decimal point, or a lone comma followed by one or two digits as the decimal
// point (the same rule as money input). Anything else is rejected rather than
// truncated.

const SPACES = /[\s\u00a0\u202f']/g;
const HAS_SPACE = /[\s\u00a0\u202f']/;
const PLAIN = /^\d+(?:\.\d+)?$/;
const GROUPED = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const COMMA_DECIMAL = /^\d+,\d{1,2}$/;

export function parseOdometerReading(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  // Spaces and apostrophes only ever group digits: drop them when they sit
  // between groups of three, otherwise the reading is malformed.
  let s = trimmed;
  if (HAS_SPACE.test(s)) {
    if (!/^\d{1,3}(?:[\s\u00a0\u202f']\d{3})+(?:[.,]\d+)?$/.test(s))
      return null;
    s = s.replace(SPACES, "");
  }
  let normalised: string;
  if (PLAIN.test(s)) normalised = s;
  else if (GROUPED.test(s)) normalised = s.replace(/,/g, "");
  else if (COMMA_DECIMAL.test(s)) normalised = s.replace(",", ".");
  else return null;
  const n = Number(normalised);
  return Number.isFinite(n) ? n : null;
}

// A single trip longer than this (in the user's odometer unit) is almost
// always a typo, so the forms ask before saving it.
export const LARGE_TRIP_DISTANCE = 1000;

export type TripCheck =
  | { ok: true; large: boolean }
  | { ok: false; message: string };

export function checkTrip(start: number, end: number): TripCheck {
  if (end < start) {
    return {
      ok: false,
      message: "End reading must be greater than or equal to start reading.",
    };
  }
  return { ok: true, large: end - start > LARGE_TRIP_DISTANCE };
}
