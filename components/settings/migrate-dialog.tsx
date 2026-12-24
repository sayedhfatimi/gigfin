"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { DatabaseZap } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";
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
  type MigrationLedger,
  type MigrationPayload,
  mapV1,
  migrationChunks,
  payloadHash,
  V1_QUERIES,
  type V1Tables,
} from "@/lib/migrate-v1";

// A v1 file read in the browser, mapped, chunked and hashed.
type Loaded = {
  data: MigrationPayload;
  chunks: MigrationLedger[];
  hash: string;
};

const errorCode = (err: unknown) =>
  err instanceof ConvexError
    ? (err.data as { code?: string } | undefined)?.code
    : undefined;

const errorMessage = (err: unknown) =>
  (err instanceof ConvexError
    ? (err.data as { message?: string } | undefined)?.message
    : err instanceof Error
      ? err.message
      : undefined) ?? "Migration failed";

async function readFile(f: File): Promise<Loaded> {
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
  const data = mapV1(tables);
  return {
    data,
    // The shared chunker (the script splits the same way), each chunk well
    // inside Convex's per-mutation limits (R1-12).
    chunks: migrationChunks(data),
    hash: await payloadHash(data),
  };
}

export function MigrateDialog() {
  const importStart = useMutation(api.migrate.importStart);
  const importChunk = useMutation(api.migrate.importChunk);
  const discardRun = useMutation(api.migrate.discardRun);
  // An import that started earlier and didn't finish (kept on the server, so
  // it survives a reload): it can be continued with the same file, or
  // discarded.
  const unfinished = useQuery(api.migrate.unfinishedRun);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  // A file held while the user confirms a re-run (R1-13).
  const [pendingConfirm, setPendingConfirm] = useState<Loaded | null>(null);
  // A different file picked while an import is unfinished: discard it first?
  const [pendingDiscard, setPendingDiscard] = useState<Loaded | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The run this dialog started; while it is running it isn't "an earlier
  // import that didn't finish".
  const [activeRunId, setActiveRunId] = useState<Id<"migrationRuns"> | null>(
    null,
  );
  // Set once the user accepts discarding, so closing that prompt keeps the
  // new file instead of clearing it.
  const discardAccepted = useRef(false);

  // While this dialog is starting or running an import (activeRunId is null
  // until importStart returns), its own run isn't shown as an earlier one.
  const ownRunInFlight =
    busy && (activeRunId === null || unfinished?.runId === activeRunId);
  const earlier = unfinished && !ownRunInFlight ? unfinished : null;
  const sameHash = Boolean(
    earlier && loaded && loaded.hash === earlier.payloadHash,
  );
  // Same file, but split differently (an older or newer GigFin): don't offer
  // to continue, the server would refuse every batch.
  const countMismatch = Boolean(
    sameHash && loaded && loaded.chunks.length !== earlier?.chunkCount,
  );
  const sameFile = sameHash && !countMismatch;

  function clearFile() {
    setLoaded(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    setLoaded(null);
    if (!f) return;
    setReading(true);
    try {
      const l = await readFile(f);
      const empty =
        l.data.income.length +
          l.data.expenses.length +
          l.data.vehicles.length ===
        0;
      if (empty) {
        toast.error("No GigFin v1 data found in that file.");
        clearFile();
        return;
      }
      if (unfinished && l.hash !== unfinished.payloadHash) {
        // Not the file the unfinished import started with: never ignore it
        // silently; ask to discard that import first.
        setPendingDiscard(l);
        return;
      }
      setLoaded(l);
    } catch {
      toast.error("Couldn't read that file as a GigFin v1 database.");
      clearFile();
    } finally {
      setReading(false);
    }
  }

  // Send every chunk of a run. Chunks the server already committed are
  // no-ops that report their earlier counts, so this both runs and resumes.
  async function sendChunks(l: Loaded, runId: Id<"migrationRuns">) {
    const imported = { income: 0, expenses: 0, odometers: 0 };
    let skipped = l.data.dropped;
    for (const [index, chunk] of l.chunks.entries()) {
      setProgress(`Importing… ${index + 1} of ${l.chunks.length}`);
      try {
        const res = await importChunk({
          runId,
          payloadHash: l.hash,
          chunkCount: l.chunks.length,
          index,
          ...chunk,
        });
        imported.income += res.income;
        imported.expenses += res.expenses;
        imported.odometers += res.odometers;
        skipped += res.skipped;
      } catch (err) {
        const message = errorMessage(err);
        setLastError(message);
        toast.error(
          `The import stopped after ${index} of ${l.chunks.length} batches: ${message}`,
        );
        return false;
      }
    }
    setLastError(null);
    toast.success(
      `Imported ${imported.income} income, ${imported.expenses} expenses, ${imported.odometers} mileage.` +
        (skipped > 0 ? ` Skipped ${skipped} invalid rows.` : ""),
    );
    return true;
  }

  function finish() {
    setOpen(false);
    clearFile();
  }

  async function migrate(l: Loaded, confirm: boolean) {
    setActiveRunId(null);
    setBusy(true);
    try {
      const start = await importStart({
        vehicles: l.data.vehicles,
        charging: l.data.charging,
        payloadHash: l.hash,
        chunkCount: l.chunks.length,
        confirm,
      });
      setActiveRunId(start.runId);
      if (start.skipped > 0) {
        toast.info(`Skipped ${start.skipped} invalid vehicles or vendors.`);
      }
      if (await sendChunks(l, start.runId)) finish();
    } catch (err) {
      if (!confirm && errorCode(err) === "CONFIRM_REQUIRED") {
        setPendingConfirm(l);
        return;
      }
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  async function onContinue() {
    if (!earlier || !loaded || !sameFile) return;
    setActiveRunId(earlier.runId);
    setBusy(true);
    try {
      if (await sendChunks(loaded, earlier.runId)) finish();
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  // Returns whether the run was discarded; a failure is reported, not thrown,
  // so the confirmation closes cleanly.
  async function discard(): Promise<boolean> {
    if (!unfinished) return false;
    try {
      await discardRun({ runId: unfinished.runId });
      setLastError(null);
      return true;
    } catch (err) {
      toast.error(`Couldn't discard the earlier import: ${errorMessage(err)}`);
      return false;
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) clearFile();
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
        {earlier ? (
          <div
            role="alert"
            className="space-y-1 rounded-md border border-destructive/40 p-3 text-sm"
          >
            <p className="font-medium">An earlier import didn&apos;t finish.</p>
            <p className="text-muted-foreground">
              Started {new Date(earlier.createdAt).toLocaleString()}:{" "}
              {earlier.committedIndices.length} of {earlier.chunkCount} batches
              imported ({earlier.vehicles} vehicles, {earlier.charging} vendors,{" "}
              {earlier.imported.income} income, {earlier.imported.expenses}{" "}
              expenses, {earlier.imported.odometers} mileage entries).
            </p>
            <p className="text-muted-foreground">
              Choose the same v1 file to continue it (nothing already imported
              is added twice), or discard it.
            </p>
            {countMismatch ? (
              <p className="text-muted-foreground">
                This is the same file, but this copy of GigFin splits it into{" "}
                {loaded?.chunks.length} batches instead of {earlier.chunkCount}.
                Update GigFin, then continue it here or with the script.
              </p>
            ) : null}
            {lastError ? (
              <p className="text-muted-foreground">Error: {lastError}</p>
            ) : null}
          </div>
        ) : null}
        <div className="space-y-2">
          <Label htmlFor="v1-file">v1 database file</Label>
          <input
            ref={inputRef}
            id="v1-file"
            type="file"
            accept=".sqlite,.db,application/x-sqlite3,application/vnd.sqlite3"
            onChange={onFile}
            disabled={busy || reading}
            className="block w-full text-muted-foreground text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-secondary file:px-3 file:py-1.5 file:font-medium file:text-secondary-foreground file:text-sm"
          />
        </div>
        <DialogFooter>
          {earlier ? (
            <>
              <Button
                variant="outline"
                onClick={() => setConfirmDiscard(true)}
                disabled={busy}
              >
                Discard it
              </Button>
              <Button onClick={onContinue} disabled={busy || !sameFile}>
                {busy
                  ? (progress ?? "Migrating…")
                  : "Continue the earlier import"}
              </Button>
            </>
          ) : (
            <Button
              onClick={() => loaded && migrate(loaded, false)}
              disabled={busy || reading || !loaded || unfinished === undefined}
            >
              {busy ? (progress ?? "Migrating…") : "Migrate"}
            </Button>
          )}
        </DialogFooter>
        <ConfirmDialog
          open={pendingConfirm !== null}
          onOpenChange={(o) => {
            if (!o) setPendingConfirm(null);
          }}
          title="Import into an account that already has data?"
          description="This account already has imported or logged data. Importing adds your v1 data again, so anything you migrated before will be duplicated."
          confirmLabel="Import anyway"
          onConfirm={async () => {
            if (pendingConfirm) await migrate(pendingConfirm, true);
          }}
        />
        <ConfirmDialog
          open={pendingDiscard !== null}
          onOpenChange={(o) => {
            if (o) return;
            if (discardAccepted.current) setLoaded(pendingDiscard);
            else clearFile();
            discardAccepted.current = false;
            setPendingDiscard(null);
          }}
          title="Discard the earlier import?"
          description="This isn't the file the unfinished import started with. Discard that import to use this file? What it already imported stays."
          confirmLabel="Discard and use this file"
          onConfirm={async () => {
            discardAccepted.current = await discard();
          }}
        />
        <ConfirmDialog
          open={confirmDiscard}
          onOpenChange={setConfirmDiscard}
          title="Discard the earlier import?"
          description="What it already imported stays, but it can't be continued afterwards. A new import will ask before adding your v1 data again."
          confirmLabel="Discard"
          onConfirm={async () => {
            await discard();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
