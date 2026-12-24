import { createClient, type GenericCtx } from "@convex-dev/better-auth";
import { convex } from "@convex-dev/better-auth/plugins";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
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
  ACCOUNT_RULE,
  accountKey,
  type Counter,
  CREDENTIAL_PATHS,
  decide,
  ipKey,
  normaliseEmail,
  type Rule,
  SHARED_RULE,
  TRUSTED_IP_RULE,
} from "../lib/auth-rate-limit";
import { components } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { internalMutation, query } from "./_generated/server";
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

// Older than every window in use, so safe to delete.
const PRUNE_AFTER_MS =
  2 *
  1000 *
  Math.max(ACCOUNT_RULE.window, TRUSTED_IP_RULE.window, SHARED_RULE.window);

// One atomic fixed-window step for a rate-limit key (see lib/auth-rate-limit.ts).
// A single mutation reads and writes the counter, so concurrent requests are
// serialised by Convex instead of racing (the Better Auth adapter has no
// transactions). Counters live in the Better Auth component's rateLimit table.
export const consumeRateLimit = internalMutation({
  args: { key: v.string(), window: v.number(), max: v.number() },
  returns: v.object({
    allowed: v.boolean(),
    retryAfter: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, { key, window, max }) => {
    const now = Date.now();
    const row = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "rateLimit",
      where: [{ field: "key", value: key }],
    })) as Counter | null;
    const { allowed, retryAfter, next } = decide(row, { window, max }, now);
    if (next && row) {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "rateLimit",
          where: [{ field: "key", value: key }],
          update: next,
        },
      });
    } else if (next) {
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: { model: "rateLimit", data: { key, ...next } },
      });
      // Prune a few counters whose window ended long ago (bounded read).
      await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
        input: {
          model: "rateLimit",
          where: [
            {
              field: "lastRequest",
              operator: "lt",
              value: now - PRUNE_AFTER_MS,
            },
          ],
        },
        paginationOpts: { numItems: 20, cursor: null },
      });
    }
    return { allowed, retryAfter };
  },
});

const consumeRateLimitRef = makeFunctionReference<
  "mutation",
  { key: string; window: number; max: number },
  { allowed: boolean; retryAfter: number | null }
>("auth:consumeRateLimit");

type Consume = (
  key: string,
  rule: Rule,
) => Promise<{ allowed: boolean; retryAfter: number | null }>;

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
// endpoint itself then rejects the request.
async function accountOf(
  ctx: HookContext,
  kind: "email" | "user",
): Promise<string | null> {
  if (kind === "email") {
    const email = (ctx.body as { email?: unknown } | undefined)?.email;
    return typeof email === "string" && email.trim()
      ? normaliseEmail(email)
      : null;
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

// Credential endpoints: per-account limit first (always), then the per-IP
// limit, generous when the IP isn't trusted. A request refused per account
// never counts against the IP bucket, so hammering one account can't use up
// the shared bucket everyone else needs. See lib/auth-rate-limit.ts.
const credentialRateLimit = (consume: Consume | null): BetterAuthPlugin => ({
  id: "gigfin-credential-rate-limit",
  hooks: {
    before: [
      {
        matcher: (ctx) =>
          consume !== null &&
          Boolean(ctx.path && Object.hasOwn(CREDENTIAL_PATHS, ctx.path)),
        handler: createAuthMiddleware(async (ctx) => {
          if (!consume) return;
          const kind = CREDENTIAL_PATHS[ctx.path];
          const account = await accountOf(ctx, kind);
          if (account) {
            const scope = ctx.path.replace(/^\//, "");
            const result = await consume(
              await accountKey(scope, account),
              ACCOUNT_RULE,
            );
            if (!result.allowed) throw tooManyRequests(result.retryAfter);
          }
          const ip = ctx.headers?.get(TRUSTED_CLIENT_IP_HEADER) ?? null;
          const result = await consume(
            ipKey(ip, ctx.path),
            ip ? TRUSTED_IP_RULE : SHARED_RULE,
          );
          if (!result.allowed) throw tooManyRequests(result.retryAfter);
        }),
      },
    ],
  },
});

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
  // Rate-limit counters go through one atomic mutation. Only HTTP requests
  // (an action ctx) are ever rate-limited; other ctx kinds never reach it.
  const consume: Consume | null =
    "runMutation" in ctx
      ? (key, rule) =>
          ctx.runMutation(consumeRateLimitRef, {
            key,
            window: rule.window,
            max: rule.max,
          })
      : null;

  return betterAuth({
    baseURL: siteUrl,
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
    // Better Auth's own per-IP limiter covers every other endpoint (100 per
    // 10 s per trusted IP, or shared when there is none), through the same
    // atomic counter. Enabled explicitly because Better Auth only defaults it
    // on when NODE_ENV is "production". Credential endpoints are limited by
    // credentialRateLimit() instead.
    rateLimit: {
      enabled: true,
      ...(consume
        ? {
            customStorage: {
              get: async () => null,
              set: async () => {},
              consume: (key: string, rule: Rule) => consume(key, rule),
            },
          }
        : { storage: "memory" as const }),
      customRules: {
        ...Object.fromEntries(
          Object.keys(CREDENTIAL_PATHS).map((path) => [path, false as const]),
        ),
        // Never limit session reads and token/key fetches: they need a valid
        // session cookie (or serve public keys, fetched by the backend
        // itself), so throttling them protects nothing.
        "/get-session": false,
        "/convex/token": false,
        "/convex/jwks": false,
        "/convex/.well-known/openid-configuration": false,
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
      credentialRateLimit(consume),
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
