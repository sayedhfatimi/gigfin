// Timeframe ranges over ISO `YYYY-MM-DD` date strings. All entries store
// date-only ISO strings, so ranges are inclusive string bounds and filtering is
// plain lexicographic comparison — no Date objects or timezone drift at the
// boundary. Reimplemented from gigfin-old/lib/dates.ts (which returned Date
// objects); v2 stays in ISO strings throughout.

import { todayISO } from "./format";

export type TimeframeKey =
  | "today"
  | "yesterday"
  | "weekly"
  | "monthly"
  | "yearToDate"
  | "last12Months"
  | "all";

export type TimeframeOption = {
  value: TimeframeKey;
  label: string;
  description: string;
};

export const TIMEFRAME_OPTIONS: TimeframeOption[] = [
  { value: "today", label: "Today", description: "Today's activity" },
  {
    value: "yesterday",
    label: "Yesterday",
    description: "Yesterday's activity",
  },
  { value: "weekly", label: "This week", description: "Monday to today" },
  {
    value: "monthly",
    label: "This month",
    description: "Current calendar month",
  },
  { value: "yearToDate", label: "Year to date", description: "Jan 1 to today" },
  {
    value: "last12Months",
    label: "Last 12 months",
    description: "Rolling 12 months",
  },
  { value: "all", label: "All time", description: "All recorded data" },
];

// Inclusive ISO date range. `start` <= `end`, both `YYYY-MM-DD`.
export type DateRange = { start: string; end: string };

function toUTC(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fromUTC(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDaysISO(iso: string, days: number): string {
  const d = toUTC(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUTC(d);
}

export function getTimeframeRange(
  timeframe: TimeframeKey,
  reference: string = todayISO(),
): DateRange {
  const end = reference;
  switch (timeframe) {
    case "today":
      return { start: reference, end };
    case "yesterday": {
      const y = addDaysISO(reference, -1);
      return { start: y, end: y };
    }
    case "weekly": {
      const day = toUTC(reference).getUTCDay(); // 0=Sun..6=Sat
      const offset = (day + 6) % 7; // Monday = 0
      return { start: addDaysISO(reference, -offset), end };
    }
    case "monthly":
      return { start: `${reference.slice(0, 7)}-01`, end };
    case "yearToDate":
      return { start: `${reference.slice(0, 4)}-01-01`, end };
    case "last12Months": {
      // The day after the reference, 12 months back: the window holds one
      // anniversary only (365 or 366 days), so consecutive windows never
      // overlap. Stepping from the next day also keeps 29 Feb exact.
      const d = toUTC(addDaysISO(reference, 1));
      d.setUTCMonth(d.getUTCMonth() - 12);
      return { start: fromUTC(d), end };
    }
    case "all":
      return { start: "0000-01-01", end };
  }
}

// Inclusive membership test for an ISO date in a range.
export function inRange(date: string, range: DateRange): boolean {
  return date >= range.start && date <= range.end;
}

// The label for the active timeframe (for "(this month)" style captions).
export function timeframeLabel(timeframe: TimeframeKey): string {
  return (
    TIMEFRAME_OPTIONS.find((o) => o.value === timeframe)?.label ?? "This month"
  );
}

// Tax years, named by the year they start in. UK: 6 April to 5 April, so 2026
// is "2026/27" (6 Apr 2026 – 5 Apr 2027). US: the calendar year. Lives here,
// not in lib/tax.ts, because the Convex reports query bounds its reads with it.
export type TaxYearJurisdiction = "UK" | "US";

export function taxYearOf(jurisdiction: TaxYearJurisdiction, iso: string) {
  const year = Number(iso.slice(0, 4));
  if (jurisdiction === "US") return year;
  return iso.slice(5) >= "04-06" ? year : year - 1;
}

export function taxYearRange(
  jurisdiction: TaxYearJurisdiction,
  year: number,
): DateRange {
  if (jurisdiction === "US")
    return { start: `${year}-01-01`, end: `${year}-12-31` };
  return { start: `${year}-04-06`, end: `${year + 1}-04-05` };
}

export function taxYearLabel(
  jurisdiction: TaxYearJurisdiction,
  year: number,
): string {
  if (jurisdiction === "US") return String(year);
  return `${year}/${String(year + 1).slice(-2)}`;
}
