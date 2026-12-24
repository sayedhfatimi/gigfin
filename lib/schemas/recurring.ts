import { z } from "zod";
import { EXPENSE_TYPES, RECURRING_CADENCES } from "../../convex/lib/constants";
import { isoDate, minorUnits } from "./common";
import { incomeFields } from "./income";

// Recurring templates (R1-03: `nextDueDate` must be a real date; R3-11:
// negative amounts are refused). convex/recurring.ts adds `vehicleId`.
export const recurringExpenseFields = {
  expenseType: z.enum(EXPENSE_TYPES),
  amountMinor: minorUnits,
  cadence: z.enum(RECURRING_CADENCES),
  nextDueDate: isoDate,
  notes: z.string().optional(),
};

export const recurringIncomeFields = {
  platform: incomeFields.platform,
  amountMinor: minorUnits,
  cadence: z.enum(RECURRING_CADENCES),
  nextDueDate: isoDate,
  notes: z.string().optional(),
};

export const recurringExpenseSchema = z.object(recurringExpenseFields);
export const recurringIncomeSchema = z.object(recurringIncomeFields);
