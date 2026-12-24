/**
 * Self-employment tax ESTIMATOR. Transparent, jurisdiction-configurable, and
 * computed entirely locally (air-gap safe). These are simplified estimates —
 * not tax advice and not a substitute for filing.
 *
 * Rates are kept per tax year (UK: rest-of-UK rates, tax years named by the
 * year they start in, 2026 = 2026/27; US: single filer, Schedule C, calendar
 * years). A year with no table uses the nearest one and says so in `notes`
 * ("Rates as of …"). Every figure is from an HMRC or IRS publication; the
 * sources are listed beside each table. Add a year by adding a table entry.
 *
 * All money is integer minor units (pence/cents). Tax-year thresholds are written
 * in major units for readability and converted internally.
 */

import {
  NON_DEDUCTIBLE_EXPENSE_TYPES,
  VEHICLE_COST_EXPENSE_TYPES,
} from "@/convex/lib/constants";
import { taxYearLabel } from "./dates";

export { taxYearLabel };

export type TaxJurisdiction = "UK" | "US";

export interface TaxEstimate {
  jurisdiction: TaxJurisdiction;
  /** the tax year asked for, e.g. "2026/27" (UK) or "2026" (US) */
  taxYear: string;
  /** the tax year whose rates were used (differs when no table exists) */
  ratesTaxYear: string;
  taxableProfitMinor: number;
  incomeTaxMinor: number;
  secondaryLabel: string;
  secondaryTaxMinor: number;
  /** US 0.9% Additional Medicare tax on SE income over $200,000; 0 for UK */
  additionalMedicareMinor: number;
  /** US qualified business income deduction applied; 0 for UK */
  qbiDeductionMinor: number;
  totalTaxMinor: number;
  takeHomeMinor: number;
  /** total tax as a fraction (0–1) of taxable profit */
  effectiveRate: number;
  /** caveats to show with the estimate (rates fallback, omitted parts) */
  notes: string[];
}

const toMinor = (major: number) => Math.round(major * 100);

interface Band {
  width: number;
  rate: number;
}

// Progressive tax over successive bands (last band width = Infinity).
function progressive(amount: number, bands: Band[]): number {
  let remaining = Math.max(0, amount);
  let tax = 0;
  for (const band of bands) {
    if (remaining <= 0) break;
    const slice = Math.min(remaining, band.width);
    tax += slice * band.rate;
    remaining -= slice;
  }
  return tax;
}

// The table for `year`, or the nearest one with a note saying which was used.
function pickRates<T>(
  jurisdiction: TaxJurisdiction,
  table: Record<number, T>,
  year: number | undefined,
): { rates: T; ratesYear: number; year: number; notes: string[] } {
  const years = Object.keys(table)
    .map(Number)
    .sort((a, b) => a - b);
  const latest = years[years.length - 1];
  const wanted = year ?? latest;
  if (table[wanted]) {
    return { rates: table[wanted], ratesYear: wanted, year: wanted, notes: [] };
  }
  const ratesYear = wanted > latest ? latest : years[0];
  const asked = taxYearLabel(jurisdiction, wanted);
  const used = taxYearLabel(jurisdiction, ratesYear);
  const note =
    wanted > latest
      ? `Rates as of ${used}: GigFin has no ${asked} rates yet.`
      : `Rates as of ${used}: GigFin has no ${asked} rates.`;
  return { rates: table[ratesYear], ratesYear, year: wanted, notes: [note] };
}

// --- UK (rest-of-UK rates), keyed by the year the tax year starts in ---
interface UkRates {
  personalAllowance: number;
  taperThreshold: number;
  // applied to taxable income after the (tapered) personal allowance
  incomeBands: Band[];
  // Class 4 NIC on profit above the lower profits limit
  nicLowerProfitsLimit: number;
  nicBands: Band[];
  // simplified expenses flat rate for cars and goods vehicles, pence a mile
  mileageTiers: { uptoMiles: number; ratePence: number }[];
  // Class 2 NIC, not modelled: noted when profit is over the Class 2 lower
  // profits threshold, up to which it was treated as paid (2023/24 only; no
  // longer payable from 2024/25)
  class2?: { weeklyPounds: number; lowerProfitsThreshold: number };
}

