// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// Auth rate limiting (R1-02 / RX-02): brute force on one account is throttled
// whatever IP the attacker claims, a trusted client IP gets its own bucket, and
// nobody can lock everyone else out (there is no small shared bucket).
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_IP_HEADER,
  CLIENT_IP_SIGNATURE_HEADER,
  signClientIp,
  TRUSTED_CLIENT_IP_HEADER,
} from "../lib/auth-client-ip";
import { ACCOUNT_RULE, SHARED_RULE } from "../lib/auth-rate-limit";
import betterAuthSchema from "../node_modules/@convex-dev/better-auth/dist/component/schema.js";
import { components } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const betterAuthModules = import.meta.glob(
  "../node_modules/@convex-dev/better-auth/dist/component/**/*.js",
);

const SECRET = "test-secret-for-rate-limit-0123456789abcdef";
const ORIGIN = "http://localhost:3000";
const EMAIL = "rate-limit@example.com";
const PASSWORD = "correct-horse-battery";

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

const signIn = (
  t: T,
  email: string,
  password: string,
  headers: HeadersInit = {},
) => post(t, "/sign-in/email", { email, password }, headers);

const badSignIn = (t: T, headers: HeadersInit = {}) =>
  signIn(t, EMAIL, "wrong-password", headers);

async function signedHeaders(ip: string): Promise<Record<string, string>> {
  return {
    [CLIENT_IP_HEADER]: ip,
    [CLIENT_IP_SIGNATURE_HEADER]: await signClientIp(SECRET, ip),
  };
}

// Every header an attacker might rotate to look like a new client.
const spoofed = (i: number) => ({
  "x-forwarded-for": `192.0.2.${i + 1}`,
  "x-real-ip": `192.0.2.${i + 1}`,
  [CLIENT_IP_HEADER]: `192.0.2.${i + 1}`,
  [CLIENT_IP_SIGNATURE_HEADER]: "00".repeat(32),
  [TRUSTED_CLIENT_IP_HEADER]: `192.0.2.${i + 1}`,
});

async function statuses(n: number, make: (i: number) => Promise<Response>) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push((await make(i)).status);
  return out;
}

