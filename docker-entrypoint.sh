#!/bin/sh
set -e

# Push backend env + deploy Convex functions to the self-hosted backend, then
# start the app. Community pattern (not officially documented by Convex), kept
# isolated here. No-ops gracefully if the backend target isn't configured.

# CI=1 stops the Convex CLI from starting its Sentry crash reporter (which posts
# to sentry.io), so these commands make no outbound calls on an air-gapped host.
# Against a self-hosted backend it changes nothing else about `env set`/`deploy`.
convex() {
  CI=1 bunx convex "$@"
}

# Sign-in rate limiting can only tell clients apart by an IP the operator's
# reverse proxy vouches for. A non-local SITE_URL without GIGFIN_CLIENT_IP_HEADER
# means only per-account limits apply (a known email can be throttled); say so
# once at start-up.
case "$SITE_URL" in
  "" | http://localhost* | https://localhost* | http://127.0.0.1* | https://127.0.0.1* | "http://[::1]"* | "https://[::1]"*) ;;
  *)
    if [ -z "$GIGFIN_CLIENT_IP_HEADER" ]; then
      echo "[gigfin] WARN: SITE_URL is $SITE_URL but GIGFIN_CLIENT_IP_HEADER is unset: auth rate limits can't tell clients apart, so only per-account limits apply and anyone who knows an email address can throttle that account. Behind a reverse proxy, set it to the header it sets to the client IP (e.g. x-real-ip). See README \"Sign-in rate limiting\"." >&2
    fi
    ;;
esac

if [ -n "$CONVEX_SELF_HOSTED_URL" ] && [ -n "$CONVEX_SELF_HOSTED_ADMIN_KEY" ]; then
  echo "[gigfin] Configuring Convex backend and deploying functions..."
  if [ -n "$BETTER_AUTH_SECRET" ]; then
    convex env set BETTER_AUTH_SECRET "$BETTER_AUTH_SECRET" >/dev/null ||
      echo "[gigfin] ERROR: failed to push BETTER_AUTH_SECRET to the Convex backend." >&2
  fi
  if [ -n "$SITE_URL" ]; then
    convex env set SITE_URL "$SITE_URL" >/dev/null ||
      echo "[gigfin] ERROR: failed to push SITE_URL to the Convex backend." >&2
  fi
  [ -n "$RESEND_API_KEY" ] && convex env set RESEND_API_KEY "$RESEND_API_KEY" >/dev/null 2>&1 || true

  # Sign-up lock: always push the normalised value, so removing the variable (or
  # setting it to false) reopens sign-up on the backend as well as in the UI.
  # Only the exact value "true" locks, matching convex/auth.ts and lib/features.ts.
  if [ "$GIGFIN_DISABLE_SIGNUP" = "true" ]; then
    DISABLE_SIGNUP=true
  else
    DISABLE_SIGNUP=false
    if [ -n "$GIGFIN_DISABLE_SIGNUP" ] && [ "$GIGFIN_DISABLE_SIGNUP" != "false" ]; then
      echo "[gigfin] WARN: GIGFIN_DISABLE_SIGNUP='$GIGFIN_DISABLE_SIGNUP' is not 'true' or 'false'; sign-up stays OPEN." >&2
    fi
  fi
  # The UI reads the app's own env, the endpoint reads the backend's: if they
  # can't be kept in sync, don't start (the UI could hide sign-up while the
  # endpoint stays open).
  if ! convex env set GIGFIN_DISABLE_SIGNUP "$DISABLE_SIGNUP" >/dev/null; then
    echo "[gigfin] ERROR: failed to push GIGFIN_DISABLE_SIGNUP=$DISABLE_SIGNUP to the Convex backend; refusing to start with the sign-up lock out of sync." >&2
    exit 1
  fi

  convex deploy -y || echo "[gigfin] WARN: convex deploy failed — check backend health and admin key."
else
  echo "[gigfin] CONVEX_SELF_HOSTED_URL / ADMIN_KEY not set; skipping function deploy."
fi

exec bun run start
