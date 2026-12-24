"use client";

import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { DatabaseZap } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  chunkLedger,
  type MigrationPayload,
  mapV1,
  V1_QUERIES,
  type V1Tables,
} from "@/lib/migrate-v1";

// Ledger rows per importChunk call: well inside Convex's per-mutation limits
// (R1-12), so a large v1 database imports in several transactions.
const CHUNK_ROWS = 1000;

type Totals = { income: number; expenses: number; odometers: number };

// A started run whose chunks didn't all commit: everything needed to resume.
type Interrupted = {
  data: MigrationPayload;
  runId: Id<"migrationRuns">;
  vehicles: number;
  startSkipped: number;
  imported: Totals;
  chunksDone: number;
  chunksTotal: number;
  error: string;
};

const errorMessage = (err: unknown) =>
  (err instanceof ConvexError
    ? (err.data as { message?: string } | undefined)?.message
    : err instanceof Error
      ? err.message
      : undefined) ?? "Migration failed";

const isConfirmRequired = (err: unknown) =>
  err instanceof ConvexError &&
  (err.data as { code?: string } | undefined)?.code === "CONFIRM_REQUIRED";

export function MigrateDialog() {
  const importStart = useMutation(api.migrate.importStart);
  const importChunk = useMutation(api.migrate.importChunk);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  // Data read from the file, held while the user confirms a re-run (R1-13).
  const [pending, setPending] = useState<MigrationPayload | null>(null);
  // A run that failed part-way, kept (even if the dialog is closed) so it can
  // be continued without duplicating what already went in.
  const [interrupted, setInterrupted] = useState<Interrupted | null>(null);

  async function readFile(f: File): Promise<MigrationPayload> {
    const initSqlJs = (await import("sql.js")).default;
    const SQL = await initSqlJs({ locateFile: () => "/sql-wasm.wasm" });
    const db = new SQL.Database(new Uint8Array(await f.arrayBuffer()));
    const rows = (sql: string): Record<string, unknown>[] => {
      try {
        const res = db.exec(sql);
        if (res.length === 0) return [];
        const { columns, values } = res[0];
        return values.map((row) =>
          Object.fromEntries(columns.map((c, i) => [c, row[i]])),
        );
      } catch {
        return [];
      }
    };
    const tables = Object.fromEntries(
      Object.entries(V1_QUERIES).map(([k, sql]) => [k, rows(sql)]),
    ) as V1Tables;
    db.close();
    return mapV1(tables);
  }

  // Send every chunk of a run. Chunks the server already committed are
  // no-ops that report their earlier counts, so this both runs and resumes.
  async function sendChunks(
    data: MigrationPayload,
    runId: Id<"migrationRuns">,
    vehicles: number,
    startSkipped: number,
  ) {
    const chunks = chunkLedger(data, { maxRows: CHUNK_ROWS });
    const imported: Totals = { income: 0, expenses: 0, odometers: 0 };
    let skipped = startSkipped + data.dropped;
    for (const [index, chunk] of chunks.entries()) {
      setProgress(`Importing… ${index + 1} of ${chunks.length}`);
      try {
        const res = await importChunk({ runId, index, ...chunk });
        imported.income += res.income;
        imported.expenses += res.expenses;
        imported.odometers += res.odometers;
        skipped += res.skipped;
      } catch (err) {
        setInterrupted({
          data,
          runId,
          vehicles,
          startSkipped,
          imported,
          chunksDone: index,
          chunksTotal: chunks.length,
          error: errorMessage(err),
        });
        toast.error("The import stopped part-way. You can continue it.");
        return;
      }
    }
    setInterrupted(null);
    toast.success(
      `Imported ${imported.income} income, ${imported.expenses} expenses, ${imported.odometers} mileage, ${vehicles} vehicles.` +
        (skipped > 0 ? ` Skipped ${skipped} invalid rows.` : ""),
    );
    setOpen(false);
    setFile(null);
  }

  async function migrate(data: MigrationPayload, confirm: boolean) {
    setBusy(true);
    try {
      const start = await importStart({
        vehicles: data.vehicles,
        charging: data.charging,
        confirm,
      });
      await sendChunks(data, start.runId, start.vehicles, start.skipped);
    } catch (err) {
      if (!confirm && isConfirmRequired(err)) {
        setPending(data);
        return;
      }
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  async function onContinue() {
    if (!interrupted) return;
    const { data, runId, vehicles, startSkipped } = interrupted;
    setBusy(true);
    try {
      await sendChunks(data, runId, vehicles, startSkipped);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  async function onMigrate() {
    if (!file) {
      toast.error("Choose your v1 db.sqlite file.");
      return;
    }
    let data: MigrationPayload;
    try {
      data = await readFile(file);
    } catch {
      toast.error("Couldn't read that file as a GigFin v1 database.");
      return;
    }
    if (
      data.income.length + data.expenses.length + data.vehicles.length ===
      0
    ) {
      toast.error("No GigFin v1 data found in that file.");
      return;
    }
    await migrate(data, false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setFile(null);
      }}
    >
      <DialogTrigger
        render={
          <Button variant="outline" size="sm">
            <DatabaseZap className="size-4" />
            Migrate from GigFin v1
          </Button>
        }
      />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Migrate from GigFin v1</DialogTitle>
          <DialogDescription>
            Upload your old <code>db.sqlite</code>. Income, expenses, mileage,
            vehicles and charging vendors are imported into this account. The
            file is read locally in your browser — nothing is uploaded anywhere.
            Accounts and preferences don&apos;t carry over.
          </DialogDescription>
        </DialogHeader>
        {interrupted ? (
          <div
            role="alert"
            className="space-y-1 rounded-md border border-destructive/40 p-3 text-sm"
          >
            <p className="font-medium">The import stopped part-way.</p>
            <p className="text-muted-foreground">
              Imported so far: {interrupted.vehicles} vehicles,{" "}
              {interrupted.imported.income} income,{" "}
              {interrupted.imported.expenses} expenses and{" "}
              {interrupted.imported.odometers} mileage entries (
              {interrupted.chunksDone} of {interrupted.chunksTotal} batches).
              Continue import to send the rest; nothing already imported is
              added twice.
            </p>
            <p className="text-muted-foreground">Error: {interrupted.error}</p>
          </div>
        ) : null}
        <div className="space-y-2">
          <Label htmlFor="v1-file">v1 database file</Label>
          <input
            id="v1-file"
            type="file"
            accept=".sqlite,.db,application/x-sqlite3,application/vnd.sqlite3"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full text-muted-foreground text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-secondary file:px-3 file:py-1.5 file:font-medium file:text-secondary-foreground file:text-sm"
          />
        </div>
        <DialogFooter>
          {interrupted ? (
            <Button onClick={onContinue} disabled={busy}>
              {busy ? (progress ?? "Migrating…") : "Continue import"}
            </Button>
          ) : (
            <Button onClick={onMigrate} disabled={busy || !file}>
              {busy ? (progress ?? "Migrating…") : "Migrate"}
            </Button>
          )}
        </DialogFooter>
        <ConfirmDialog
          open={pending !== null}
          onOpenChange={(o) => {
            if (!o) setPending(null);
          }}
          title="Import into an account that already has data?"
          description="This account already has income, expenses, mileage or shifts. Importing adds your v1 data again, so anything you migrated before will be duplicated."
          confirmLabel="Import anyway"
          onConfirm={async () => {
            if (pending) await migrate(pending, true);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