// Bands: basic rate on the first £37,700 of taxable income, higher rate up to
// £125,140, additional rate above (HMRC: £37,701–£125,140 after allowances), so
// the higher band is 87,440 wide whatever the tapered allowance is.
const UK_INCOME_BANDS: Band[] = [
  { width: 37700, rate: 0.2 },
  { width: 87440, rate: 0.4 },
  { width: Number.POSITIVE_INFINITY, rate: 0.45 },
];
const ukNic = (mainRate: number): Band[] => [
  { width: 50270 - 12570, rate: mainRate },
  { width: Number.POSITIVE_INFINITY, rate: 0.02 },
];
const ukMileage = (firstTierPence: number) => [
  { uptoMiles: 10000, ratePence: firstTierPence },
  { uptoMiles: Number.POSITIVE_INFINITY, ratePence: 25 },
];

// Sources (checked 2026-12-24):
// - Income Tax: gov.uk "Income Tax rates and allowances for current and past
//   years" — personal allowance £12,570, income limit £100,000, basic rate up
//   to £37,700, higher £37,701–£125,140, additional over £125,140, for each of
//   2023/24 to 2026/27.
// - Class 4 NIC: gov.uk "Rates and allowances: National Insurance
//   contributions" — lower profits limit £12,570, upper £50,270, main rate 9%
//   (2023/24), 6% (2024/25 to 2026/27), 2% above the upper limit; Class 2
//   £3.45 a week in 2023/24 (not modelled, noted), due only on profits over
//   the Class 2 lower profits threshold: from the £6,725 small profits
//   threshold up to it, Class 2 was treated as paid (SSCBA 1992 s11(5A),
//   inserted by SI 2022/1329). The threshold was £12,570 for 2023/24 (SI
//   2023/236 reg. 3(b), replacing £11,908 in s11(4)(a)). No longer payable
//   from 2024/25.
// - Mileage: gov.uk "Simplified expenses if you're self-employed: Vehicles" —
//   cars and goods vehicles 45p (before 6 April 2026) / 55p (2026/27) for the
//   first 10,000 miles, 25p after.
const UK_BASE = {
  personalAllowance: 12570,
  taperThreshold: 100000,
  incomeBands: UK_INCOME_BANDS,
  nicLowerProfitsLimit: 12570,
};
const UK_RATES: Record<number, UkRates> = {
  2023: {
    ...UK_BASE,
    nicBands: ukNic(0.09),
    mileageTiers: ukMileage(45),
    class2: { weeklyPounds: 3.45, lowerProfitsThreshold: 12570 },
  },
  2024: { ...UK_BASE, nicBands: ukNic(0.06), mileageTiers: ukMileage(45) },
  2025: { ...UK_BASE, nicBands: ukNic(0.06), mileageTiers: ukMileage(45) },
  2026: { ...UK_BASE, nicBands: ukNic(0.06), mileageTiers: ukMileage(55) },
};

function estimateUK(profit: number, r: UkRates) {
  const pa = Math.max(
    0,
    r.personalAllowance - Math.max(0, profit - r.taperThreshold) / 2,
  );
  const incomeTax = progressive(Math.max(0, profit - pa), r.incomeBands);
  const nic = progressive(
    Math.max(0, profit - r.nicLowerProfitsLimit),
    r.nicBands,
  );
  return {
    incomeTax,
    secondary: nic,
    secondaryLabel: "National Insurance",
    additionalMedicare: 0,
    qbiDeduction: 0,
    notes:
      r.class2 && profit > r.class2.lowerProfitsThreshold
        ? [
            `Class 2 National Insurance (£${r.class2.weeklyPounds.toFixed(2)} a week in 2023/24) is not included.`,
          ]
        : [],
  };
}

// --- US (single filer, Schedule C), keyed by calendar year ---
interface UsRates {
  standardDeduction: number;
  incomeBands: Band[];
  socialSecurityWageBase: number;
  // §199A: the full 20% deduction applies at or below this taxable income,
  // and the wage and property limit phases in over the next `qbiPhaseInRange`
  qbiThreshold: number;
  qbiPhaseInRange: number;
  // §199A(i) from 2026: at least `deduction` when QBI is at least `minQbi`
  qbiMinimum?: { deduction: number; minQbi: number };
}

// Bracket tops for a single filer → bands.
const usBands = (tops: number[]): Band[] => {
  const rates = [0.1, 0.12, 0.22, 0.24, 0.32, 0.35];
  const bands = tops.map((top, i) => ({
    width: top - (i === 0 ? 0 : tops[i - 1]),
    rate: rates[i],
  }));
  return [...bands, { width: Number.POSITIVE_INFINITY, rate: 0.37 }];
};

