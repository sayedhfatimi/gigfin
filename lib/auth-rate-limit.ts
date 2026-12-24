// Auth rate-limit rules and the fixed-window counter they share (R1-02).
//
// Only FAILED attempts on credential endpoints (those that check a password or
// a second-factor code) count: the plugin in convex/auth.ts reserves one unit
// atomically before the attempt and refunds it when the attempt succeeds.
//
// - No trusted client IP: clients can't be told apart, so there is no shared
//   bucket anywhere. Only the per-account limit applies (ACCOUNT_RULE). Anyone
//   who knows an email address can keep that one account throttled; nobody
//   else is affected (the accepted trade-off).
// - Trusted client IP (signed by the Next.js route, lib/auth-client-ip.ts):
//   per (account, IP) (ACCOUNT_IP_RULE), so an attacker elsewhere can't block
//   the real user's IP; a per-account backstop across all IPs
//   (ACCOUNT_BACKSTOP_RULE) against guesses spread over many IPs; and a cap on
//   failures per IP across accounts (IP_FAILURE_RULE) against spraying.
//
// All the layers for one attempt are checked and counted in one transaction,
// and nothing is counted when any layer refuses, so a refusal in one layer
// never uses up another layer's budget. Requests with no usable account key
// (no or invalid email, no session/cookie user) count nothing.

/** A limit: at most `max` failures per fixed window of `window` seconds. */
export type Rule = { window: number; max: number };

export const ACCOUNT_RULE: Rule = { window: 60, max: 5 };
export const ACCOUNT_IP_RULE: Rule = { window: 60, max: 5 };
export const ACCOUNT_BACKSTOP_RULE: Rule = { window: 15 * 60, max: 30 };
export const IP_FAILURE_RULE: Rule = { window: 60, max: 20 };
/** Every sign-up attempt (not only failures) per trusted IP. */
export const SIGN_UP_IP_RULE: Rule = { window: 60 * 60, max: 5 };

/** Longest window in use: counters older than twice this are dead. */
export const LONGEST_WINDOW_S = Math.max(
  ACCOUNT_RULE.window,
  ACCOUNT_IP_RULE.window,
  ACCOUNT_BACKSTOP_RULE.window,
  IP_FAILURE_RULE.window,
  SIGN_UP_IP_RULE.window,
  10,
);

/** Row key that marks a pending prune job (see convex/auth.ts). */
export const PRUNE_MARKER_KEY = "gigfin|prune-pending";

type Credential = {
  /** How the request names its account. */
  by: "email" | "user";
  /**
   * Failure budgets are per (scope, account key). Sign-in is keyed by the
   * email and the session endpoints by the user id, so those two never share
   * a budget; endpoints with the same scope and the same kind of key do (all
   * the signed-in password checks, or the two-factor code checks).
   */
  scope: "password" | "second-factor" | "sign-up" | "change-email";
};

/**
 * Better Auth 1.6 endpoints that check a password or a second-factor code (or
 * create an account), and how each names its account. Sign-up is special: see
 * SIGN_UP_PATH.
 */
export const CREDENTIAL_PATHS: Record<string, Credential> = {
  "/sign-in/email": { by: "email", scope: "password" },
  "/sign-up/email": { by: "email", scope: "sign-up" },
  "/change-password": { by: "user", scope: "password" },
  "/verify-password": { by: "user", scope: "password" },
  "/delete-user": { by: "user", scope: "password" },
  "/change-email": { by: "user", scope: "change-email" },
  "/two-factor/enable": { by: "user", scope: "password" },
  "/two-factor/disable": { by: "user", scope: "password" },
  "/two-factor/get-totp-uri": { by: "user", scope: "password" },
  "/two-factor/generate-backup-codes": { by: "user", scope: "password" },
  "/two-factor/verify-totp": { by: "user", scope: "second-factor" },
  "/two-factor/verify-backup-code": { by: "user", scope: "second-factor" },
  "/two-factor/verify-otp": { by: "user", scope: "second-factor" },
};

