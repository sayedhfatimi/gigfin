"use client";

import { TaxCard } from "@/components/dashboard/tax-card";
import { inRange, taxYearOf, taxYearRange } from "@/lib/dates";
import { categoryDistribution } from "@/lib/expenses-agg";
import { todayISO } from "@/lib/format";
import { distanceOf, toMiles } from "@/lib/odometer";
import type { WidgetProps } from "../widget-types";

// Estimate for the current tax year (UK 6 April–5 April, US calendar year).
// Fixed (tax year). TaxCard renders its own card.
export function TaxWidget({ data }: WidgetProps) {
  const taxYear = taxYearOf(data.jurisdiction, todayISO());
  const range = taxYearRange(data.jurisdiction, taxYear);
  const inYear = (r: { date: string }) => inRange(r.date, range);
  const incomeMinor = data.income
    .filter(inYear)
    .reduce((acc, r) => acc + r.amountMinor, 0);
  const byCategory = categoryDistribution(data.expenses.filter(inYear));
  const miles = data.odometers.filter(inYear).map((o) => ({
    date: o.date,
    miles: toMiles(distanceOf(o), data.odometerUnit),
  }));

  return (
    <TaxCard
      jurisdiction={data.jurisdiction}
      currency={data.currency}
      taxYear={taxYear}
      incomeMinor={incomeMinor}
      byCategory={byCategory}
      miles={miles}
    />
  );
}
