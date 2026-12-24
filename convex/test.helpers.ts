/// <reference types="vite/client" />
// Shared convex-test harness for integration tests (R1-16).
//
// The file name has two dots on purpose: the Convex bundler skips such files,
// so `convex dev` / `convex deploy` never tries to bundle vitest or convex-test
// into the backend. Import it only from `*.test.ts` files.

import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { expect, vi } from "vitest";
import { authComponent } from "./auth";
import schema from "./schema";

// The module map convex-test needs for this convex dir.
export const modules = import.meta.glob("./**/*.ts");

// Better Auth looks the user up through its component, which convex-test has
// no instance of. Resolve the "signed-in user" from the convex-test identity
// instead, so `t.withIdentity({ subject })` signs a test in as that user and a
// call without an identity is unauthenticated.
export function stubAuth() {
  vi.spyOn(authComponent, "safeGetAuthUser").mockImplementation(
    // biome-ignore lint/suspicious/noExplicitAny: convex-test ctx
    async (ctx: any) => {
      const identity = await ctx.auth.getUserIdentity();
      // biome-ignore lint/suspicious/noExplicitAny: Better Auth user stub
      return identity ? ({ _id: identity.subject } as any) : null;
    },
  );
}

// A fresh in-memory backend plus a helper to act as a given user.
export function setup(options?: { transactionLimits?: boolean }) {
  const t = options?.transactionLimits
    ? convexTest({ schema, modules, transactionLimits: true })
    : convexTest(schema, modules);
  return {
    t,
    as: (userId: string) => t.withIdentity({ subject: userId }),
  };
}

// Assert a promise rejects with an app error (ConvexError) carrying `code`.
export async function expectCode(promise: Promise<unknown>, code: string) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, `expected a ${code} error`).toBeInstanceOf(ConvexError);
  expect((err as ConvexError<{ code: string }>).data.code).toBe(code);
}

// Assert a promise rejects because the Zod argument contract refused it.
export async function expectInvalidArgs(promise: Promise<unknown>) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "expected the call to be rejected").toBeInstanceOf(Error);
}
