import { createClient, type GenericCtx } from "@convex-dev/better-auth";
import { convex } from "@convex-dev/better-auth/plugins";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getIp,
  getSessionFromCtx,
} from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { twoFactor } from "better-auth/plugins";
import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import {
  TRUSTED_CLIENT_IP_HEADER,
  trustedClientIpHeaders,
} from "../lib/auth-client-ip";
import {
  betterAuthLog,
  type Check,
  type Counter,
  CREDENTIAL_PATHS,
  checksFor,
  decide,
  emailAccount,
  isWriteConflict,
  LONGEST_WINDOW_S,
  PRUNE_MARKER_KEY,
  type Rule,
  refund,
  retryOnConflict,
  SIGN_UP_PATH,
  signUpChecks,
} from "../lib/auth-rate-limit";
import { components } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, query } from "./_generated/server";
import authConfig from "./auth.config";

const siteUrl = process.env.SITE_URL ?? "http://localhost:3000";

// Operators can lock an instance to existing users. Enforced here at the auth
// layer (not just hidden in the UI) so the sign-up endpoint itself is closed.
// NOTE: this is read from the *Convex backend* env — docker-entrypoint.sh must
// push GIGFIN_DISABLE_SIGNUP via `convex env set`, like the other backend vars.
const disableSignUp = process.env.GIGFIN_DISABLE_SIGNUP === "true";

// Verifies the client IP the Next.js auth route stamps on each request (see
// lib/auth-client-ip.ts) and exposes it as TRUSTED_CLIENT_IP_HEADER. Plugins'
// onRequest hooks run before rate limiting. Requests without a valid stamp (the
// Convex site reached directly, or no GIGFIN_CLIENT_IP_HEADER on the app) carry
// no trusted IP and can't choose one by spoofing headers.
const trustedClientIp = (): BetterAuthPlugin => ({
  id: "gigfin-trusted-client-ip",
  async onRequest(request) {
    const headers = await trustedClientIpHeaders(
      request.headers,
      process.env.BETTER_AUTH_SECRET,
    );
    return { request: new Request(request, { headers }) };
  },
});

// Rate-limit counters live in the Better Auth component's rateLimit table and
// change only through the mutations below, each one transaction, so concurrent
// requests are serialised by Convex instead of racing (the Better Auth adapter
// has no transactions). See lib/auth-rate-limit.ts for the rules.

const rateLimitRow = async (
  ctx: MutationCtx,
  key: string,
): Promise<Counter | null> =>
  (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "rateLimit",
    where: [{ field: "key", value: key }],
  })) as Counter | null;

const writeRateLimitRow = async (
  ctx: MutationCtx,
  key: string,
  exists: boolean,
  next: Counter,
) => {
  if (exists) {
    await ctx.runMutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: "rateLimit",
        where: [{ field: "key", value: key }],
        update: next,
      },
    });
  } else {
    await ctx.runMutation(components.betterAuth.adapter.create, {
      input: { model: "rateLimit", data: { key, ...next } },
    });
  }
};

// Counters older than this are dead (twice the longest window).
const PRUNE_AFTER_MS = 2 * 1000 * LONGEST_WINDOW_S;
// How long after the first new counter the clean-up runs, and when a pending
// marker is considered stale (its job lost) and replaced.
const PRUNE_DELAY_MS = 10 * 60_000;
const PRUNE_STALE_MS = 30 * 60_000;
// Rows one prune step may delete; the component caps the rows it reads.
const PRUNE_PAGE = 50;

// Schedules the clean-up job unless one is already pending (marker row).
// Called only when a new counter row was created, so the hot path normally
// reads one indexed row and writes nothing extra.
async function schedulePrune(ctx: MutationCtx, now: number) {
  const marker = await rateLimitRow(ctx, PRUNE_MARKER_KEY);
  if (marker && now - marker.lastRequest < PRUNE_STALE_MS) return;
  await writeRateLimitRow(ctx, PRUNE_MARKER_KEY, marker !== null, {
    count: 0,
    lastRequest: now,
  });
  await ctx.scheduler.runAfter(PRUNE_DELAY_MS, pruneRateLimitsRef, {
    cursor: null,
  });
}