// Sources (checked 2026-12-24), single filer:
// - Brackets, standard deduction and §199A threshold: Rev. Proc. 2023-34
//   (2024), Rev. Proc. 2024-40 (2025, standard deduction as amended by the
//   OBBBA per Rev. Proc. 2025-32 §3.01: $15,750), Rev. Proc. 2025-32 (2026,
//   and the §199A(i) $400 / $1,000 minimum), Rev. Proc. 2026-35 (2027,
//   minimum $415 / $1,030). Phase-in range = each Rev. Proc.'s "phase-in
//   range amount" less the threshold: $50,000 (2024, 2025), $75,000 from 2026
//   (OBBBA amendment of §199A(b)(3)(B) and (d)(3)).
// - Social Security wage base: IRS Publication 15 (2027), Table 3 (2024–2026)
//   and its 2027 limit of $192,300.
const US_RATES: Record<number, UsRates> = {
  2024: {
    standardDeduction: 14600,
    incomeBands: usBands([11600, 47150, 100525, 191950, 243725, 609350]),
    socialSecurityWageBase: 168600,
    qbiThreshold: 191950,
    qbiPhaseInRange: 50000,
  },
  2025: {
    standardDeduction: 15750,
    incomeBands: usBands([11925, 48475, 103350, 197300, 250525, 626350]),
    socialSecurityWageBase: 176100,
    qbiThreshold: 197300,
    qbiPhaseInRange: 50000,
  },
  2026: {
    standardDeduction: 16100,
    incomeBands: usBands([12400, 50400, 105700, 201775, 256225, 640600]),
    socialSecurityWageBase: 184500,
    qbiThreshold: 201750,
    qbiPhaseInRange: 75000,
    qbiMinimum: { deduction: 400, minQbi: 1000 },
  },
  2027: {
    standardDeduction: 16600,
    incomeBands: usBands([12800, 52025, 109125, 208325, 264550, 661375]),
    socialSecurityWageBase: 192300,
    qbiThreshold: 208300,
    qbiPhaseInRange: 75000,
    qbiMinimum: { deduction: 415, minQbi: 1030 },
  },
};

// Statutory, not indexed. Schedule SE: 92.35% of net profit is net earnings;
// under $400 owes no SE tax; 12.4% Social Security up to the wage base plus
// 2.9% Medicare; half is deductible. Form 8959: 0.9% Additional Medicare tax on
// SE income over $200,000 (single).
const US_SE = {
  netEarningsFactor: 0.9235,
  minNetEarnings: 400,
  socialSecurityRate: 0.124,
  medicareRate: 0.029,
  additionalMedicareRate: 0.009,
  additionalMedicareThreshold: 200000,
};

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

function estimateUS(profit: number, r: UsRates) {
  const notes: string[] = [];
  const netEarnings = Math.max(0, profit) * US_SE.netEarningsFactor;
  const seIncome = netEarnings >= US_SE.minNetEarnings ? netEarnings : 0;
  const seTax =
    Math.min(seIncome, r.socialSecurityWageBase) * US_SE.socialSecurityRate +
    seIncome * US_SE.medicareRate;
  const additionalMedicare =
    Math.max(0, seIncome - US_SE.additionalMedicareThreshold) *
    US_SE.additionalMedicareRate;

  // QBI is the profit less the deductible half of SE tax. At or below the
  // threshold the deduction is 20% of it. Above, §199A(b)(3)(B) phases in the
  // W-2 wage and qualified property limit over the phase-in range; GigFin
  // can't see wages or property, so it takes both as zero, which makes the
  // 20% shrink linearly to nothing across the band (a lower bound for most
  // gig work, with no cliff). Either way it is capped at 20% of taxable income
  // before the deduction, and from 2026 the §199A(i) minimum is the floor.
  const agi = Math.max(0, profit - seTax / 2);
  const beforeQbi = Math.max(0, agi - r.standardDeduction);
  const excess = Math.max(0, beforeQbi - r.qbiThreshold);
  const phaseIn = Math.min(1, excess / r.qbiPhaseInRange);
  let qbiDeduction = Math.min(0.2 * agi * (1 - phaseIn), 0.2 * beforeQbi);
  if (r.qbiMinimum && agi >= r.qbiMinimum.minQbi) {
    qbiDeduction = Math.max(qbiDeduction, r.qbiMinimum.deduction);
  }
  if (excess > 0) {
    notes.push(
      `QBI deduction above the ${usd(r.qbiThreshold)} threshold assumes no W-2 wages or qualified property (with them it can be larger) and phases out over ${usd(r.qbiPhaseInRange)}. A specified service business, such as consulting, phases out faster.`,
    );
  }
  const taxableIncome = Math.max(0, beforeQbi - qbiDeduction);
  const incomeTax = progressive(taxableIncome, r.incomeBands);
  return {
    incomeTax,
    secondary: seTax,
    secondaryLabel: "Self-employment tax",
    additionalMedicare,
    qbiDeduction: Math.min(qbiDeduction, beforeQbi),
    notes,
  };
}

