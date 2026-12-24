import { parseMoneyToMinor } from "./format";

// Client-side checks for the expense and recurring forms.

export type AmountResult =
  | { ok: true; minor: number }
  | { ok: false; message: string };

// Expense and recurring amounts are never negative: "-20" used to be stored as
// a −£20 expense, raising profit and estimated tax (R3-11). The server-side
// check is separate.
export function parseNonNegativeAmount(input: string): AmountResult {
  const minor = parseMoneyToMinor(input);
  if (minor === null) return { ok: false, message: "Enter an amount." };
  if (minor < 0) {
    return { ok: false, message: "Amounts can't be negative." };
  }
  if (minor > Number.MAX_SAFE_INTEGER) {
    return { ok: false, message: "That amount is too large." };
  }
  return { ok: true, minor };
}

// A charging/fuel vendor's unit rate in minor units. Zero or negative rates
// (including ones that round to 0) are rejected (R4-12).
export function parseUnitRate(input: string): AmountResult {
  const minor = parseMoneyToMinor(input);
  if (minor === null) return { ok: false, message: "Enter a rate." };
  if (minor <= 0) return { ok: false, message: "Enter a rate above zero." };
  return { ok: true, minor };
}

type Vendor<Id, Unit> = { _id: Id; unitRateMinor: number; unitRateUnit: Unit };

type VendorFields<Id, Unit> = {
  vendorId: Id | undefined;
  unitRateMinor: number | undefined;
  unitRateUnit: Unit | undefined;
};

// The vendor and unit-rate fields an expense should be saved with (R3-10).
// `choice` is the vendor select's value: "none" is the explicit "No vendor".
// A vendor id that isn't in `vendors` (the list hasn't loaded, or the vendor
// was deleted) is kept as it was, never silently dropped.
export function resolveExpenseVendor<Id extends string, Unit>({
  isFuel,
  choice,
  vendors,
  initial,
}: {
  isFuel: boolean;
  choice: string;
  vendors: readonly Vendor<Id, Unit>[] | undefined;
  initial?: Partial<VendorFields<Id, Unit>>;
}): VendorFields<Id, Unit> {
  const none = {
    vendorId: undefined,
    unitRateMinor: undefined,
    unitRateUnit: undefined,
  };
  if (!isFuel || choice === "none") return none;
  const keepInitial = {
    vendorId: initial?.vendorId,
    unitRateMinor: initial?.unitRateMinor,
    unitRateUnit: initial?.unitRateUnit,
  };
  const unchanged = initial?.vendorId === choice;
  // Same vendor as when it was logged: keep the rate snapshotted then.
  if (unchanged && initial?.unitRateMinor !== undefined) return keepInitial;
  const vendor = vendors?.find((v) => v._id === choice);
  if (vendor) {
    return {
      vendorId: vendor._id,
      unitRateMinor: vendor.unitRateMinor,
      unitRateUnit: vendor.unitRateUnit,
    };
  }
  return unchanged ? keepInitial : none;
}
