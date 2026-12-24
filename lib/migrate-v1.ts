// Shared GigFin v1 (SQLite) -> v2 row mapper, used by the in-browser
// "Migrate from GigFin v1" dialog (sql.js) and the operator CLI
// (scripts/migrate-sqlite.ts, bun:sqlite), so both read the same columns,
// filter unknown enum values the same way and chunk the same way (RX-12).
// Pure TypeScript: no browser, Bun or Convex runtime APIs.
import {
  EXPENSE_TYPES,
  type ExpenseType,
  UNIT_RATE_UNITS,
  type UnitRateUnit,
  VEHICLE_TYPES,
  type VehicleType,
} from "../convex/lib/constants";

export type V1Row = Record<string, unknown>;

// The v1 queries, one per table. A missing table reads as no rows.
export const V1_QUERIES = {
  vehicles: "SELECT id, label, vehicle_type, is_default FROM vehicle_profiles",
  income: "SELECT platform, amount, date FROM income",
  expenses:
    "SELECT expense_type, amount_minor, paid_at, vehicle_profile_id, notes, unit_rate_minor, unit_rate_unit FROM expenses",
  odometers:
    "SELECT date, start_reading, end_reading, vehicle_profile_id, notes FROM odometers",
  charging:
    "SELECT label, unit_rate_minor, unit_rate_unit FROM charging_vendors",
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
  // Rows dropped here because a v1 enum value has no v2 equivalent.
  dropped: number;
};

const VEH = new Set<string>(VEHICLE_TYPES);
const EXP = new Set<string>(EXPENSE_TYPES);
const UNIT = new Set<string>(UNIT_RATE_UNITS);

const present = (v: unknown) => v !== null && v !== undefined && v !== "";
const optString = (v: unknown) => (present(v) ? String(v) : undefined);
const optNumber = (v: unknown) => (present(v) ? Number(v) : undefined);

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

  const income = tables.income.map(
    (r): MigrationIncome => ({
      platform: String(r.platform ?? ""),
      // v1 stored income as a major-unit float.
      amountMinor: Math.round((Number(r.amount) || 0) * 100),
      date: v1Date(r.date),
    }),
  );

  const expenses = keep(
    tables.expenses,
    (r) => EXP.has(String(r.expense_type)),
    (r): MigrationExpense => ({
      expenseType: String(r.expense_type) as ExpenseType,
      amountMinor: Number(r.amount_minor),
      date: v1Date(r.paid_at),
      oldVehicleId: optString(r.vehicle_profile_id),
      notes: optString(r.notes),
      unitRateMinor: optNumber(r.unit_rate_minor),
      unitRateUnit: UNIT.has(String(r.unit_rate_unit))
        ? (String(r.unit_rate_unit) as UnitRateUnit)
        : undefined,
    }),
  );

  const odometers = tables.odometers.map(
    (r): MigrationOdometer => ({
      date: v1Date(r.date),
      startReading: Number(r.start_reading),
      endReading: optNumber(r.end_reading),
      oldVehicleId: optString(r.vehicle_profile_id),
      notes: optString(r.notes),
    }),
  );

  const charging = keep(
    tables.charging,
    (r) => UNIT.has(String(r.unit_rate_unit)),
    (r): MigrationCharging => ({
      label: String(r.label ?? ""),
      unitRateMinor: Number(r.unit_rate_minor),
      unitRateUnit: String(r.unit_rate_unit) as UnitRateUnit,
    }),
  );

  return { vehicles, charging, income, expenses, odometers, dropped };
}

// Split the ledger rows into chunks that each fit one Convex mutation: at most
// `maxRows` rows and about `maxBytes` of JSON per chunk (the CLI passes each
// chunk as one command-line argument, R2-09).
export function chunkLedger(
  ledger: MigrationLedger,
  { maxRows = 1000, maxBytes = Number.POSITIVE_INFINITY } = {},
): MigrationLedger[] {
  const chunks: MigrationLedger[] = [];
  let cur: MigrationLedger = { income: [], expenses: [], odometers: [] };
  let rows = 0;
  let bytes = 0;
  const push = <K extends keyof MigrationLedger>(
    key: K,
    row: MigrationLedger[K][number],
  ) => {
    const size = JSON.stringify(row).length + 1;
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
