"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DatePicker } from "@/components/date-picker";
import { SelectField } from "@/components/select-field";
import { Input } from "@/components/ui/input";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { userMessage } from "@/lib/errors";
import { todayISO } from "@/lib/format";
import { checkTrip, parseOdometerReading } from "@/lib/odometer-input";
import { EntryForm, Field } from "../form-primitives";
import { useVehicleField } from "./hooks";

export function MileageForm({
  onDone,
  initial,
}: {
  onDone: () => void;
  initial?: Doc<"odometers">;
}) {
  const add = useMutation(api.odometers.add);
  const update = useMutation(api.odometers.update);
  const unit = useQuery(api.profiles.getMine)?.odometerUnit ?? "";
  const { vehicles, vehicleId, setVehicleId } = useVehicleField(
    initial?.vehicleId,
  );

  const [date, setDate] = useState(initial?.date ?? todayISO());
  const [start, setStart] = useState(initial?.startReading?.toString() ?? "");
  const [end, setEnd] = useState(initial?.endReading?.toString() ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  // A very large trip waits here for the user to confirm it (R3-02).
  const [pendingLarge, setPendingLarge] = useState<MileageFields | null>(null);

  async function save(fields: MileageFields) {
    if (initial) await update({ id: initial._id, ...fields });
    else await add(fields);
  }

  return (
    <>
      <EntryForm
        submitLabel={initial ? "Save changes" : "Add mileage"}
        onSubmit={async () => {
          const s = parseOdometerReading(start);
          const e = parseOdometerReading(end);
          if (s === null || e === null) {
            toast.error(
              "Enter start and end readings as numbers, e.g. 45,231.",
            );
            return false;
          }
          const trip = checkTrip(s, e);
          if (!trip.ok) {
            toast.error(trip.message);
            return false;
          }
          const fields: MileageFields = {
            date,
            startReading: s,
            endReading: e,
            vehicleId:
              vehicleId !== "none" ? (vehicleId as Id<"vehicles">) : undefined,
            notes: notes.trim() || undefined,
          };
          if (trip.large) {
            setPendingLarge(fields);
            return false;
          }
          await save(fields);
          return true;
        }}
        onDone={onDone}
      >
        <Field label="Date">
          <DatePicker value={date} onChange={setDate} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Start">
            <Input
              inputMode="decimal"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </Field>
          <Field label="End">
            <Input
              inputMode="decimal"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </Field>
        </div>
        <Field label="Vehicle">
          <SelectField
            value={vehicleId}
            onValueChange={setVehicleId}
            options={[
              { value: "none", label: "No vehicle" },
              ...(vehicles ?? []).map((v) => ({
                value: v._id,
                label: v.label,
              })),
            ]}
          />
        </Field>
        <Field label="Notes">
          <Input
            placeholder="Optional"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>
      </EntryForm>
      <ConfirmDialog
        open={pendingLarge !== null}
        onOpenChange={(o) => {
          if (!o) setPendingLarge(null);
        }}
        title={`Save a ${tripLabel(pendingLarge, unit)} trip?`}
        description="That's a very long trip for one entry. Check the start and end readings before saving."
        confirmLabel="Save anyway"
        destructive={false}
        onConfirm={async () => {
          if (!pendingLarge) return;
          try {
            await save(pendingLarge);
            setPendingLarge(null);
            onDone();
          } catch (err) {
            toast.error(userMessage(err, "Failed to save"));
          }
        }}
      />
    </>
  );
}

type MileageFields = {
  date: string;
  startReading: number;
  endReading: number;
  vehicleId?: Id<"vehicles">;
  notes?: string;
};

function tripLabel(fields: MileageFields | null, unit: string): string {
  if (!fields) return "";
  return `${(fields.endReading - fields.startReading).toLocaleString()} ${unit}`.trim();
}
