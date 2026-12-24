"use client";

import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { userMessage } from "@/lib/errors";
import { checkTrip, parseOdometerReading } from "@/lib/odometer-input";

// An open odometer reading, with an inline input to log the end reading.
export function ActiveMileageCard({
  reading,
  unit,
}: {
  reading: Doc<"odometers">;
  unit: string;
}) {
  const end = useMutation(api.odometers.end);
  const [endReading, setEndReading] = useState("");
  const [busy, setBusy] = useState(false);
  // A very large trip waits here for the user to confirm it (R3-02).
  const [pendingLarge, setPendingLarge] = useState<number | null>(null);

  function submit() {
    const value = parseOdometerReading(endReading);
    if (value === null) {
      toast.error("Enter the end reading as a number, e.g. 45,290.");
      return;
    }
    const trip = checkTrip(reading.startReading, value);
    if (!trip.ok) {
      toast.error(trip.message);
      return;
    }
    if (trip.large) {
      setPendingLarge(value);
      return;
    }
    return close(value);
  }

  async function close(value: number) {
    setBusy(true);
    try {
      await end({ id: reading._id, endReading: value });
      setEndReading("");
      toast.success("Reading closed");
    } catch (err) {
      toast.error(userMessage(err, "Failed to close reading"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="border-primary/40 bg-primary/5">
      <CardContent className="flex flex-wrap items-end justify-between gap-3 py-4">
        <div>
          <p className="font-medium">Open reading</p>
          <p className="text-muted-foreground text-sm tabular-nums">
            Started at {reading.startReading.toLocaleString()} {unit}
          </p>
        </div>
        <div className="flex items-end gap-2">
          <Input
            inputMode="decimal"
            className="w-32"
            placeholder={`End (${unit})`}
            value={endReading}
            onChange={(e) => setEndReading(e.target.value)}
          />
          <Button onClick={submit} disabled={busy}>
            {busy ? "Saving…" : "Log end"}
          </Button>
        </div>
        <ConfirmDialog
          open={pendingLarge !== null}
          onOpenChange={(o) => {
            if (!o) setPendingLarge(null);
          }}
          title={`Log a ${
            pendingLarge === null
              ? ""
              : (pendingLarge - reading.startReading).toLocaleString()
          } ${unit} trip?`}
          description="That's a very long trip for one entry. Check the end reading before saving."
          confirmLabel="Log anyway"
          destructive={false}
          onConfirm={async () => {
            if (pendingLarge !== null) await close(pendingLarge);
            setPendingLarge(null);
          }}
        />
      </CardContent>
    </Card>
  );
}
