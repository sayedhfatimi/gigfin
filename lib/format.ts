// Display helpers. Money is stored as integer minor units everywhere; convert
// only at these boundaries.

export function formatMoney(
  minor: number,
  currency = "GBP",
  locale = "en-GB",
): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
  }).format(minor / 100);
}

// Accepted number shapes once the sign, symbol and spaces are gone. A lone dot is the
// decimal point, however many digits follow ("1.459" a litre, rounded to minor
// units). A comma is a decimal point only when it is the single comma and 1–2
// digits follow it ("12,50"); dots are thousands separators only before such a
// comma ("1.234,56"). Commas in valid groups of three are thousands separators
// ("1,234", "1,234.56"). Any other comma use is ambiguous and rejected
// ("1,2,3", "12,3456", and "0,245", since a group can't start with 0).
const PLAIN = /^(\d+\.?\d*|\.\d+)$/;
const COMMA_DECIMAL = /^\d*,\d{1,2}$/;
const DOT_GROUPS_COMMA_DECIMAL = /^[1-9]\d{0,2}(\.\d{3})+,\d{1,2}$/;
const COMMA_GROUPS = /^[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/;

// The whole input once spaces are gone: an optional "+" or "-" and currency
// symbol (either order) before the number, or the symbol after it. Anything
// else ("24.5p", "(12.50)", "1e3", "EUR 12", a Unicode minus) doesn't match and
// is rejected. No part can match the same text two ways, so matching is linear
// even on hostile input (a CSV cell of 100,000 spaces).
const SHAPE = /^([+-]?)([£$€]?)([+-]?)([\d.,]+)([£$€]?)$/;

// Parse a user-typed major-unit amount (e.g. "41.50", "12,50", "£1,234.56")
// into integer minor units. Returns null for anything that isn't a number or
// whose separators are ambiguous (e.g. "1,2,3"), rather than guessing.
export function parseMoneyToMinor(input: string): number | null {
  const m = SHAPE.exec(input.replace(/\s/g, ""));
  if (!m) return null;
  const [, signBefore, symbolBefore, signAfter, s, symbolAfter] = m;
  if (signBefore && signAfter) return null;
  if (symbolBefore && symbolAfter) return null;
  const negative = signBefore === "-" || signAfter === "-";
  let normalised: string;
  if (PLAIN.test(s)) normalised = s;
  else if (COMMA_DECIMAL.test(s)) normalised = s.replace(",", ".");
  else if (DOT_GROUPS_COMMA_DECIMAL.test(s))
    normalised = s.replace(/\./g, "").replace(",", ".");
  else if (COMMA_GROUPS.test(s)) normalised = s.replace(/,/g, "");
  else return null;
  return toMinorHalfAwayFromZero(normalised, negative);
}

// Round a plain decimal string ("12.345") to minor units from its digits, half
// away from zero, so exact half-pennies ("0.285") never misround through
// binary floating point.
function toMinorHalfAwayFromZero(decimal: string, negative: boolean): number {
  const [whole, frac = ""] = decimal.split(".");
  const digits = `${frac}000`;
  let minor = Number(whole || "0") * 100 + Number(digits.slice(0, 2));
  if (Number(digits[2]) >= 5) minor += 1;
  return negative && minor !== 0 ? -minor : minor;
}

// An ISO calendar date is a day, not an instant: build it at UTC midnight and
// format it in UTC, so every viewer sees the stored day whatever their zone.
export function formatDate(iso: string, locale = "en-GB"): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

// The user's *local* calendar date (YYYY-MM-DD). Used for "today" boundaries
// (budgets/goals), timeframe defaults, and the default date on log forms — all
// of which must agree with the local-calendar dates entries are stored against.
// (Previously returned the UTC date, which was off by a day for non-UTC users
// near midnight and inconsistent with the live-logging path.)
export function todayISO(): string {
  return localDateISO();
}

// Local-calendar date + minutes-from-midnight, for live "now" logging (matches
// the local-time convention shifts/odometers store).
export function localDateISO(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function localNowMinutes(): number {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

// "fuel_charging" -> "Fuel charging"
export function titleCase(value: string): string {
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

// "HH:MM" -> minutes from midnight, or null if malformed.
export function timeToMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export function minutesToTime(total: number): string {
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function formatDuration(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