function cookieHeader(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

async function signUp(t: T, email = EMAIL) {
  const res = await post(t, "/sign-up/email", {
    email,
    password: PASSWORD,
    name: "Rate Limit",
  });
  expect(res.status).toBe(200);
  return res;
}

const ACCOUNT_MAX = ACCOUNT_RULE.max;

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  vi.stubEnv("SITE_URL", ORIGIN);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("auth rate limiting", () => {
  it("throttles repeated bad sign-ins from one trusted client IP", async () => {
    const t = setup();
    await signUp(t);
    const a = await signedHeaders("203.0.113.7");
    // Per trusted IP: 3 requests per 10 s on credential endpoints.
    expect(await statuses(5, () => badSignIn(t, a))).toEqual([
      401, 401, 401, 429, 429,
    ]);
    // A different client keeps its own IP bucket.
    const b = await signedHeaders("198.51.100.20");
    expect((await signIn(t, "other@example.com", "x", b)).status).toBe(401);
  });

  it("throttles brute force on one account whatever IP is claimed", async () => {
    const t = setup();
    await signUp(t);
    // Signed (trusted) IPs that change on every attempt.
    const signed = await statuses(ACCOUNT_MAX + 2, async (i) =>
      badSignIn(t, await signedHeaders(`203.0.113.${i + 10}`)),
    );
    expect(signed).toEqual([...Array(ACCOUNT_MAX).fill(401), 429, 429]);
    // And the account limit also applies to unsigned, spoofed headers.
    const t2 = setup();
    await signUp(t2);
    const unsigned = await statuses(ACCOUNT_MAX + 2, (i) =>
      badSignIn(t2, spoofed(i)),
    );
    expect(unsigned).toEqual([...Array(ACCOUNT_MAX).fill(401), 429, 429]);
  });

  it("normalises the email for the account limit", async () => {
    const t = setup();
    await signUp(t);
    const variants = [EMAIL, EMAIL.toUpperCase(), ` ${EMAIL} `];
    const results = await statuses(ACCOUNT_MAX + 1, (i) =>
      signIn(t, variants[i % variants.length], "wrong", spoofed(i)),
    );
    expect(results.at(-1)).toBe(429);
  });

  it("can't be used to lock other users out (no trusted IP)", async () => {
    const t = setup();
    await signUp(t);
    // An attacker hammers a non-existent account far past every limit.
    const attack = await statuses(40, () =>
      signIn(t, "nobody@example.com", "guess", spoofed(0)),
    );
    expect(attack).toContain(429);
    // A real user, also without a trusted IP, still gets in.
    expect((await signIn(t, EMAIL, PASSWORD)).status).toBe(200);
  });

  it("can't be used to lock other users out (trusted IPs)", async () => {
    const t = setup();
    await signUp(t);
    await statuses(40, async (i) =>
      signIn(
        t,
        "nobody@example.com",
        "guess",
        await signedHeaders(`198.51.100.${i + 1}`),
      ),
    );
    const victim = await signedHeaders("203.0.113.99");
    expect((await signIn(t, EMAIL, PASSWORD, victim)).status).toBe(200);
  });

  it("caps requests without a trusted IP generously, per endpoint", async () => {
    const t = setup();
    // Spraying distinct accounts passes the per-account limit; only the
    // shared no-trusted-IP cap stops it, and only after SHARED_RULE.max.
    const results = await statuses(SHARED_RULE.max + 1, (i) =>
      signIn(t, `spray-${i}@example.com`, "guess", spoofed(i)),
    );
    expect(results.slice(0, SHARED_RULE.max).every((s) => s === 401)).toBe(
      true,
    );
    expect(results.at(-1)).toBe(429);
  }, 60_000);

  it("throttles two-factor verification per account", async () => {
    const t = setup();
    await signUp(t);
    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "user",
          where: [{ field: "email", value: EMAIL }],
          update: { twoFactorEnabled: true },
        },
      });
    });
    const first = await signIn(t, EMAIL, PASSWORD);
    expect(await first.json()).toMatchObject({ twoFactorRedirect: true });
    const cookie = cookieHeader(first);
    expect(cookie).toMatch(/two_factor=/);
    const results = await statuses(ACCOUNT_MAX + 1, async (i) =>
      post(
        t,
        "/two-factor/verify-totp",
        { code: "000000" },
        { cookie, ...(await signedHeaders(`203.0.113.${i + 50}`)) },
      ),
    );
    expect(results.slice(0, ACCOUNT_MAX)).not.toContain(429);
    expect(results.at(-1)).toBe(429);
  });

  it("throttles password changes per account", async () => {
    const t = setup();
    const cookie = cookieHeader(await signUp(t));
    const results = await statuses(ACCOUNT_MAX + 1, async (i) =>
      post(
        t,
        "/change-password",
        { currentPassword: "wrong", newPassword: "another-long-password" },
        { cookie, ...(await signedHeaders(`203.0.113.${i + 80}`)) },
      ),
    );
    expect(results.slice(0, ACCOUNT_MAX)).not.toContain(429);
    expect(results.at(-1)).toBe(429);
  });

  it("never throttles session reads and token/key fetches", async () => {
    const t = setup();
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

  it("records the best available address on the session for display", async () => {
    const t = setup();
    await signUp(t);
    // No trusted IP: fall back to the forwarded address the app saw.
    const plain = await signIn(t, EMAIL, PASSWORD, {
      "x-forwarded-for": "198.51.100.9, 10.0.0.1",
    });
    // Trusted IP: that wins.
    await signIn(t, EMAIL, PASSWORD, {
      "x-forwarded-for": "10.9.9.9",
      ...(await signedHeaders("203.0.113.5")),
    });
    const list = await t.fetch("/api/auth/list-sessions", {
      headers: { origin: ORIGIN, cookie: cookieHeader(plain) },
    });
    const ips = ((await list.json()) as { ipAddress?: string }[]).map(
      (s) => s.ipAddress,
    );
    expect(ips).toContain("198.51.100.9");
    expect(ips).toContain("203.0.113.5");
  });
});
