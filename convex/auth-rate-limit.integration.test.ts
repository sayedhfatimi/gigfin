// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// Auth rate limiting (R1-02 / RX-02). Only failed credential attempts count.
// Without a trusted client IP there is no shared bucket at all, only a
// per-account limit; with one, the limit is per (account, IP) plus a
// per-account backstop and a per-IP cap. Nobody can lock out other users.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_IP_HEADER,
  CLIENT_IP_SIGNATURE_HEADER,
  signClientIp,
  TRUSTED_CLIENT_IP_HEADER,
} from "../lib/auth-client-ip";
import {
  ACCOUNT_BACKSTOP_RULE,
  ACCOUNT_IP_RULE,
  ACCOUNT_RULE,
  IP_FAILURE_RULE,
  PRUNE_MARKER_KEY,
  SIGN_UP_IP_RULE,
} from "../lib/auth-rate-limit";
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
  "x-forwarded-for": `192.0.2.${(i % 250) + 1}`,
  "x-real-ip": `192.0.2.${(i % 250) + 1}`,
  [CLIENT_IP_HEADER]: `192.0.2.${(i % 250) + 1}`,
  [CLIENT_IP_SIGNATURE_HEADER]: "00".repeat(32),
  [TRUSTED_CLIENT_IP_HEADER]: `192.0.2.${(i % 250) + 1}`,
});

async function statuses(n: number, make: (i: number) => Promise<Response>) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push((await make(i)).status);
  return out;
}

const fails = (n: number) => Array(n).fill(401);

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

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  vi.stubEnv("SITE_URL", ORIGIN);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("without a trusted client IP", () => {
  it("limits failed sign-ins per account, whatever headers are spoofed", async () => {
    const t = setup();
    await signUp(t);
    const results = await statuses(ACCOUNT_RULE.max + 2, (i) =>
      badSignIn(t, spoofed(i)),
    );
    expect(results).toEqual([...fails(ACCOUNT_RULE.max), 429, 429]);
  });

  it("never counts successful sign-ins", async () => {
    const t = setup();
    await signUp(t);
    const ok = await statuses(ACCOUNT_RULE.max * 2, () =>
      signIn(t, EMAIL, PASSWORD),
    );
    expect(ok.every((s) => s === 200)).toBe(true);
    // The full failure budget is still there.
    expect(await statuses(ACCOUNT_RULE.max + 1, () => badSignIn(t))).toEqual([
      ...fails(ACCOUNT_RULE.max),
      429,
    ]);
  });

  it("normalises the email", async () => {
    const t = setup();
    await signUp(t);
    const variants = [EMAIL, EMAIL.toUpperCase(), ` ${EMAIL} `];
    const results = await statuses(ACCOUNT_RULE.max + 1, (i) =>
      signIn(t, variants[i % variants.length], "wrong"),
    );
    expect(results.at(-1)).toBe(429);
  });

  it("has no shared bucket: floods can't lock out another user", async () => {
    const t = setup();
    await signUp(t);
    await signUp(t, "attacker@example.com");
    const attacker = cookieHeader(
      await signIn(t, "attacker@example.com", PASSWORD),
    );
    const flood = [
      // Empty bodies and junk emails: no account key, nothing is counted.
      ...(await statuses(120, () => post(t, "/sign-in/email", {}))),
      ...(await statuses(120, (i) =>
        signIn(t, `fake-${i}@example.com`, "guess", spoofed(i)),
      )),
      ...(await statuses(120, () =>
        post(t, "/sign-out", {}, { cookie: attacker }),
      )),
      ...(await statuses(120, () =>
        post(t, "/revoke-sessions", {}, { cookie: attacker }),
      )),
    ];
    expect(flood).not.toContain(429);
    expect((await signIn(t, EMAIL, PASSWORD)).status).toBe(200);
  }, 120_000);

  it("limits two-factor codes per account", async () => {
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
    const results = await statuses(ACCOUNT_RULE.max + 1, (i) =>
      post(
        t,
        i % 2 ? "/two-factor/verify-backup-code" : "/two-factor/verify-totp",
        { code: "000000" },
        { cookie, ...spoofed(i) },
      ),
    );
    expect(results.slice(0, ACCOUNT_RULE.max)).not.toContain(429);
    expect(results.at(-1)).toBe(429);
  });

  it("shares one password budget across password-checking endpoints", async () => {
    const t = setup();
    const cookie = cookieHeader(await signUp(t));
    const attempts = [
      () =>
        post(
          t,
          "/change-password",
          { currentPassword: "wrong", newPassword: "another-long-password" },
          { cookie },
        ),
      () => post(t, "/verify-password", { password: "wrong" }, { cookie }),
      () => post(t, "/two-factor/enable", { password: "wrong" }, { cookie }),
    ];
    const results = await statuses(ACCOUNT_RULE.max + 1, (i) =>
      attempts[i % attempts.length](),
    );
    expect(results.slice(0, ACCOUNT_RULE.max)).not.toContain(429);
    expect(results.at(-1)).toBe(429);
  });
});

