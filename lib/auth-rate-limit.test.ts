import { describe, expect, it } from "vitest";
import {
  accountKey,
  decide,
  ipKey,
  normaliseEmail,
  type Rule,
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
    const c = decide(b.next, rule, 3_000);
    expect(c).toEqual({ allowed: false, retryAfter: 8, next: null });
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

describe("keys", () => {
  it("normalises emails and hashes account ids", async () => {
    expect(normaliseEmail("  Me@Example.COM ")).toBe("me@example.com");
    const key = await accountKey("sign-in", "me@example.com");
    expect(key).toMatch(/^account\|sign-in\|[0-9a-f]{32}$/);
    expect(key).not.toContain("example");
    expect(await accountKey("sign-in", "me@example.com")).toBe(key);
    expect(await accountKey("sign-up", "me@example.com")).not.toBe(key);
  });

  it("separates trusted IPs from the shared bucket", () => {
    expect(ipKey("203.0.113.7", "/sign-in/email")).toBe(
      "ip|203.0.113.7|/sign-in/email",
    );
    expect(ipKey(null, "/sign-in/email")).toBe("no-trusted-ip|/sign-in/email");
  });
});
