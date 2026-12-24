// Pure helpers for the Security card's two-factor flows.

type SessionState = {
  isPending: boolean;
  error?: unknown;
  data:
    | { user?: { twoFactorEnabled?: boolean | null } | null }
    | null
    | undefined;
};

// Which 2FA action to offer. Nothing until the session has resolved: while
// useSession() is loading, `twoFactorEnabled` reads as false, and Better
// Auth's /two-factor/enable replaces an existing secret and backup codes
// (R4-02). A session with no user once loading has finished (it failed to
// load) is an error, so the card can offer a retry instead of "Checking…"
// forever. An error alongside a user is a failed background refetch: Better
// Auth keeps the last data, so the user's 2FA state is still known.
export function twoFactorAction(
  session: SessionState,
): "loading" | "error" | "enable" | "disable" {
  if (session.isPending) return "loading";
  const user = session.data?.user;
  if (!user) return "error";
  return user.twoFactorEnabled ? "disable" : "enable";
}

// The base32 secret in an `otpauth://totp/...?secret=...` URI, for typing into
// an authenticator on the same phone (R4-15).
export function totpSetupKey(uri: string): string | null {
  const match = /[?&]secret=([^&#]+)/i.exec(uri);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function formatSetupKey(secret: string): string {
  return secret.replace(/(.{4})(?=.)/g, "$1 ");
}

export function backupCodesText(codes: readonly string[]): string {
  return [
    "GigFin backup codes",
    "Each code signs you in once if you lose your authenticator.",
    "",
    ...codes,
    "",
  ].join("\n");
}