describe("with a trusted client IP", () => {
  it("an attacker's IP can't block the real user's IP", async () => {
    const t = setup();
    await signUp(t);
    const attacker = await signedHeaders("198.51.100.66");
    expect(
      await statuses(ACCOUNT_IP_RULE.max + 2, () => badSignIn(t, attacker)),
    ).toEqual([...fails(ACCOUNT_IP_RULE.max), 429, 429]);
    const victim = await signedHeaders("203.0.113.7");
    expect((await signIn(t, EMAIL, PASSWORD, victim)).status).toBe(200);
  });

  it("a per-account backstop catches guesses spread over many IPs", async () => {
    const t = setup();
    await signUp(t);
    const max = ACCOUNT_BACKSTOP_RULE.max;
    const results = await statuses(max + 1, async (i) =>
      badSignIn(t, await signedHeaders(`10.${i >> 8}.${i & 255}.1`)),
    );
    expect(results).toEqual([...fails(max), 429]);
  }, 60_000);

  it("a refusal in one layer doesn't use up another layer's budget", async () => {
    const t = setup();
    await signUp(t);
    const a = await signedHeaders("198.51.100.1");
    // Many refused attempts from one IP: only the first 5 failures count
    // toward the account backstop.
    await statuses(ACCOUNT_IP_RULE.max + 20, () => badSignIn(t, a));
    const rest = ACCOUNT_BACKSTOP_RULE.max - ACCOUNT_IP_RULE.max;
    const results = await statuses(rest + 1, async (i) =>
      badSignIn(t, await signedHeaders(`10.1.${i}.1`)),
    );
    expect(results).toEqual([...fails(rest), 429]);
  }, 60_000);

  it("caps failures per IP across accounts", async () => {
    const t = setup();
    const ip = await signedHeaders("198.51.100.200");
    const results = await statuses(IP_FAILURE_RULE.max + 1, (i) =>
      signIn(t, `spray-${i}@example.com`, "guess", ip),
    );
    expect(results).toEqual([...fails(IP_FAILURE_RULE.max), 429]);
    // Another client is unaffected.
    const other = await signedHeaders("203.0.113.8");
    expect((await signIn(t, "spray-0@example.com", "x", other)).status).toBe(
      401,
    );
  }, 60_000);
});

describe("trusted IP normalisation and sign-ups", () => {
  it("groups IPv6 addresses by /64 and maps IPv4-mapped addresses to IPv4", async () => {
    const t = setup();
    await signUp(t);
    // One host rotating through its /64.
    const v6 = await statuses(ACCOUNT_IP_RULE.max + 1, async (i) =>
      badSignIn(
        t,
        await signedHeaders(`2001:db8:1:2::${(i + 1).toString(16)}`),
      ),
    );
    expect(v6).toEqual([...fails(ACCOUNT_IP_RULE.max), 429]);
    // ::ffff:a.b.c.d is the same client as a.b.c.d.
    const t2 = setup();
    await signUp(t2);
    const mapped = await statuses(ACCOUNT_IP_RULE.max + 1, async (i) =>
      badSignIn(
        t2,
        await signedHeaders(i % 2 ? "::ffff:203.0.113.7" : "203.0.113.7"),
      ),
    );
    expect(mapped).toEqual([...fails(ACCOUNT_IP_RULE.max), 429]);
  });

  it("limits every sign-up per trusted IP, successful or not", async () => {
    const t = setup();
    const ip = await signedHeaders("198.51.100.150");
    const results = await statuses(SIGN_UP_IP_RULE.max + 1, (i) =>
      post(
        t,
        "/sign-up/email",
        { email: `new-${i}@example.com`, password: PASSWORD, name: "N" },
        ip,
      ),
    );
    expect(results).toEqual([...Array(SIGN_UP_IP_RULE.max).fill(200), 429]);
    // Another client can still sign up.
    const other = await signedHeaders("203.0.113.150");
    expect(
      (
        await post(
          t,
          "/sign-up/email",
          { email: "other-new@example.com", password: PASSWORD, name: "N" },
          other,
        )
      ).status,
    ).toBe(200);
  });

  it("adds no sign-up limit without a trusted IP", async () => {
    const t = setup();
    const results = await statuses(SIGN_UP_IP_RULE.max + 3, (i) =>
      post(t, "/sign-up/email", {
        email: `open-${i}@example.com`,
        password: PASSWORD,
        name: "N",
      }),
    );
    expect(results.every((s) => s === 200)).toBe(true);
  });
});

describe("housekeeping", () => {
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

  it("prunes expired counters in one scheduled job, not inline", async () => {
    vi.useFakeTimers();
    const t = setup();
    await signUp(t);
    await statuses(4, (i) => signIn(t, `prune-${i}@example.com`, "guess"));
    const pending = await t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect(),
    );
    expect(
      pending.filter(
        (f) => f.name.includes("pruneRateLimits") && f.state.kind === "pending",
      ),
    ).toHaveLength(1);
    const keys = async () =>
      (
        (await t.run((ctx) =>
          ctx.runQuery(components.betterAuth.adapter.findMany, {
            model: "rateLimit",
            paginationOpts: { numItems: 100, cursor: null },
          }),
        )) as { page: { key: string }[] }
      ).page.map((r) => r.key);
    expect((await keys()).length).toBeGreaterThan(4);
    // Long after every window has closed, the job removes the counters and
    // its own marker.
    vi.advanceTimersByTime(3 * 60 * 60 * 1000);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await keys()).toEqual([]);
    expect(PRUNE_MARKER_KEY).toMatch(/prune/);
  });

  it("records the best available address on the session for display", async () => {
    const t = setup();
    await signUp(t);
    const plain = await signIn(t, EMAIL, PASSWORD, {
      "x-forwarded-for": "198.51.100.9, 10.0.0.1",
    });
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
