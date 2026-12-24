// Auth rate-limit rules and the fixed-window counter they share (R1-02).
//
// Credential endpoints (sign-in, sign-up, password/email change, two-factor
// verification) are limited in two independent ways, checked in this order by
// the plugin in convex/auth.ts:
//
// 1. Per account, always: a key from the normalised email (sign-in, sign-up)
//    or the user id (two-factor, password/email change), whatever IP the
//    request claims. This is what stops brute force on one account.
// 2. Per client IP, only when the IP is trusted (signed by the Next.js route,
//    see lib/auth-client-ip.ts). Without a trusted IP every client shares one
//    bucket per endpoint, so that bucket gets a generous cap: it only slows
//    spraying across many accounts and never locks out a normal install.
//
// A request refused by (1) never counts against (2), so hammering one account
// can't use up the shared bucket that everybody else needs.

/** A limit: at most `max` requests per fixed window of `window` seconds. */
export type Rule = { window: number; max: number };

export const ACCOUNT_RULE: Rule = { window: 60, max: 5 };
export const TRUSTED_IP_RULE: Rule = { window: 10, max: 3 };
export const SHARED_RULE: Rule = { window: 60, max: 100 };

/** Better Auth paths with a credential limit, and how each names its account. */
export const CREDENTIAL_PATHS: Record<string, "email" | "user"> = {
  "/sign-in/email": "email",
  "/sign-up/email": "email",
  "/change-password": "user",
  "/change-email": "user",
  "/two-factor/verify-totp": "user",
  "/two-factor/verify-backup-code": "user",
  "/two-factor/verify-otp": "user",
  // These re-check the password of a signed-in user.
  "/two-factor/enable": "user",
  "/two-factor/disable": "user",
  "/two-factor/get-totp-uri": "user",
  "/two-factor/generate-backup-codes": "user",
};

/** Stored counter: `lastRequest` is the start of the current window (ms). */
export type Counter = { count: number; lastRequest: number };

export type Decision = {
  allowed: boolean;
  /** Seconds until the window resets, when refused. */
  retryAfter: number | null;
  /** The counter to store, or null to leave it unchanged. */
  next: Counter | null;
};

/**
 * One step of a fixed-window counter. Refused requests don't touch the
 * counter, so the window always ends on time.
 */
export function decide(
  current: Counter | null,
  rule: Rule,
  now: number,
): Decision {
  const windowMs = rule.window * 1000;
  if (!current || now - current.lastRequest >= windowMs) {
    return {
      allowed: true,
      retryAfter: null,
      next: { count: 1, lastRequest: now },
    };
  }
  if (current.count >= rule.max) {
    return {
      allowed: false,
      retryAfter: Math.max(
        1,
        Math.ceil((current.lastRequest + windowMs - now) / 1000),
      ),
      next: null,
    };
  }
  return {
    allowed: true,
    retryAfter: null,
    next: { count: current.count + 1, lastRequest: current.lastRequest },
  };
}

/** Emails compare case- and whitespace-insensitively for the account key. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Storage key for an account limit; the account id is hashed, not stored. */
export async function accountKey(scope: string, id: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(id),
  );
  const hex = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `account|${scope}|${hex.slice(0, 32)}`;
}

/** Storage key for an IP (or shared, when `ip` is null) limit on `path`. */
export function ipKey(ip: string | null, path: string): string {
  return ip ? `ip|${ip}|${path}` : `no-trusted-ip|${path}`;
}
