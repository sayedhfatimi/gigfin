import { z } from "zod";
import { isoDate } from "./common";

// Shift input contract. Minutes are from local midnight, 0-1439; an end before
// the start means the shift crossed midnight (see `shiftDuration`).
export const shiftMinutes = z.number().int().min(0).max(1439);

export const shiftFields = {
  date: isoDate,
  startMinutes: shiftMinutes,
  endMinutes: shiftMinutes,
  platform: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(500).optional(),
};

// A CSV import row: the end may be blank (an open, live shift).
export const shiftImportRowSchema = z.object({
  ...shiftFields,
  endMinutes: shiftMinutes.optional(),
});

// Minutes worked, treating end-before-start as crossing midnight.
export function shiftDuration(start: number, end: number): number {
  return end >= start ? end - start : 1440 - start + end;
}
