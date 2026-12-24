import { z } from "zod";
import { EXPENSE_TYPES, UNIT_RATE_UNITS } from "../../convex/lib/constants";
import { isoDate, minorUnits } from "./common";

// Expense input contract (R1-09, R3-11: negative amounts are refused). Shared
// by the Convex mutation args (convex/expenses.ts adds the id fields) and the
// CSV import rows (convex/data.ts).
export const expenseFields = {
  expenseType: z.enum(EXPENSE_TYPES),
  amountMinor: minorUnits,
  date: isoDate,
  notes: z.string().optional(),
  unitRateMinor: minorUnits.optional(),
  unitRateUnit: z.enum(UNIT_RATE_UNITS).optional(),
};

export const expenseSchema = z.object(expenseFields);

export type ExpenseInput = z.infer<typeof expenseSchema>;
