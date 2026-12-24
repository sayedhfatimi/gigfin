// Shared GigFin v1 (SQLite) -> v2 row mapper, used by the in-browser
// "Migrate from GigFin v1" dialog (sql.js) and the operator CLI
// (scripts/migrate-sqlite.ts, bun:sqlite), so both read the same columns,
// filter unknown enum values the same way and chunk the same way (RX-12).
// Pure TypeScript: no browser, Bun or Convex runtime APIs.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import {
  EXPENSE_TYPES,
  type ExpenseType,
  UNIT_RATE_UNITS,
  type UnitRateUnit,
  VEHICLE_TYPES,
  type VehicleType,
} from "../convex/lib/constants";

export type V1Row = Record<string, unknown>;

// The v1 queries, one per table, in a fixed row order so the same file always
// maps to the same payload and the same chunks (resuming checks both by hash).
// A missing table reads as no rows.
export const V1_QUERIES = {
  vehicles:
    "SELECT id, label, vehicle_type, is_default FROM vehicle_profiles ORDER BY rowid",
  income: "SELECT platform, amount, date FROM income ORDER BY rowid",
  expenses:
    "SELECT expense_type, amount_minor, paid_at, vehicle_profile_id, notes, unit_rate_minor, unit_rate_unit FROM expenses ORDER BY rowid",
  odometers:
    "SELECT date, start_reading, end_reading, vehicle_profile_id, notes FROM odometers ORDER BY rowid",
  charging:
    "SELECT label, unit_rate_minor, unit_rate_unit FROM charging_vendors ORDER BY rowid",
} as const;

export type V1Tables = { [K in keyof typeof V1_QUERIES]: V1Row[] };

export type MigrationVehicle = {
  oldId: string;
  label: string;
  vehicleType: VehicleType;
  isDefault: boolean;
};
export type MigrationCharging = {
  label: string;
  unitRateMinor: number;
  unitRateUnit: UnitRateUnit;
};
export type MigrationIncome = {
  platform: string;
  amountMinor: number;
  date: string;
};
export type MigrationExpense = {
  expenseType: ExpenseType;
  amountMinor: number;
  date: string;
  oldVehicleId?: string;
  notes?: string;
  unitRateMinor?: number;
  unitRateUnit?: UnitRateUnit;
};
export type MigrationOdometer = {
  date: string;
  startReading: number;
  // Absent when v1 stored NULL: the reading is still open (R4-13).
  endReading?: number;
  oldVehicleId?: string;
  notes?: string;
};

export type MigrationLedger = {
  income: MigrationIncome[];
  expenses: MigrationExpense[];
  odometers: MigrationOdometer[];
};

export type MigrationPayload = MigrationLedger & {
  vehicles: MigrationVehicle[];
  charging: MigrationCharging[];
  // Rows dropped here: a v1 enum value with no v2 equivalent, or a number
  // that doesn't parse.
  dropped: number;
};

const VEH = new Set<string>(VEHICLE_TYPES);
const EXP = new Set<string>(EXPENSE_TYPES);
const UNIT = new Set<string>(UNIT_RATE_UNITS);

const present = (v: unknown) => v !== null && v !== undefined && v !== "";
const optString = (v: unknown) => (present(v) ? String(v) : undefined);
// A required number: NaN when absent or unparseable, so the row is dropped and
// counted here (JSON would turn NaN into null and fail the whole chunk).
const num = (v: unknown) => (present(v) ? Number(v) : Number.NaN);
const isNum = (v: unknown) => Number.isFinite(num(v));
// An optional number: undefined when absent or unparseable.
const optNumber = (v: unknown) => (isNum(v) ? Number(v) : undefined);

// v1 dates: ISO dates or datetimes keep their date part; a number is read as
// a Unix timestamp (seconds or milliseconds). Anything else passes through
// as-is and is refused by the server's date contract (counted as skipped).
export function v1Date(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = Math.abs(value) < 1e11 ? value * 1000 : value;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const s = String(value ?? "").trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : s;
}

