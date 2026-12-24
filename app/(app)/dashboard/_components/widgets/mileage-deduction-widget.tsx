"use client";

import { inRange, taxYearLabel, taxYearOf, taxYearRange } from "@/lib/dates";
import { categoryDistribution } from "@/lib/expenses-agg";
import { formatMoney, todayISO } from "@/lib/format";
import { distanceOf, toMiles } from "@/lib/odometer";
import { computeTaxableProfit } from "@/lib/tax";
import { WidgetCard } from "../widget-card";
import type { WidgetProps } from "../widget-types";

// HMRC/IRS mileage allowance for the current tax year (UK 6 April–5 April, US
// calendar year). Fixed (tax year). Shows whether the mileage method actually
// beats the user's actual vehicle costs.
export function MileageDeductionWidget({ data }: WidgetProps) {
  const taxYear = taxYearOf(data.jurisdiction, todayISO());
  const range = taxYearRange(data.jurisdiction, taxYear);
  const inYear = (r: { date: string }) => inRange(r.date, range);
  const incomeMinor = data.income
    .filter(inYear)
    .reduce((acc, r) => acc + r.amountMinor, 0);
  const breakdown = computeTaxableProfit({
    jurisdiction: data.jurisdiction,
    taxYear,
    incomeMinor,
    byCategory: categoryDistribution(data.expenses.filter(inYear)),
    miles: data.odometers.filter(inYear).map((o) => ({
      date: o.date,
      miles: toMiles(distanceOf(o), data.odometerUnit),
    })),
  });

  return (
    <WidgetCard
      title="Mileage deduction"
      caption={`${data.jurisdiction} allowance · ${taxYearLabel(data.jurisdiction, taxYear)}`}
    >
      <p className="font-semibold text-3xl tabular-nums">
        {formatMoney(breakdown.mileageAllowanceMinor, data.currency)}
      </p>
      <p className="mt-1 text-muted-foreground text-sm tabular-nums">
        on {Math.round(breakdown.businessMiles).toLocaleString()} mi —{" "}
        {breakdown.vehicleMethod === "mileage"
          ? "applied (beats actual vehicle costs)"
          : `not applied; actual vehicle costs ${formatMoney(breakdown.vehicleActualMinor, data.currency)} more beneficial`}
      </p>
      {breakdown.mileageNotes.map((note) => (
        <p key={note} className="mt-1 text-muted-foreground text-xs">
          {note}
        </p>
      ))}
    </WidgetCard>
  );
}