// `taxYear` is the year the tax year starts in (UK 2026 = 2026/27; US the
// calendar year). Omitted, the latest table is used.
export function estimateTax(
  jurisdiction: TaxJurisdiction,
  taxableProfitMinor: number,
  taxYear?: number,
): TaxEstimate {
  const profit = Math.max(0, taxableProfitMinor) / 100;
  let picked: { ratesYear: number; year: number; notes: string[] };
  let result: ReturnType<typeof estimateUK>;
  if (jurisdiction === "US") {
    const p = pickRates(jurisdiction, US_RATES, taxYear);
    picked = p;
    result = estimateUS(profit, p.rates);
  } else {
    const p = pickRates(jurisdiction, UK_RATES, taxYear);
    picked = p;
    result = estimateUK(profit, p.rates);
  }

  const incomeTaxMinor = toMinor(result.incomeTax);
  const secondaryTaxMinor = toMinor(result.secondary);
  const additionalMedicareMinor = toMinor(result.additionalMedicare);
  const totalTaxMinor =
    incomeTaxMinor + secondaryTaxMinor + additionalMedicareMinor;
  const safeProfit = Math.max(0, taxableProfitMinor);

  return {
    jurisdiction,
    taxYear: taxYearLabel(jurisdiction, picked.year),
    ratesTaxYear: taxYearLabel(jurisdiction, picked.ratesYear),
    taxableProfitMinor: safeProfit,
    incomeTaxMinor,
    secondaryLabel: result.secondaryLabel,
    secondaryTaxMinor,
    additionalMedicareMinor,
    qbiDeductionMinor: toMinor(result.qbiDeduction),
    totalTaxMinor,
    takeHomeMinor: safeProfit - totalTaxMinor,
    effectiveRate: safeProfit > 0 ? totalTaxMinor / safeProfit : 0,
    notes: [...picked.notes, ...result.notes],
  };
}

// Business miles on a date (the date picks the US rate in force).
export type DatedMiles = { date: string; miles: number };

// US business standard mileage rate, cents a mile, by the date it took effect.
// Sources: IRS "Standard mileage rates" (2024 67¢, 2025 70¢, 2026 72.5¢ from
// 1 January and 76¢ from 1 July, Notice 2026-10 and Announcement 2026-11).
// No 2027 rate had been published on 2026-12-24.
const US_MILEAGE: { from: string; cents: number }[] = [
  { from: "2024-01-01", cents: 67 },
  { from: "2025-01-01", cents: 70 },
  { from: "2026-01-01", cents: 72.5 },
  { from: "2026-07-01", cents: 76 },
];
const US_MILEAGE_KNOWN_THROUGH = 2026;

// Informational alternative deduction: the flat mileage rate for business
// miles in one tax year. `miles` is a total (treated as driven on the tax
// year's first day) or per-date figures. Returns minor units in the
// jurisdiction's currency, with notes when a rate had to be assumed.
export function mileageAllowance(
  jurisdiction: TaxJurisdiction,
  miles: number | readonly DatedMiles[],
  taxYear?: number,
): { allowanceMinor: number; notes: string[] } {
  if (jurisdiction === "US") {
    const year = taxYear ?? US_MILEAGE_KNOWN_THROUGH;
    const rows =
      typeof miles === "number" ? [{ date: `${year}-01-01`, miles }] : miles;
    let cents = 0;
    const unknownYears = new Set<number>();
    for (const row of rows) {
      if (row.miles <= 0) continue;
      const rate =
        [...US_MILEAGE].reverse().find((m) => m.from <= row.date) ??
        US_MILEAGE[0];
      const y = Number(row.date.slice(0, 4));
      if (y > US_MILEAGE_KNOWN_THROUGH || row.date < US_MILEAGE[0].from) {
        unknownYears.add(y);
      }
      cents += row.miles * rate.cents;
    }
    const notes = [...unknownYears]
      .sort((a, b) => a - b)
      .map((y) => {
        const later = y > US_MILEAGE_KNOWN_THROUGH;
        const used = later ? US_MILEAGE[US_MILEAGE.length - 1] : US_MILEAGE[0];
        const asOf = used.from.slice(0, 4);
        return later
          ? `Mileage rate as of ${asOf} (${used.cents}¢ a mile): GigFin has no ${y} IRS rate yet.`
          : `Mileage rate as of ${asOf} (${used.cents}¢ a mile): GigFin has no ${y} IRS rate.`;
      });
    return { allowanceMinor: Math.round(cents), notes };
  }

  const { rates, notes } = pickRates(jurisdiction, UK_RATES, taxYear);
  const total =
    typeof miles === "number"
      ? miles
      : miles.reduce((acc, m) => acc + Math.max(0, m.miles), 0);
  let remaining = Math.max(0, total);
  let prevCap = 0;
  let pence = 0;
  for (const tier of rates.mileageTiers) {
    if (remaining <= 0) break;
    const m = Math.min(remaining, tier.uptoMiles - prevCap);
    pence += m * tier.ratePence;
    remaining -= m;
    prevCap = tier.uptoMiles;
  }
  return { allowanceMinor: Math.round(pence), notes: total > 0 ? notes : [] };
}

