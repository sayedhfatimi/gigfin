"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatMoney } from "@/lib/format";
import {
  computeTaxableProfit,
  type DatedMiles,
  estimateTax,
  type TaxJurisdiction,
} from "@/lib/tax";

function Row({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className={strong ? "font-medium" : "text-muted-foreground"}>
        {label}
      </span>
      <span className={`tabular-nums ${strong ? "font-semibold" : ""}`}>
        {value}
      </span>
    </div>
  );
}

// `taxYear` is the year the tax year starts in (UK 2026 = 2026/27; US the
// calendar year); the figures passed in must cover that tax year.
export function TaxCard({
  jurisdiction,
  currency,
  taxYear,
  incomeMinor,
  byCategory,
  miles,
}: {
  jurisdiction: TaxJurisdiction;
  currency: string;
  taxYear: number;
  incomeMinor: number;
  byCategory: { expenseType: string; amountMinor: number }[];
  miles: readonly DatedMiles[];
}) {
  const breakdown = computeTaxableProfit({
    jurisdiction,
    taxYear,
    incomeMinor,
    byCategory,
    miles,
  });
  const est = estimateTax(jurisdiction, breakdown.taxableProfitMinor, taxYear);
  const notes = [...new Set([...est.notes, ...breakdown.mileageNotes])];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Tax estimate</CardTitle>
        <CardDescription>
          {jurisdiction} · {est.taxYear} · on{" "}
          {formatMoney(breakdown.taxableProfitMinor, currency)} taxable profit
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <Row
          label="Income tax"
          value={formatMoney(est.incomeTaxMinor, currency)}
        />
        <Row
          label={est.secondaryLabel}
          value={formatMoney(est.secondaryTaxMinor, currency)}
        />
        {est.additionalMedicareMinor > 0 && (
          <Row
            label="Additional Medicare tax"
            value={formatMoney(est.additionalMedicareMinor, currency)}
          />
        )}
        <div className="my-2 border-t" />
        <Row
          strong
          label="Estimated tax"
          value={formatMoney(est.totalTaxMinor, currency)}
        />
        <Row
          label={`Effective rate · take-home ${formatMoney(est.takeHomeMinor, currency)}`}
          value={`${(est.effectiveRate * 100).toFixed(1)}%`}
        />
        {breakdown.nonDeductibleMinor > 0 && (
          <Row
            label="Non-deductible (incl. fines)"
            value={`excluded ${formatMoney(breakdown.nonDeductibleMinor, currency)}`}
          />
        )}
        {est.qbiDeductionMinor > 0 && (
          <p className="pt-2 text-muted-foreground text-xs">
            Includes a {formatMoney(est.qbiDeductionMinor, currency)} qualified
            business income (QBI) deduction.
          </p>
        )}
        {breakdown.mileageAllowanceMinor > 0 && (
          <p className="pt-2 text-muted-foreground text-xs">
            Mileage allowance on{" "}
            {Math.round(breakdown.businessMiles).toLocaleString()} mi:{" "}
            {formatMoney(breakdown.mileageAllowanceMinor, currency)} —{" "}
            {breakdown.vehicleMethod === "mileage"
              ? "applied in place of actual vehicle costs."
              : "not applied; actual vehicle costs are more beneficial."}
          </p>
        )}
        {notes.map((note) => (
          <p key={note} className="text-muted-foreground text-xs">
            {note}
          </p>
        ))}
        <p className="text-muted-foreground text-xs">
          Simplified estimate — not tax advice.
        </p>
      </CardContent>
    </Card>
  );
}