/**
 * Sign-ups count every attempt, successful or not, per trusted IP
 * (SIGN_UP_IP_RULE) and are never refunded. Without a trusted IP there is no
 * sign-up limit (clients can't be told apart); the operator's sign-up lock
 * (GIGFIN_DISABLE_SIGNUP) is the control there.
 */
export const SIGN_UP_PATH = "/sign-up/email";

/** Stored counter: `lastRequest` is the start of the current window (ms). */
export type Counter = { count: number; lastRequest: number };

export type Decision = {
  allowed: boolean;
  /** Seconds until the window resets, when refused. */
  retryAfter: number | null;
  /** The counter to store if every layer allows the attempt. */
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

/**
 * Give back one unit taken in the window that started at `windowStart`, or
 * nothing if that window has since been replaced or is already empty.
 */
export function refund(
  current: Counter | null,
  windowStart: number,
): Counter | null {
  if (!current || current.lastRequest !== windowStart || current.count < 1) {
    return null;
  }
  return { count: current.count - 1, lastRequest: current.lastRequest };
}

/** Emails compare case- and whitespace-insensitively for the account key. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

// A loose shape check: enough to refuse junk as an account key (so it counts
// nothing), not a full RFC 5322 parser.
const EMAIL = /^[^\s@]+@[^\s@]+$/;

/** The normalised email if it looks like one, else null. */
export function emailAccount(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = normaliseEmail(value);
  return email.length <= 320 && EMAIL.test(email) ? email : null;
}

async function hash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  )
    .join("")
    .slice(0, 32);
}

export type Check = { key: string; rule: Rule };

/**
 * The counters one failed attempt on `scope` for `account` uses, given the
 * trusted client IP (or null). Account ids are hashed, not stored.
 */
export async function checksFor(
  scope: string,
  account: string,
  ip: string | null,
): Promise<Check[]> {
  const id = await hash(`${scope}|${account}`);
  if (!ip) return [{ key: `account|${id}`, rule: ACCOUNT_RULE }];
  return [
    { key: `account-ip|${id}|${ip}`, rule: ACCOUNT_IP_RULE },
    { key: `account-all|${id}`, rule: ACCOUNT_BACKSTOP_RULE },
    { key: `ip|${ip}`, rule: IP_FAILURE_RULE },
  ];
}

/** The counter one sign-up attempt from a trusted IP uses. */
export function signUpChecks(ip: string): Check[] {
  return [{ key: `sign-up-ip|${ip}`, rule: SIGN_UP_IP_RULE }];
}

/** Convex's error when a mutation keeps conflicting with concurrent writes. */
export function isWriteConflict(error: unknown): boolean {
  return (
    error instanceof Error &&
    /OptimisticConcurrencyControl|changed while this mutation was being run/i.test(
      error.message,
    )
  );
}

/**
 * Runs `fn`, retrying it after each delay in `delaysMs` while it fails with a
 * write conflict. Other errors, and the last conflict, are rethrown.
 */
export async function retryOnConflict<T>(
  fn: () => Promise<T>,
  {
    delaysMs = [50, 150, 400],
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  }: { delaysMs?: number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!isWriteConflict(error) || attempt >= delaysMs.length) throw error;
      await sleep(delaysMs[attempt]);
    }
  }
}

const NO_CLIENT_IP_WARNING = /could not determine a client IP/i;

/**
 * Better Auth's log handler. Its one-time "falling back to a single shared
 * per-path bucket" warning isn't true here (requests without a trusted IP get
 * no IP limit at all), so it is replaced by an accurate line; everything else
 * is printed as Better Auth would.
 */
export function betterAuthLog(
  level: "debug" | "info" | "warn" | "error",
  message: string,
  ...args: unknown[]
): void {
  if (NO_CLIENT_IP_WARNING.test(message)) {
    console.warn(
      "[gigfin] Auth request without a trusted client IP (GIGFIN_CLIENT_IP_HEADER unset, or the request didn't come through the app): only per-account sign-in limits apply to it.",
    );
    return;
  }
  const line = `[Better Auth]: ${message}`;
  if (level === "error") console.error(line, ...args);
  else if (level === "warn") console.warn(line, ...args);
  else console.log(line, ...args);
}