export function mileageAllowanceMinor(
  jurisdiction: TaxJurisdiction,
  miles: number | readonly DatedMiles[],
  taxYear?: number,
): number {
  return mileageAllowance(jurisdiction, miles, taxYear).allowanceMinor;
}

export interface TaxableProfitBreakdown {
  /** all expenses for the period, including non-deductible ones */
  grossExpenseMinor: number;
  /** HMRC-disallowed expenses (e.g. fines), never claimed */
  nonDeductibleMinor: number;
  /** sum of actual vehicle running costs */
  vehicleActualMinor: number;
  /** simplified mileage allowance for the period's business miles */
  mileageAllowanceMinor: number;
  /** the period's business miles */
  businessMiles: number;
  /** caveats about the mileage rate used (e.g. a rate not yet published) */
  mileageNotes: string[];
  /** the more beneficial vehicle method, auto-selected */
  vehicleMethod: "actual" | "mileage";
  /** the vehicle figure actually applied (actual costs or mileage allowance) */
  vehicleDeductionMinor: number;
  /** deductible expenses actually used to reduce profit */
  allowableExpenseMinor: number;
  /** income minus allowable expenses, floored at zero */
  taxableProfitMinor: number;
}

const NON_DEDUCTIBLE = new Set<string>(NON_DEDUCTIBLE_EXPENSE_TYPES);
const VEHICLE_COST = new Set<string>(VEHICLE_COST_EXPENSE_TYPES);

// Turn period income + category totals + business miles into a full taxable-profit
// breakdown. Excludes non-deductible categories (fines) and auto-selects whichever
// vehicle method — actual running costs vs the mileage allowance — yields the bigger
// deduction. All money is integer minor units.
export function computeTaxableProfit(input: {
  jurisdiction: TaxJurisdiction;
  /** the year the tax year starts in (UK 2026 = 2026/27; US calendar year) */
  taxYear?: number;
  incomeMinor: number;
  byCategory: { expenseType: string; amountMinor: number }[];
  /** business miles: a total, or per date (US rates can change mid-year) */
  miles: number | readonly DatedMiles[];
}): TaxableProfitBreakdown {
  const { jurisdiction, taxYear, incomeMinor, byCategory, miles } = input;

  let grossExpenseMinor = 0;
  let nonDeductibleMinor = 0;
  let vehicleActualMinor = 0;
  for (const { expenseType, amountMinor } of byCategory) {
    grossExpenseMinor += amountMinor;
    if (NON_DEDUCTIBLE.has(expenseType)) nonDeductibleMinor += amountMinor;
    else if (VEHICLE_COST.has(expenseType)) vehicleActualMinor += amountMinor;
  }
  // Deductible expenses that are neither vehicle running costs nor disallowed
  // (e.g. phone, parking, tolls) — always claimable regardless of vehicle method.
  const otherDeductibleMinor =
    grossExpenseMinor - nonDeductibleMinor - vehicleActualMinor;

  const { allowanceMinor: mileage, notes: mileageNotes } = mileageAllowance(
    jurisdiction,
    miles,
    taxYear,
  );
  const businessMiles = Math.max(
    0,
    typeof miles === "number"
      ? miles
      : miles.reduce((acc, m) => acc + Math.max(0, m.miles), 0),
  );
  const useActual = vehicleActualMinor >= mileage;
  const vehicleDeductionMinor = useActual ? vehicleActualMinor : mileage;
  const allowableExpenseMinor = otherDeductibleMinor + vehicleDeductionMinor;

  return {
    grossExpenseMinor,
    nonDeductibleMinor,
    vehicleActualMinor,
    mileageAllowanceMinor: mileage,
    businessMiles,
    mileageNotes,
    vehicleMethod: useActual ? "actual" : "mileage",
    vehicleDeductionMinor,
    allowableExpenseMinor,
    taxableProfitMinor: Math.max(0, incomeMinor - allowableExpenseMinor),
  };
}
