"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Printer } from "lucide-react";
import { useState } from "react";
import { SelectField } from "@/components/select-field";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import { taxYearLabel, taxYearOf } from "@/lib/dates";
import {
  formatDate,
  formatDuration,
  formatMoney,
  titleCase,
  todayISO,
} from "@/lib/format";
import { type DistanceUnit, toMiles } from "@/lib/odometer";
import {
  computeTaxableProfit,
  estimateTax,
  type TaxJurisdiction,
} from "@/lib/tax";

export default function ReportsPage() {
  const profile = useQuery(api.profiles.getMine);
  const currency = profile?.currency ?? "GBP";
  const jurisdiction = (profile?.taxJurisdiction ?? "UK") as TaxJurisdiction;
  const odometerUnit = (profile?.odometerUnit ?? "km") as DistanceUnit;

  // Years are tax years named by the year they start in: UK 6 April–5 April
  // (2026 = 2026/27), US the calendar year. Until the user picks one, the
  // current tax year for their jurisdiction.
  const currentTaxYear = taxYearOf(jurisdiction, todayISO());
  const [picked, setPicked] = useState<string | null>(null);
  const year = picked ?? String(currentTaxYear);
  // Wait for the profile: its jurisdiction decides the window.
  const summary = useQuery(
    api.dashboard.summary,
    profile === undefined ? "skip" : { year: Number(year), jurisdiction },
  );

  const yearOptions = Array.from({ length: 5 }, (_, i) => {
    const y = currentTaxYear - i;
    return { value: String(y), label: taxYearLabel(jurisdiction, y) };
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div>
          <h1 className="font-semibold text-2xl tracking-tight">Reports</h1>
          <p className="text-muted-foreground text-sm">
            Tax-year summary — print or save as PDF.
          </p>
        </div>
        <div className="flex items-end gap-2">
          {/* The jurisdiction decides what the years mean, so wait for it. */}
          {profile === undefined ? (
            <Skeleton className="h-9 w-28" />
          ) : (
            <SelectField
              className="w-28"
              value={year}
              onValueChange={setPicked}
              options={yearOptions}
            />
          )}
          <Button onClick={() => window.print()}>
            <Printer className="size-4" />
            Print / PDF
          </Button>
        </div>
      </div>

      {summary === undefined ? (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
          <Skeleton className="h-56" />
          <div className="grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-40" />
            <Skeleton className="h-40" />
          </div>
        </div>
      ) : (
        <ReportBody
          year={Number(year)}
          currency={currency}
          jurisdiction={jurisdiction}
          odometerUnit={odometerUnit}
          summary={summary}
        />
      )}
    </div>
  );
}

type Summary = FunctionReturnType<typeof api.dashboard.summary>;

function ReportBody({
  year,
  currency,
  jurisdiction,
  odometerUnit,
  summary,
}: {
  year: number;
  currency: string;
  jurisdiction: TaxJurisdiction;
  odometerUnit: DistanceUnit;
  summary: Summary;
}) {
  // Miles per month, dated so a mid-year US rate change is priced right.
  const miles = summary.byMonth.map((m) => ({
    date: `${m.year}-${String(m.month).padStart(2, "0")}-01`,
    miles: toMiles(m.distance, odometerUnit),
  }));
  const breakdown = computeTaxableProfit({
    jurisdiction,
    taxYear: year,
    incomeMinor: summary.yearIncomeMinor,
    byCategory: summary.byCategory,
    miles,
  });
  const tax = estimateTax(jurisdiction, breakdown.taxableProfitMinor, year);
  const notes = [...new Set([...tax.notes, ...breakdown.mileageNotes])];
  const hours = summary.yearMinutes / 60;
  const milesLabel = `${Math.round(breakdown.businessMiles).toLocaleString()} mi`;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-semibold text-xl">
          Tax-year report · {tax.taxYear}
        </h2>
        <p className="text-muted-foreground text-sm">
          {jurisdiction} · {formatDate(summary.start)} –{" "}
          {formatDate(summary.end)}. Estimate, not tax advice.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Stat
          label="Total income"
          value={formatMoney(summary.yearIncomeMinor, currency)}
        />
        <Stat
          label="Allowable expenses"
          value={formatMoney(breakdown.allowableExpenseMinor, currency)}
        />
        <Stat
          label="Taxable profit"
          value={formatMoney(breakdown.taxableProfitMinor, currency)}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Estimated tax ({tax.taxYear})</CardTitle>
          <CardDescription>
            On {formatMoney(breakdown.taxableProfitMinor, currency)} taxable
            profit
          </CardDescription>
        </CardHeader>
        <CardContent>
          <table className="w-full text-sm">
            <tbody>
              <ReportRow
                label="Income tax"
                value={formatMoney(tax.incomeTaxMinor, currency)}
              />
              <ReportRow
                label={tax.secondaryLabel}
                value={formatMoney(tax.secondaryTaxMinor, currency)}
              />
              {tax.additionalMedicareMinor > 0 && (
                <ReportRow
                  label="Additional Medicare tax"
                  value={formatMoney(tax.additionalMedicareMinor, currency)}
                />
              )}
              <ReportRow
                strong
                label="Total estimated tax"
                value={formatMoney(tax.totalTaxMinor, currency)}
              />
              <ReportRow
                label="Take-home after tax"
                value={formatMoney(tax.takeHomeMinor, currency)}
              />
              <ReportRow
                label="Effective tax rate"
                value={`${(tax.effectiveRate * 100).toFixed(1)}%`}
              />
              {tax.qbiDeductionMinor > 0 && (
                <ReportRow
                  label="QBI deduction (applied before income tax)"
                  value={formatMoney(tax.qbiDeductionMinor, currency)}
                />
              )}
              {breakdown.nonDeductibleMinor > 0 && (
                <ReportRow
                  label="Non-deductible — excluded (incl. fines)"
                  value={formatMoney(breakdown.nonDeductibleMinor, currency)}
                />
              )}
              {breakdown.mileageAllowanceMinor > 0 && (
                <ReportRow
                  label={
                    breakdown.vehicleMethod === "mileage"
                      ? `Mileage allowance (${milesLabel}) · applied in place of actual vehicle costs (${formatMoney(breakdown.vehicleActualMinor, currency)})`
                      : `Mileage allowance (${milesLabel}) · not applied — actual vehicle costs (${formatMoney(breakdown.vehicleActualMinor, currency)}) more beneficial`
                  }
                  value={formatMoney(breakdown.mileageAllowanceMinor, currency)}
                />
              )}
              {hours > 0 && (
                <ReportRow
                  label="Hours worked · effective rate"
                  value={`${formatDuration(summary.yearMinutes)} · ${formatMoney(
                    Math.round(summary.yearIncomeMinor / hours),
                    currency,
                  )}/h`}
                />
              )}
            </tbody>
          </table>
          {notes.map((note) => (
            <p key={note} className="pt-2 text-muted-foreground text-xs">
              {note}
            </p>
          ))}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <BreakdownTable
          title="Income by platform"
          currency={currency}
          empty="No income."
          rows={summary.byPlatform.map((p) => ({
            label: p.platform,
            amountMinor: p.amountMinor,
          }))}
        />
        <BreakdownTable
          title="Expenses by category"
          currency={currency}
          empty="No expenses."
          rows={summary.byCategory.map((c) => ({
            label: titleCase(c.expenseType),
            amountMinor: c.amountMinor,
          }))}
        />
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardHeader className="gap-1">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
    </Card>
  );
}

function ReportRow({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <tr className="border-b last:border-0">
      <td
        className={`py-1.5 ${strong ? "font-medium" : "text-muted-foreground"}`}
      >
        {label}
      </td>
      <td
        className={`py-1.5 text-right tabular-nums ${strong ? "font-semibold" : ""}`}
      >
        {value}
      </td>
    </tr>
  );
}

function BreakdownTable({
  title,
  rows,
  currency,
  empty,
}: {
  title: string;
  rows: { label: string; amountMinor: number }[];
  currency: string;
  empty: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">{empty}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.label}>
                  <TableCell>{r.label}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(r.amountMinor, currency)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
