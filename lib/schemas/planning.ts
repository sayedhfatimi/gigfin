import { z } from "zod";
import {
  BUDGET_PERIODS,
  EXPENSE_TYPES,
  GOAL_PERIODS,
  GOAL_TYPES,
} from "../../convex/lib/constants";
import { isoDate, minorUnits } from "./common";

// Goals and budgets input contracts (R1-09).
export const goalFields = {
  type: z.enum(GOAL_TYPES),
  period: z.enum(GOAL_PERIODS),
  targetMinor: minorUnits,
  startDate: isoDate,
  endDate: isoDate.optional(),
};

export const budgetFields = {
  expenseType: z.enum(EXPENSE_TYPES).optional(), // absent = overall budget
  period: z.enum(BUDGET_PERIODS),
  limitMinor: minorUnits,
  alertThresholdPct: z.number().int().min(0).max(100).optional(),
};

export const goalSchema = z.object(goalFields);
export const budgetSchema = z.object(budgetFields);