export function mapV1(tables: V1Tables): MigrationPayload {
  let dropped = 0;
  const keep = <T>(
    rows: V1Row[],
    ok: (r: V1Row) => boolean,
    map: (r: V1Row) => T,
  ) =>
    rows
      .filter((r) => {
        const good = ok(r);
        if (!good) dropped++;
        return good;
      })
      .map(map);

  const vehicles = keep(
    tables.vehicles,
    (r) => VEH.has(String(r.vehicle_type)),
    (r): MigrationVehicle => ({
      oldId: String(r.id),
      label: String(r.label ?? ""),
      vehicleType: String(r.vehicle_type) as VehicleType,
      isDefault: Boolean(r.is_default),
    }),
  );

  const income = keep(
    tables.income,
    (r) => isNum(r.amount),
    (r): MigrationIncome => ({
      platform: String(r.platform ?? ""),
      // v1 stored income as a major-unit float.
      amountMinor: Math.round(num(r.amount) * 100),
      date: v1Date(r.date),
    }),
  );

  const expenses = keep(
    tables.expenses,
    (r) => EXP.has(String(r.expense_type)) && isNum(r.amount_minor),
    (r): MigrationExpense => ({
      expenseType: String(r.expense_type) as ExpenseType,
      amountMinor: num(r.amount_minor),
      date: v1Date(r.paid_at),
      oldVehicleId: optString(r.vehicle_profile_id),
      notes: optString(r.notes),
      unitRateMinor: optNumber(r.unit_rate_minor),
      unitRateUnit: UNIT.has(String(r.unit_rate_unit))
        ? (String(r.unit_rate_unit) as UnitRateUnit)
        : undefined,
    }),
  );

  const odometers = keep(
    tables.odometers,
    // A NULL end is an open reading; an unparseable one drops the row.
    (r) =>
      isNum(r.start_reading) &&
      (!present(r.end_reading) || isNum(r.end_reading)),
    (r): MigrationOdometer => ({
      date: v1Date(r.date),
      startReading: num(r.start_reading),
      endReading: optNumber(r.end_reading),
      oldVehicleId: optString(r.vehicle_profile_id),
      notes: optString(r.notes),
    }),
  );

  const charging = keep(
    tables.charging,
    (r) => UNIT.has(String(r.unit_rate_unit)) && isNum(r.unit_rate_minor),
    (r): MigrationCharging => ({
      label: String(r.label ?? ""),
      unitRateMinor: num(r.unit_rate_minor),
      unitRateUnit: String(r.unit_rate_unit) as UnitRateUnit,
    }),
  );

  return { vehicles, charging, income, expenses, odometers, dropped };
}

// The chunk limits both tools use, so the same file always splits into the
// same chunks and a run started in the app can be continued with the script,
// or the other way round. 96,000 bytes keeps each chunk well under the
// 128 KiB a single command-line argument can carry.
export const MIGRATION_CHUNK_ROWS = 1000;
export const MIGRATION_CHUNK_BYTES = 96_000;

// The migration's chunks of a payload (the one chunker both tools call).
export function migrationChunks(ledger: MigrationLedger): MigrationLedger[] {
  return chunkLedger(ledger, {
    maxRows: MIGRATION_CHUNK_ROWS,
    maxBytes: MIGRATION_CHUNK_BYTES,
  });
}

// Split the ledger rows into chunks that each fit one Convex mutation: at most
// `maxRows` rows and at most `maxBytes` of UTF-8 JSON for the rows (the CLI
// passes each chunk as one command-line argument, R2-09; the argv limit is in
// bytes, so notes in Arabic or CJK count two or three bytes a character).
export function chunkLedger(
  ledger: MigrationLedger,
  { maxRows = 1000, maxBytes = Number.POSITIVE_INFINITY } = {},
): MigrationLedger[] {
  const chunks: MigrationLedger[] = [];
  let cur: MigrationLedger = { income: [], expenses: [], odometers: [] };
  let rows = 0;
  let bytes = 0;
  const encoder = new TextEncoder();
  const push = <K extends keyof MigrationLedger>(
    key: K,
    row: MigrationLedger[K][number],
  ) => {
    const size = encoder.encode(JSON.stringify(row)).length + 1;
    if (rows > 0 && (rows >= maxRows || bytes + size > maxBytes)) {
      chunks.push(cur);
      cur = { income: [], expenses: [], odometers: [] };
      rows = 0;
      bytes = 0;
    }
    (cur[key] as MigrationLedger[K][number][]).push(row);
    rows++;
    bytes += size;
  };
  for (const r of ledger.income) push("income", r);
  for (const r of ledger.expenses) push("expenses", r);
  for (const r of ledger.odometers) push("odometers", r);
  if (rows > 0) chunks.push(cur);
  return chunks;
}

// JSON with object keys sorted at every level (undefined fields dropped), so
// the same data always serialises to the same text wherever it is hashed.
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v ?? null)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

// Hex SHA-256 of a value's canonical JSON. Pure JavaScript (@noble/hashes),
// not Web Crypto: browsers only expose crypto.subtle on HTTPS or localhost,
// and GigFin is often served over plain HTTP on a LAN. Same digest in the
// browser, the CLI and the Convex runtime.
export async function contentHash(value: unknown): Promise<string> {
  return bytesToHex(sha256(utf8ToBytes(canonicalJson(value))));
}

// The hash a migration run records for the whole file: resuming with a
// different file is refused.
export function payloadHash(payload: MigrationPayload): Promise<string> {
  const { vehicles, charging, income, expenses, odometers } = payload;
  return contentHash({ vehicles, charging, income, expenses, odometers });
}

// The hash of one chunk's rows, recorded when it commits.
export function chunkHash(chunk: {
  income: readonly unknown[];
  expenses: readonly unknown[];
  odometers: readonly unknown[];
}): Promise<string> {
  const { income, expenses, odometers } = chunk;
  return contentHash({ income, expenses, odometers });
}
