// Trusted client IP for Better Auth's rate limiter (R1-02 / RX-02).
//
// Browsers reach Better Auth through the Next.js route `app/api/auth/[...all]`,
// which proxies to the Convex HTTP-actions site. The Convex site is also
// reachable directly (on its own port, and under `/http/` on the public cloud
// port), so no plain header that arrives there can be trusted: anyone can send
// `x-forwarded-for: <anything>`. Instead:
//
// 1. The Next route reads the client IP from ONE header the operator names in
//    `GIGFIN_CLIENT_IP_HEADER` (set or appended by their reverse proxy, e.g.
//    `x-real-ip` behind Traefik/Coolify), taking its last entry, and stamps it
//    with an HMAC keyed by `BETTER_AUTH_SECRET`, which only the app and the
//    backend hold.
// 2. A Better Auth plugin in `convex/auth.ts` verifies the stamp and copies a
//    valid IP into `TRUSTED_CLIENT_IP_HEADER`, the only header the rate limiter
//    reads. Unsigned or forged values are dropped, so those requests get no
//    per-IP limit (only per-account limits) instead of picking their own IP.

/** Client IP as stamped by the Next.js auth route. */
export const CLIENT_IP_HEADER = "x-gigfin-client-ip";
/** HMAC-SHA256 (hex) of the stamped IP, keyed by BETTER_AUTH_SECRET. */
export const CLIENT_IP_SIGNATURE_HEADER = "x-gigfin-client-ip-signature";
/** Set only by the backend plugin after verifying the stamp. */
export const TRUSTED_CLIENT_IP_HEADER = "x-gigfin-trusted-client-ip";

const STAMP_HEADERS = [
  CLIENT_IP_HEADER,
  CLIENT_IP_SIGNATURE_HEADER,
  TRUSTED_CLIENT_IP_HEADER,
];

// RFC 9110 token characters: anything else makes Headers.get throw.
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const warnedHeaderNames = new Set<string>();

/**
 * The configured client-IP header name, or undefined when unset or malformed.
 * A malformed name is ignored with a one-time warning rather than breaking
 * every auth request.
 */
export function clientIpHeaderName(
  raw: string | undefined,
): string | undefined {
  const name = raw?.trim();
  if (!name) return undefined;
  if (HEADER_NAME.test(name)) return name;
  if (!warnedHeaderNames.has(name)) {
    warnedHeaderNames.add(name);
    console.warn(
      `[gigfin] GIGFIN_CLIENT_IP_HEADER=${JSON.stringify(name)} is not a valid header name; ignoring it (no client IP is trusted).`,
    );
  }
  return undefined;
}

/**
 * The client IP from the operator-configured header: its last comma-separated
 * entry, i.e. the address the nearest (trusted) proxy saw. Null when no valid
 * header is configured or it is absent.
 */
export function pickClientIp(
  headers: Headers,
  headerName: string | undefined,
): string | null {
  const name = clientIpHeaderName(headerName);
  if (!name) return null;
  const value = headers.get(name);
  if (!value) return null;
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return entries.at(-1) ?? null;
}

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(mac), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** The stamp the Next route sends alongside `ip`. */
export function signClientIp(secret: string, ip: string): Promise<string> {
  return hmacHex(secret, `gigfin-client-ip:${ip}`);
}

/** Constant-time check of a stamp made by `signClientIp`. */
export async function verifyClientIp(
  secret: string,
  ip: string,
  signature: string,
): Promise<boolean> {
  const expected = await signClientIp(secret, ip);
  if (signature.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Next.js side: a copy of `request` with any client-supplied stamp headers
 * removed and, when both a header name and the secret are configured and the
 * header is present, a freshly signed client IP added.
 */
export async function withSignedClientIp(
  request: Request,
  options: { headerName: string | undefined; secret: string | undefined },
): Promise<Request> {
  const headers = new Headers(request.headers);
  for (const name of STAMP_HEADERS) headers.delete(name);
  const ip = pickClientIp(request.headers, options.headerName);
  if (ip && options.secret) {
    headers.set(CLIENT_IP_HEADER, ip);
    headers.set(
      CLIENT_IP_SIGNATURE_HEADER,
      await signClientIp(options.secret, ip),
    );
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  return new Request(request.url, {
    method: request.method,
    headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: request.redirect,
  });
}

/**
 * Backend side: a copy of `headers` where `TRUSTED_CLIENT_IP_HEADER` holds the
 * stamped IP if, and only if, its signature verifies. The stamp headers and any
 * client-supplied trusted header are always removed.
 */
export async function trustedClientIpHeaders(
  headers: Headers,
  secret: string | undefined,
): Promise<Headers> {
  const out = new Headers(headers);
  for (const name of STAMP_HEADERS) out.delete(name);
  const ip = headers.get(CLIENT_IP_HEADER);
  const signature = headers.get(CLIENT_IP_SIGNATURE_HEADER);
  if (
    secret &&
    ip &&
    signature &&
    (await verifyClientIp(secret, ip, signature))
  ) {
    out.set(TRUSTED_CLIENT_IP_HEADER, ip);
  }
  return out;
}
