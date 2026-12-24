"use client";

import { useConvex, useMutation } from "convex/react";
import { Download, Upload } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { MigrateDialog } from "@/components/settings/migrate-dialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { api } from "@/convex/_generated/api";
import { downloadText, toCSV } from "@/lib/csv";
import {
  type Built,
  buildExpenseRows,
  buildIncomeRows,
  buildMileageRows,
  buildShiftRows,
  formatLineList,
  type ImportResponse,
  importInChunks,
  importSummary,
} from "@/lib/csv-import";
import { userMessage } from "@/lib/errors";

const major = (minor: number) => (minor / 100).toFixed(2);

type ExportKind = "income" | "expenses" | "mileage" | "shifts";

export function DataCard() {
  // The export is fetched when a button is pressed, not held as a live
  // subscription that re-reads four whole tables on every write (R4-07).
  const convex = useConvex();
  const importIncome = useMutation(api.data.importIncome);
  const importExpenses = useMutation(api.data.importExpenses);
  const importOdometers = useMutation(api.data.importOdometers);
  const importShifts = useMutation(api.data.importShifts);
  const incomeInput = useRef<HTMLInputElement>(null);
  const expenseInput = useRef<HTMLInputElement>(null);
  const mileageInput = useRef<HTMLInputElement>(null);
  const shiftInput = useRef<HTMLInputElement>(null);
  const [exporting, setExporting] = useState<ExportKind | null>(null);
  const [importing, setImporting] = useState(false);

  async function exportCSV(kind: ExportKind) {
    setExporting(kind);
    try {
      const data = await convex.query(api.data.exportAll, {});
      if (kind === "income") {
        downloadText(
          "gigfin-income.csv",
          toCSV(
            ["date", "platform", "amount"],
            data.income.map((i) => [i.date, i.platform, major(i.amountMinor)]),
          ),
        );
      } else if (kind === "expenses") {
        downloadText(
          "gigfin-expenses.csv",
          toCSV(
            ["date", "type", "amount", "notes"],
            data.expenses.map((e) => [
              e.date,
              e.expenseType,
              major(e.amountMinor),
              e.notes ?? "",
            ]),
          ),
        );
      } else if (kind === "mileage") {
        downloadText(
          "gigfin-mileage.csv",
          toCSV(
            ["date", "start", "end", "notes"],
            data.odometers.map((o) => [
              o.date,
              o.startReading,
              o.endReading ?? "",
              o.notes ?? "",
            ]),
          ),
        );
      } else {
        downloadText(
          "gigfin-shifts.csv",
          toCSV(
            ["date", "start_min", "end_min", "platform", "notes"],
            data.shifts.map((s) => [
              s.date,
              s.startMinutes,
              s.endMinutes ?? "",
              s.platform ?? "",
              s.notes ?? "",
            ]),
          ),
        );
      }
    } catch (err) {
      toast.error(userMessage(err, "Export failed"));
    } finally {
      setExporting(null);
    }
  }

  // Read the chosen file, build rows (remembering skipped lines), send them in
  // sequential chunks, and report what happened (R4-08, R1-12).
  async function runImport<T>(
    e: ChangeEvent<HTMLInputElement>,
    input: HTMLInputElement | null,
    {
      noun,
      build,
      send,
      expected,
    }: {
      noun: string;
      build: (text: string) => Built<T>;
      send: (rows: T[]) => Promise<ImportResponse>;
      expected: string;
    },
  ) {
    const file = e.target.files?.[0];
    if (input) input.value = "";
    if (!file) return;
    setImporting(true);
    try {
      const built = build(await file.text());
      if (built.rows.length === 0) {
        toast.error(
          built.skipped.length > 0
            ? `No valid ${noun} rows (expected ${expected}). Check line${
                built.skipped.length === 1 ? "" : "s"
              } ${formatLineList(built.skipped)}.`
            : `No ${noun} rows found (expected ${expected}).`,
        );
        return;
      }
      const result = await importInChunks(built.rows, send);
      const summary = importSummary({
        noun,
        inserted: result.inserted,
        serverSkipped: result.serverSkipped,
        skippedLines: built.skipped,
        failure:
          result.failedAt === undefined
            ? undefined
            : {
                message: userMessage(result.error, "The server refused it."),
                line: built.lines[result.failedAt],
              },
      });
      if (
        summary.ok &&
        built.skipped.length === 0 &&
        result.serverSkipped === 0
      ) {
        toast.success(summary.message);
      } else if (summary.ok) {
        toast.warning(summary.message);
      } else {
        toast.error(summary.message);
      }
    } catch (err) {
      toast.error(userMessage(err, "Import failed"));
    } finally {
      setImporting(false);
    }
  }

  const onImportIncome = (e: ChangeEvent<HTMLInputElement>) =>
    runImport(e, incomeInput.current, {
      noun: "income",
      build: buildIncomeRows,
      send: (rows) => importIncome({ rows }),
      expected: "date,platform,amount",
    });

  const onImportExpenses = (e: ChangeEvent<HTMLInputElement>) =>
    runImport(e, expenseInput.current, {
      noun: "expense",
      build: buildExpenseRows,
      send: (rows) => importExpenses({ rows }),
      expected: "date,type,amount,notes with a known type",
    });

  const onImportMileage = (e: ChangeEvent<HTMLInputElement>) =>
    runImport(e, mileageInput.current, {
      noun: "mileage",
      build: buildMileageRows,
      send: (rows) => importOdometers({ rows }),
      expected: "date,start,end,notes",
    });

  const onImportShifts = (e: ChangeEvent<HTMLInputElement>) =>
    runImport(e, shiftInput.current, {
      noun: "shift",
      build: buildShiftRows,
      send: (rows) => importShifts({ rows }),
      expected: "date,start_min,end_min,platform,notes",
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Data</CardTitle>
        <CardDescription>
          Export your ledger or import income, expenses, mileage and shifts from
          CSV.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={exporting !== null}
          onClick={() => exportCSV("income")}
        >
          <Download className="size-4" />
          Export income
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={exporting !== null}
          onClick={() => exportCSV("expenses")}
        >
          <Download className="size-4" />
          Export expenses
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={importing}
          onClick={() => incomeInput.current?.click()}
        >
          <Upload className="size-4" />
          Import income
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={importing}
          onClick={() => expenseInput.current?.click()}
        >
          <Upload className="size-4" />
          Import expenses
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={exporting !== null}
          onClick={() => exportCSV("mileage")}
        >
          <Download className="size-4" />
          Export mileage
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={importing}
          onClick={() => mileageInput.current?.click()}
        >
          <Upload className="size-4" />
          Import mileage
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={exporting !== null}
          onClick={() => exportCSV("shifts")}
        >
          <Download className="size-4" />
          Export shifts
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={importing}
          onClick={() => shiftInput.current?.click()}
        >
          <Upload className="size-4" />
          Import shifts
        </Button>
        <MigrateDialog />
        <input
          ref={incomeInput}
          type="file"
          accept=".csv,text/csv"
          hidden
          onChange={onImportIncome}
        />
        <input
          ref={expenseInput}
          type="file"
          accept=".csv,text/csv"
          hidden
          onChange={onImportExpenses}
        />
        <input
          ref={mileageInput}
          type="file"
          accept=".csv,text/csv"
          hidden
          onChange={onImportMileage}
        />
        <input
          ref={shiftInput}
          type="file"
          accept=".csv,text/csv"
          hidden
          onChange={onImportShifts}
        />
      </CardContent>
    </Card>
  );
}
