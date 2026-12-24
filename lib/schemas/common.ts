import { z } from "zod";

// Shared building blocks for every input contract (R1-09). Used by the Convex
// mutation args (via the Zod function builders) and, later, the client forms.

// Years a ledger date may fall in.
export const MIN_YEAR = 1970;
export const MAX_YEAR = 2100;

// True for a real calendar date written as YYYY-MM-DD in 1970-2100 (so
// 2026-02-31, 2026-13-01 and 0001-01-01 are refused, 2024-02-29 is accepted).
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (y < MIN_YEAR || y > MAX_YEAR || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export const isoDate = z
  .string()
  .refine(
    isIsoDate,
    `Expected a real calendar date (YYYY-MM-DD) between ${MIN_YEAR} and ${MAX_YEAR}`,
  );

// Integer non-negative minor units (pence/cents).
export const minorUnits = z
  .number()
  .int("Amounts are whole minor units (pence/cents)")
  .nonnegative("Amounts can't be negative")
  .max(Number.MAX_SAFE_INTEGER);

// Active ISO 4217 codes for circulating currencies (funds, precious metals and
// test codes left out).
// biome-ignore format: a compact table reads better than 160 lines
export const CURRENCY_CODES = [
  "AED", "AFN", "ALL", "AMD", "ANG", "AOA", "ARS", "AUD", "AWG", "AZN",
  "BAM", "BBD", "BDT", "BGN", "BHD", "BIF", "BMD", "BND", "BOB", "BRL",
  "BSD", "BTN", "BWP", "BYN", "BZD", "CAD", "CDF", "CHF", "CLP", "CNY",
  "COP", "CRC", "CUC", "CUP", "CVE", "CZK", "DJF", "DKK", "DOP", "DZD",
  "EGP", "ERN", "ETB", "EUR", "FJD", "FKP", "GBP", "GEL", "GHS", "GIP",
  "GMD", "GNF", "GTQ", "GYD", "HKD", "HNL", "HTG", "HUF", "IDR", "ILS",
  "INR", "IQD", "IRR", "ISK", "JMD", "JOD", "JPY", "KES", "KGS", "KHR",
  "KMF", "KPW", "KRW", "KWD", "KYD", "KZT", "LAK", "LBP", "LKR", "LRD",
  "LSL", "LYD", "MAD", "MDL", "MGA", "MKD", "MMK", "MNT", "MOP", "MRU",
  "MUR", "MVR", "MWK", "MXN", "MYR", "MZN", "NAD", "NGN", "NIO", "NOK",
  "NPR", "NZD", "OMR", "PAB", "PEN", "PGK", "PHP", "PKR", "PLN", "PYG",
  "QAR", "RON", "RSD", "RUB", "RWF", "SAR", "SBD", "SCR", "SDG", "SEK",
  "SGD", "SHP", "SLE", "SLL", "SOS", "SRD", "SSP", "STN", "SVC", "SYP",
  "SZL", "THB", "TJS", "TMT", "TND", "TOP", "TRY", "TTD", "TWD", "TZS",
  "UAH", "UGX", "USD", "UYU", "UZS", "VED", "VES", "VND", "VUV", "WST",
  "XAF", "XCD", "XCG", "XOF", "XPF", "YER", "ZAR", "ZMW", "ZWG", "ZWL",
] as const;

const CURRENCY_SET = new Set<string>(CURRENCY_CODES);

export const currencyCode = z
  .string()
  .refine((c) => CURRENCY_SET.has(c), "Expected an ISO 4217 currency code");