/**
 * Take one unit from every counter in `checks`, atomically: if any of them
 * refuses, none is counted. Returns the window each unit was taken from, for
 * a refund.
 */
export const consumeRateLimits = internalMutation({
  args: {
    checks: v.array(
      v.object({ key: v.string(), window: v.number(), max: v.number() }),
    ),
  },
  returns: v.object({
    allowed: v.boolean(),
    retryAfter: v.union(v.number(), v.null()),
    taken: v.array(v.object({ key: v.string(), windowStart: v.number() })),
  }),
  handler: async (ctx, { checks }) => {
    const now = Date.now();
    const steps = [];
    for (const check of checks) {
      const row = await rateLimitRow(ctx, check.key);
      steps.push({ check, row, decision: decide(row, check, now) });
    }
    const refused = steps.filter((s) => !s.decision.allowed);
    if (refused.length > 0) {
      const retryAfter = Math.max(
        ...refused.map((s) => s.decision.retryAfter ?? 1),
      );
      return { allowed: false, retryAfter, taken: [] };
    }
    let created = false;
    for (const { check, row, decision } of steps) {
      if (!decision.next) continue;
      await writeRateLimitRow(ctx, check.key, row !== null, decision.next);
      created ||= row === null;
    }
    if (created) await schedulePrune(ctx, now);
    return {
      allowed: true,
      retryAfter: null,
      taken: steps.map((s) => ({
        key: s.check.key,
        windowStart: (s.decision.next as Counter).lastRequest,
      })),
    };
  },
});

/** Give back units taken by consumeRateLimits (the attempt succeeded). */
export const refundRateLimits = internalMutation({
  args: {
    taken: v.array(v.object({ key: v.string(), windowStart: v.number() })),
  },
  returns: v.null(),
  handler: async (ctx, { taken }) => {
    for (const { key, windowStart } of taken) {
      const next = refund(await rateLimitRow(ctx, key), windowStart);
      if (next) await writeRateLimitRow(ctx, key, true, next);
    }
    return null;
  },
});

/**
 * Scheduled clean-up of dead counters, one bounded page per run. Continues in
 * a new run while pages remain, then removes the pending marker.
 */
export const pruneRateLimits = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { cursor }) => {
    const result = (await ctx.runMutation(
      components.betterAuth.adapter.deleteMany,
      {
        input: {
          model: "rateLimit",
          where: [
            {
              field: "lastRequest",
              operator: "lt",
              value: Date.now() - PRUNE_AFTER_MS,
            },
          ],
        },
        paginationOpts: { numItems: PRUNE_PAGE, cursor },
      },
    )) as { isDone: boolean; continueCursor: string };
    if (!result.isDone) {
      await ctx.scheduler.runAfter(0, pruneRateLimitsRef, {
        cursor: result.continueCursor,
      });
      return null;
    }
    await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
      input: {
        model: "rateLimit",
        where: [{ field: "key", value: PRUNE_MARKER_KEY }],
      },
    });
    return null;
  },
});

type Taken = { key: string; windowStart: number }[];

const consumeRateLimitsRef = makeFunctionReference<
  "mutation",
  { checks: { key: string; window: number; max: number }[] },
  { allowed: boolean; retryAfter: number | null; taken: Taken }
>("auth:consumeRateLimits");
const refundRateLimitsRef = makeFunctionReference<
  "mutation",
  { taken: Taken },
  null
>("auth:refundRateLimits");
const pruneRateLimitsRef = makeFunctionReference<
  "mutation",
  { cursor: string | null },
  null
>("auth:pruneRateLimits");

type Limiter = {
  consume: (
    checks: Check[],
  ) => Promise<{ allowed: boolean; retryAfter: number | null; taken: Taken }>;
  refund: (taken: Taken) => Promise<null>;
};

