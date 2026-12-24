import { z } from "zod";
import { isoDate } from "./common";

// An odometer reading: finite and non-negative.
export const odometerReading = z
  .number()
  .finite("Readings must be numbers")
  .nonnegative("Readings must be non-negative");

// Odometer input contract (R1-09). convex/odometers.ts adds vehicleId and the
// end >= start check (with its own message).
export const odometerFields = {
  date: isoDate,
  startReading: odometerReading,
  endReading: odometerReading,
  notes: z.string().optional(),
};

// An odometer CSV / migration row: the end may be absent (an open reading),
// and when present it can't be below the start.
export const odometerImportRowSchema = z
  .object({
    ...odometerFields,
    endReading: odometerReading.optional(),
  })
  .refine(
    (r) => r.endReading === undefined || r.endReading >= r.startReading,
    "End reading must be greater than or equal to start reading",
  );
