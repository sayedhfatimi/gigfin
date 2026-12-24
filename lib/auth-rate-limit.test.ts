import { describe, expect, it } from "vitest";
import {
  ACCOUNT_BACKSTOP_RULE,
  ACCOUNT_IP_RULE,
  ACCOUNT_RULE,
  checksFor,
  decide,
  emailAccount,
  IP_FAILURE_RULE,
  type Rule,
  refund,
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
