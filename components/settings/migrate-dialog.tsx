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

  async function run(data: MigrationPayload, confirm: boolean) {
    const start = await importStart({
      vehicles: data.vehicles,
      charging: data.charging,
      confirm,
    });
    const chunks = chunkLedger(data, { maxRows: CHUNK_ROWS });
    const total = { income: 0, expenses: 0, odometers: 0 };
    let skipped = start.skipped + data.dropped;
    for (const [i, chunk] of chunks.entries()) {
      setProgress(`Importing… ${i + 1} of ${chunks.length}`);
      const res = await importChunk({ vehicleIds: start.vehicleIds, ...chunk });
      total.income += res.income;
      total.expenses += res.expenses;
      total.odometers += res.odometers;
      skipped += res.skipped;
    }
    toast.success(
      `Imported ${total.income} income, ${total.expenses} expenses, ${total.odometers} mileage, ${start.vehicles} vehicles.` +
        (skipped > 0 ? ` Skipped ${skipped} invalid rows.` : ""),
    );
    setOpen(false);
    setFile(null);
  }

  async function migrate(data: MigrationPayload, confirm: boolean) {
    setBusy(true);
    try {
      await run(data, confirm);
    } catch (err) {
      if (!confirm && isConfirmRequired(err)) {
        setPending(data);
        return;
      }
      const message =
        err instanceof ConvexError
          ? (err.data as { message?: string }).message
          : err instanceof Error
            ? err.message
            : undefined;
      toast.error(message ?? "Migration failed");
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
          <Button onClick={onMigrate} disabled={busy || !file}>
            {busy ? (progress ?? "Migrating…") : "Migrate"}
          </Button>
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
