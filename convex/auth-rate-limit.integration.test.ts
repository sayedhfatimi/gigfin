// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// Better Auth rate limiting (R1-02 / RX-02): repeated bad sign-ins are throttled
// per trusted client IP, and a client can't dodge the limit by spoofing headers.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_IP_HEADER,
  CLIENT_IP_SIGNATURE_HEADER,
  signClientIp,
  TRUSTED_CLIENT_IP_HEADER,
} from "../lib/auth-client-ip";
import betterAuthSchema from "../node_modules/@convex-dev/better-auth/dist/component/schema.js";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const betterAuthModules = import.meta.glob(
  "../node_modules/@convex-dev/better-auth/dist/component/**/*.js",
);

const SECRET = "test-secret-for-rate-limit-0123456789abcdef";
const ORIGIN = "http://localhost:3000";
const EMAIL = "rate-limit@example.com";

function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  return t;
}

type T = ReturnType<typeof setup>;

const post = (t: T, path: string, body: unknown, headers: HeadersInit = {}) =>
  t.fetch(`/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: JSON.stringify(body),
  });

const badSignIn = (t: T, headers: HeadersInit = {}) =>
  post(
    t,
    "/sign-in/email",
    { email: EMAIL, password: "wrong-password" },
    headers,
  );

async function signedHeaders(ip: string): Promise<Record<string, string>> {
  return {
    [CLIENT_IP_HEADER]: ip,
    [CLIENT_IP_SIGNATURE_HEADER]: await signClientIp(SECRET, ip),
  };
}

async function statuses(n: number, make: (i: number) => Promise<Response>) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push((await make(i)).status);
  return out;
}

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  vi.stubEnv("SITE_URL", ORIGIN);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("auth rate limiting", () => {
  it("throttles repeated bad sign-ins from one client IP", async () => {
    const t = setup();
    const signUp = await post(t, "/sign-up/email", {
      email: EMAIL,
      password: "correct-horse-battery",
      name: "Rate Limit",
    });
    expect(signUp.status).toBe(200);

    const a = await signedHeaders("203.0.113.7");
    // Default sign-in rule: 3 requests per 10 s window, then 429.
    expect(await statuses(5, () => badSignIn(t, a))).toEqual([
      401, 401, 401, 429, 429,
    ]);

    // A different client keeps its own bucket.
    const b = await signedHeaders("198.51.100.20");
    expect((await badSignIn(t, b)).status).toBe(401);
  });

  it("ignores spoofed, unsigned client IP headers", async () => {
    const t = setup();
    // A caller that reaches the Convex site directly (or forges the proxy's
    // headers) rotates every IP header it can think of on each attempt.
    const results = await statuses(5, async (i) =>
      badSignIn(t, {
        "x-forwarded-for": `192.0.2.${i + 1}`,
        "x-real-ip": `192.0.2.${i + 1}`,
        [CLIENT_IP_HEADER]: `192.0.2.${i + 1}`,
        [CLIENT_IP_SIGNATURE_HEADER]: "00".repeat(32),
        [TRUSTED_CLIENT_IP_HEADER]: `192.0.2.${i + 1}`,
      }),
    );
    // All land in one shared bucket, so the limit still bites.
    expect(results.slice(3)).toEqual([429, 429]);
  });

  it("never throttles session reads and token/key fetches", async () => {
    const t = setup();
    // No trusted IP (the default without GIGFIN_CLIENT_IP_HEADER): every
    // client shares one bucket, so a limit here would cap the whole instance.
    for (const path of [
      "/get-session",
      "/convex/token",
      "/convex/jwks",
      "/convex/.well-known/openid-configuration",
    ]) {
      const results = await statuses(105, () =>
        t.fetch(`/api/auth${path}`, { headers: { origin: ORIGIN } }),
      );
      expect(results.filter((s) => s === 429)).toEqual([]);
    }
  });

  it("rate-limits two-factor verification too", async () => {
    const t = setup();
    const a = await signedHeaders("203.0.113.9");
    const results = await statuses(5, () =>
      post(t, "/two-factor/verify-totp", { code: "000000" }, a),
    );
    expect(results.slice(3)).toEqual([429, 429]);
  });
});
