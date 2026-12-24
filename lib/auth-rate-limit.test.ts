import { describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_BACKSTOP_RULE,
  ACCOUNT_IP_RULE,
  ACCOUNT_RULE,
  betterAuthLog,
  checksFor,
  decide,
  emailAccount,
  IP_FAILURE_RULE,
  isWriteConflict,
  type Rule,
  refund,
  retryOnConflict,
} from "./auth-rate-limit";

const rule: Rule = { window: 10, max: 2 };

describe("decide (fixed window)", () => {
  it("allows up to max per window, then refuses until the window ends", () => {
    const a = decide(null, rule, 1_000);
    expect(a).toMatchObject({
      allowed: true,
      next: { count: 1, lastRequest: 1_000 },
    });
    const b = decide(a.next, rule, 2_000);
    expect(b).toMatchObject({
      allowed: true,
      next: { count: 2, lastRequest: 1_000 },
    });
    expect(decide(b.next, rule, 3_000)).toEqual({
      allowed: false,
      retryAfter: 8,
      next: null,
    });
    // A refused request doesn't extend the window.
    expect(decide(b.next, rule, 11_000)).toMatchObject({
      allowed: true,
      next: { count: 1, lastRequest: 11_000 },
    });
  });

  it("never reports a zero retry-after", () => {
    expect(decide({ count: 2, lastRequest: 0 }, rule, 9_999).retryAfter).toBe(
      1,
    );
  });
});

describe("refund", () => {
  it("gives back one unit in the same window only", () => {
    expect(refund({ count: 2, lastRequest: 5 }, 5)).toEqual({
      count: 1,
      lastRequest: 5,
    });
    expect(refund({ count: 2, lastRequest: 9 }, 5)).toBeNull();
    expect(refund({ count: 0, lastRequest: 5 }, 5)).toBeNull();
    expect(refund(null, 5)).toBeNull();
  });
});

describe("keys", () => {
  it("accepts only email-shaped account keys, normalised", () => {
    expect(emailAccount("  Me@Example.COM ")).toBe("me@example.com");
    for (const junk of [undefined, 42, "", "not-an-email", "a b@c", "@x"]) {
      expect(emailAccount(junk)).toBeNull();
    }
  });

  it("uses one per-account counter without a trusted IP", async () => {
    const checks = await checksFor("password", "me@example.com", null);
    expect(checks).toHaveLength(1);
    expect(checks[0].rule).toBe(ACCOUNT_RULE);
    expect(checks[0].key).not.toContain("example");
  });

  it("uses (account, IP), the account backstop and the IP cap with one", async () => {
    const checks = await checksFor("password", "me@example.com", "203.0.113.7");
    expect(checks.map((c) => c.rule)).toEqual([
      ACCOUNT_IP_RULE,
      ACCOUNT_BACKSTOP_RULE,
      IP_FAILURE_RULE,
    ]);
    const other = await checksFor("password", "me@example.com", "198.51.100.1");
    expect(other[0].key).not.toBe(checks[0].key);
    expect(other[1].key).toBe(checks[1].key);
    expect(
      (await checksFor("second-factor", "me@example.com", null))[0].key,
    ).not.toBe((await checksFor("password", "me@example.com", null))[0].key);
  });
});

describe("retryOnConflict", () => {
  const conflict = new Error(
    'Documents read from or written to the "rateLimit" table changed while this mutation was being run',
  );

  it("retries write conflicts with a backoff, then succeeds", async () => {
    let calls = 0;
    const sleep = vi.fn(async (_ms: number) => {});
    const result = await retryOnConflict(
      async () => {
        calls++;
        if (calls < 3) throw conflict;
        return "ok";
      },
      { delaysMs: [10, 20, 40], sleep },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([10, 20]);
  });

  it("gives up after the last delay, and never retries other errors", async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    await expect(
      retryOnConflict(
        async () => {
          throw conflict;
        },
        { delaysMs: [1, 2], sleep },
      ),
    ).rejects.toBe(conflict);
    expect(sleep).toHaveBeenCalledTimes(2);
    let calls = 0;
    await expect(
      retryOnConflict(
        async () => {
          calls++;
          throw new Error("boom");
        },
        { delaysMs: [1, 2], sleep },
      ),
    ).rejects.toThrow("boom");
    expect(calls).toBe(1);
    expect(isWriteConflict(conflict)).toBe(true);
    expect(isWriteConflict(new Error("boom"))).toBe(false);
  });
});

describe("betterAuthLog", () => {
  it("replaces Better Auth's shared-bucket warning with an accurate one", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    betterAuthLog(
      "warn",
      "Rate limiting could not determine a client IP and is falling back to a single shared per-path bucket. Ensure …",
    );
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).not.toMatch(/shared per-path bucket/);
    expect(line).toMatch(/GIGFIN_CLIENT_IP_HEADER/);
    expect(line).toMatch(/per-account/);
    warn.mockRestore();
  });

  it("passes other messages through at their level", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    betterAuthLog("error", "something broke", 42);
    expect(error).toHaveBeenCalledWith("[Better Auth]: something broke", 42);
    error.mockRestore();
  });
});
