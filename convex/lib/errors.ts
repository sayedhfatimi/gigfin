import { ConvexError } from "convex/values";

// User-facing failures carry a stable code + message via ConvexError.
// Programmer errors should use plain `throw new Error(...)`.
export const ERROR_CODES = {
  UNAUTHENTICATED: "UNAUTHENTICATED",
  FORBIDDEN: "FORBIDDEN",
  NOT_FOUND: "NOT_FOUND",
  INVALID_INPUT: "INVALID_INPUT",
  FEATURE_DISABLED: "FEATURE_DISABLED",
  SIGNUP_DISABLED: "SIGNUP_DISABLED",
  // The action needs the user's explicit go-ahead (e.g. re-running the v1
  // migration on an account that already has data); retry with confirm.
  CONFIRM_REQUIRED: "CONFIRM_REQUIRED",
  // A v1 migration run is unfinished: continue or discard it first.
  MIGRATION_IN_PROGRESS: "MIGRATION_IN_PROGRESS",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export function appError(code: ErrorCode, message: string) {
  return new ConvexError({ code, message });
}