const tooManyRequests = (retryAfter: number | null) =>
  new APIError(
    "TOO_MANY_REQUESTS",
    { message: "Too many requests. Please try again later." },
    { "X-Retry-After": String(retryAfter ?? 60) },
  );

type HookContext = Parameters<typeof getSessionFromCtx>[0];

// The account a credential request is about: the normalised email for
// sign-in/sign-up, otherwise the signed-in user, or (two-factor during sign-in)
// the user the two-factor cookie was issued to. Null if it can't be told; the
// request then counts nothing and the endpoint rejects it as usual.
async function accountOf(
  ctx: HookContext,
  by: "email" | "user",
): Promise<string | null> {
  if (by === "email") {
    return emailAccount((ctx.body as { email?: unknown } | undefined)?.email);
  }
  const session = await getSessionFromCtx(ctx);
  if (session) return session.user.id;
  if (!ctx.path?.startsWith("/two-factor/")) return null;
  const cookie = ctx.context.createAuthCookie("two_factor");
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!identifier) return null;
  const verification =
    await ctx.context.internalAdapter.findVerificationValue(identifier);
  return verification?.value ?? null;
}

const isCredentialPath = (path: string | undefined): path is string =>
  path !== undefined && Object.hasOwn(CREDENTIAL_PATHS, path);

// Credential endpoints count FAILED attempts only: one unit is taken from
// every layer before the attempt (all or nothing, see consumeRateLimits) and
// refunded if it succeeds, so bursts can't overshoot and successful sign-ins
// never count. Units taken per request are kept by Request object.
const credentialRateLimit = (limiter: Limiter | null): BetterAuthPlugin => {
  const pending = new WeakMap<object, Taken>();
  return {
    id: "gigfin-credential-rate-limit",
    hooks: {
      before: [
        {
          matcher: (ctx) => limiter !== null && isCredentialPath(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            if (!limiter || !ctx.request || !isCredentialPath(ctx.path)) return;
            // The verified client IP, normalised as Better Auth does for
            // its own limiter: IPv6 grouped by /64, IPv4-mapped IPv6 as IPv4.
            const raw = ctx.headers?.get(TRUSTED_CLIENT_IP_HEADER);
            const ip = raw
              ? getIp(
                  new Headers({ [TRUSTED_CLIENT_IP_HEADER]: raw }),
                  ctx.context.options,
                )
              : null;
            if (ctx.path === SIGN_UP_PATH) {
              // Every attempt counts, per trusted IP, and is never refunded.
              if (!ip) return;
              const result = await limiter.consume(signUpChecks(ip));
              if (!result.allowed) throw tooManyRequests(result.retryAfter);
              return;
            }
            const { by, scope } = CREDENTIAL_PATHS[ctx.path];
            const account = await accountOf(ctx, by);
            if (!account) return;
            const result = await limiter.consume(
              await checksFor(scope, account, ip),
            );
            if (!result.allowed) throw tooManyRequests(result.retryAfter);
            pending.set(ctx.request, result.taken);
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => limiter !== null && isCredentialPath(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            const taken = ctx.request ? pending.get(ctx.request) : undefined;
            if (!limiter || !ctx.request || !taken) return;
            pending.delete(ctx.request);
            // Anything but an error is a success: refund it.
            if (ctx.context.returned instanceof Error) return;
            await limiter.refund(taken);
          }),
        },
      ],
    },
  };
};

// For display only (Settings → Active sessions): the verified client IP when
// there is one, otherwise the first X-Forwarded-For address the app saw, which
// the client can set. The rate limiter never uses this.
function displayIp(headers: Headers | undefined): string | null {
  const trusted = headers?.get(TRUSTED_CLIENT_IP_HEADER);
  if (trusted) return trusted;
  const forwarded = headers?.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || null;
}

