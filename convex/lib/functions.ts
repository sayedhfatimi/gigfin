import type { GenericCtx } from "@convex-dev/better-auth";
import { ConvexError } from "convex/values";
import {
  customCtx,
  customMutation,
  customQuery,
  NoOp,
} from "convex-helpers/server/customFunctions";
import { zCustomMutation, zCustomQuery } from "convex-helpers/server/zod";
import type { DataModel } from "../_generated/dataModel";
import { mutation, query } from "../_generated/server";
import { appError, ERROR_CODES } from "./errors";
import { requireAuthedUserId } from "./owner";

// Readable names for argument fields in validation messages.
const FIELD_LABELS: Record<string, string> = {
  amountMinor: "Amount",
  unitRateMinor: "Unit rate",
  unitRateUnit: "Unit",
  targetMinor: "Target",
  limitMinor: "Limit",
  alertThresholdPct: "Alert threshold",
  nextDueDate: "Next due date",
  startDate: "Start date",
  endDate: "End date",
  startMinutes: "Start time",
  endMinutes: "End time",
  startReading: "Start reading",
  endReading: "End reading",
  expenseType: "Category",
  vehicleType: "Vehicle type",
  vehicleId: "Vehicle",
  vendorId: "Vendor",
  taxJurisdiction: "Tax jurisdiction",
};

function fieldLabel(path: (string | number)[]): string {
  const key = [...path].reverse().find((p) => typeof p === "string");
  if (!key) return "Input";
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

type ZodIssueJson = { path: (string | number)[]; message: string };

// convex-helpers reports a Zod argument failure as ConvexError({ ZodError }),
// which carries no message the client can show. Turn it into the app's
// INVALID_INPUT error with one readable sentence naming the first failing
// field, e.g. "Amount: Amounts can't be negative."
export function zodErrorToAppError(err: unknown): unknown {
  if (!(err instanceof ConvexError)) return err;
  const issues = (err.data as { ZodError?: ZodIssueJson[] } | undefined)
    ?.ZodError;
  if (!Array.isArray(issues)) return err;
  const first = issues[0];
  if (!first) return appError(ERROR_CODES.INVALID_INPUT, "Invalid input.");
  const text = first.message.replace(/\.$/, "");
  return appError(
    ERROR_CODES.INVALID_INPUT,
    `${fieldLabel(first.path)}: ${text}.`,
  );
}

// Wrap a Convex function builder so its handler (which, under the Zod
// builders, is where arguments are parsed) maps Zod failures to app errors.
function withZodErrors<B extends typeof query | typeof mutation>(
  builder: B,
): B {
  // biome-ignore lint/suspicious/noExplicitAny: generic builder wrapper
  return ((def: any) =>
    builder({
      ...def,
      // biome-ignore lint/suspicious/noExplicitAny: generic handler wrapper
      handler: async (ctx: any, args: any) => {
        try {
          return await def.handler(ctx, args);
        } catch (err) {
          throw zodErrorToAppError(err);
        }
      },
      // biome-ignore lint/suspicious/noExplicitAny: generic builder wrapper
    })) as any as B;
}

const zodQuery = withZodErrors(query);
const zodMutation = withZodErrors(mutation);

// Shared modifier: enforce sign-in and inject `ctx.userId`.
const injectUser = customCtx(async (ctx: GenericCtx<DataModel>) => ({
  userId: await requireAuthedUserId(ctx),
}));

// Public, Zod-validated function builders.
export const zQuery = zCustomQuery(zodQuery, NoOp);
export const zMutation = zCustomMutation(zodMutation, NoOp);

// Authenticated, Zod-validated builders (ctx.userId injected).
export const authedQuery = zCustomQuery(zodQuery, injectUser);
export const authedMutation = zCustomMutation(zodMutation, injectUser);

// Authenticated builders using Convex `v` validators (for reusing the shared
// literal-union validators instead of Zod enums).
export const authedQueryV = customQuery(query, injectUser);
export const authedMutationV = customMutation(mutation, injectUser);
