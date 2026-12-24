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

// Parse a user-typed major-unit amount (e.g. "41.50") into integer minor units.
// Returns null if it isn't a finite number.
export function parseMoneyToMinor(input: string): number | null {
  const n = Number.parseFloat(input.replace(/[^0-9.-]/g, ""));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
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
