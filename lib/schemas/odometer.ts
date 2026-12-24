import { z } from "zod";
import { isoDate } from "./common";

const reading = z.number().finite().nonnegative();

// An odometer CSV / migration row: the end may be absent (an open reading),
// and when present it can't be below the start.
export const odometerImportRowSchema = z
  .object({
    date: isoDate,
    startReading: reading,
    endReading: reading.optional(),
    notes: z.string().optional(),
  })
  .refine(
    (r) => r.endReading === undefined || r.endReading >= r.startReading,
    "End reading must be greater than or equal to start reading",
  );
