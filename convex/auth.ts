import { createClient, type GenericCtx } from "@convex-dev/better-auth";
import { convex } from "@convex-dev/better-auth/plugins";
import type { BetterAuthPlugin } from "better-auth";
import { betterAuth } from "better-auth/minimal";
import { twoFactor } from "better-auth/plugins";
import {
  TRUSTED_CLIENT_IP_HEADER,
  trustedClientIpHeaders,
} from "../lib/auth-client-ip";
import { components } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { query } from "./_generated/server";
import authConfig from "./auth.config";

const siteUrl = process.env.SITE_URL ?? "http://localhost:3000";

// Operators can lock an instance to existing users. Enforced here at the auth
// layer (not just hidden in the UI) so the sign-up endpoint itself is closed.
// NOTE: this is read from the *Convex backend* env — docker-entrypoint.sh must
// push GIGFIN_DISABLE_SIGNUP via `convex env set`, like the other backend vars.
const disableSignUp = process.env.GIGFIN_DISABLE_SIGNUP === "true";

// Verifies the client IP the Next.js auth route stamps on each request (see
// lib/auth-client-ip.ts) and exposes it to the rate limiter as
// TRUSTED_CLIENT_IP_HEADER. Plugins' onRequest hooks run before rate limiting.
// Requests without a valid stamp (the Convex site reached directly, or no
// GIGFIN_CLIENT_IP_HEADER configured on the app) carry no trusted IP, so they
// share one bucket per endpoint and can't choose their own by spoofing headers.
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

// Component client: bridges Convex <-> Better Auth and exposes helpers.
export const authComponent = createClient<DataModel>(components.betterAuth);

export const createAuth = (ctx: GenericCtx<DataModel>) =>
  betterAuth({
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
    // Throttle sign-in, sign-up, password change and two-factor verification
    // (Better Auth's built-in rules: 3 requests per 10 s per client IP; 100 per
    // 10 s elsewhere). Enabled explicitly because Better Auth only defaults it on
    // when NODE_ENV is "production", and stored in the database because each
    // Convex isolate has its own memory.
    rateLimit: {
      enabled: true,
      storage: "database",
      // Never limit session reads and token/key fetches: they need a valid
      // session cookie (or serve public keys, fetched by the backend itself),
      // so throttling them protects nothing, and without a trusted client IP
      // every user shares one bucket, which would cap the whole instance.
      customRules: {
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
    plugins: [
      trustedClientIp(),
      // TOTP two-factor (supported by the default component schema).
      twoFactor(),
      // Required for Convex compatibility — keep last.
      convex({ authConfig }),
    ],
  });

export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => authComponent.getAuthUser(ctx),
});