// Component client: bridges Convex <-> Better Auth and exposes helpers.
export const authComponent = createClient<DataModel>(components.betterAuth);

export const createAuth = (ctx: GenericCtx<DataModel>) => {
  // Rate-limit counters go through atomic mutations. Only HTTP requests (an
  // action ctx) are ever rate-limited; other ctx kinds never reach them.
  const limiter: Limiter | null =
    "runMutation" in ctx
      ? {
          consume: async (checks) => {
            try {
              return await ctx.runMutation(consumeRateLimitsRef, {
                checks: checks.map(({ key, rule }) => ({ key, ...rule })),
              });
            } catch (error) {
              // Many concurrent requests on one counter (one client hammering
              // one account or IP) can exhaust Convex's conflict retries.
              // Refuse that request rather than fail with a 500.
              if (isWriteConflict(error)) {
                return { allowed: false, retryAfter: 1, taken: [] };
              }
              throw error;
            }
          },
          refund: async (taken) => {
            try {
              // A lost refund would count a success as a failure, so retry
              // write conflicts a few times before giving up.
              await retryOnConflict(() =>
                ctx.runMutation(refundRateLimitsRef, { taken }),
              );
            } catch (error) {
              console.warn("[gigfin] rate-limit refund failed", error);
            }
            return null;
          },
        }
      : null;

  return betterAuth({
    baseURL: siteUrl,
    logger: { log: betterAuthLog },
    database: authComponent.adapter(ctx),
    // Air-gap friendly: email/password works with no email provider. There is
    // no email verification or password reset yet: nothing here sends email,
    // even when RESEND_API_KEY is set. Two-factor backup codes only stand in for
    // the authenticator app at sign-in; they don't recover a forgotten password.
    emailAndPassword: {
      enabled: true,
      disableSignUp,
      requireEmailVerification: false,
    },
    // Better Auth's own per-IP limiter covers the non-credential endpoints,
    // only for a trusted client IP (100 per 10 s by default), through the same
    // atomic counters. Without a trusted IP clients can't be told apart, so
    // it doesn't run at all: a shared bucket would let one client lock out
    // everyone. Enabled explicitly because Better Auth only defaults it on
    // when NODE_ENV is "production". Credential endpoints are limited by
    // credentialRateLimit() instead.
    rateLimit: {
      enabled: true,
      ...(limiter
        ? {
            customStorage: {
              get: async () => null,
              set: async () => {},
              consume: async (key: string, rule: Rule) =>
                limiter.consume([{ key: `better-auth|${key}`, rule }]),
            },
          }
        : { storage: "memory" as const }),
      // First match wins, in this order.
      customRules: {
        ...Object.fromEntries(
          Object.keys(CREDENTIAL_PATHS).map((path) => [path, false as const]),
        ),
        // Session reads and token/key fetches need a valid session cookie
        // (or serve public keys, fetched by the backend itself), so
        // throttling them protects nothing.
        "/get-session": false,
        "/convex/token": false,
        "/convex/jwks": false,
        "/convex/.well-known/openid-configuration": false,
        "/**": (request: Request, current: Rule) =>
          request.headers.has(TRUSTED_CLIENT_IP_HEADER) ? current : false,
      },
    },
    advanced: {
      ipAddress: {
        // Only the IP verified by trustedClientIp(); never x-forwarded-for,
        // which the Next.js proxy forwards from the client verbatim.
        ipAddressHeaders: [TRUSTED_CLIENT_IP_HEADER],
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, hookCtx) => {
            const ip = displayIp(hookCtx?.request?.headers ?? hookCtx?.headers);
            return ip ? { data: { ...session, ipAddress: ip } } : undefined;
          },
        },
      },
    },
    plugins: [
      trustedClientIp(),
      credentialRateLimit(limiter),
      // TOTP two-factor (supported by the default component schema).
      twoFactor(),
      // Required for Convex compatibility — keep last.
      convex({ authConfig }),
    ],
  });
};

export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => authComponent.getAuthUser(ctx),
});
