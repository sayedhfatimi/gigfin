<div align="center">
  <img src="public/logo.png" alt="GigFin" width="72" />
  <h1>GigFin</h1>
  <p><strong>A self-hosted, privacy-first income &amp; expense ledger for gig-economy workers.</strong></p>
</div>

GigFin helps delivery / rideshare / freelance workers track earnings across
platforms, log expenses and mileage, see live dashboards, estimate tax, and
keep everything on infrastructure they control.

A hosted demo lives at **[gigfin.me](https://gigfin.me)** — but GigFin is
designed to be **deployed by you**. It is **air-gap first**: the only hard
dependency is a self-hosted
[Convex](https://www.convex.dev) backend that ships in the compose stack, and
every optional integration is off unless you configure it. GigFin runs fully on
a private network with no internet access.

## Features

- **Live logs** — income, expenses, mileage and shifts, with one-tap start/stop
  for live shifts and trips, plus search, filters and inline edit. Updates appear
  instantly across devices (no refresh).
- **Customisable dashboard** — 22 drag-and-drop widgets (income/expense trends,
  platform & category breakdowns, effective £/hour, per-mile metrics, run-rate,
  cadence heatmap…) under a global timeframe filter; layout saved per user.
- **Recurring income & expenses** — scheduled by the backend (no external cron);
  due entries also catch up the moment you open the app.
- **Charging vendors** — save EV/fuel unit rates; tag a fuel/charging expense
  with the vendor (shown on the entry) and just enter the amount.
- **Goals & budgets** — weekly/monthly targets and spending limits with progress.
- **Tax estimator + year-end reports** — UK Self-Assessment / US Schedule C,
  mileage allowance, printable/PDF summaries. Computed locally; an estimate, not advice.
- **Receipts** — image attachments in self-hosted file storage (no S3).
- **CSV import/export** for income, expenses, mileage and shifts, plus
  one-click in-app migration from GigFin v1.
- **Auth** — email/password + TOTP two-factor (with backup codes) + session
  management, with sign-in attempts rate-limited (Better Auth). There is no
  email-based password reset yet; see [Operator tasks](#operator-tasks).
- **PWA**, light/dark themes, mobile-friendly.

## Using GigFin

New to the app? The **[User guide](docs/USER-GUIDE.md)** is a step-by-step
walkthrough of every feature — the dashboard and widgets, logging (including live
shift/trip tracking), recurring income & expenses, taxes, import/export, settings
and more.

## Deployment

GigFin ships as one prebuilt `linux/amd64` image (`ghcr.io/sayedhfatimi/gigfin`)
plus a self-hosted Convex backend. The **same `docker-compose.yml`** covers both a
private-network box and public infrastructure — only a couple of env vars differ.
You set at most five vars; `scripts/setup.sh` generates the three secrets for you.

Requires Docker + Docker Compose.

### Path A — Self-host on a private network / LAN

```bash
git clone https://github.com/sayedhfatimi/gigfin.git
cd gigfin

# 1. Generate the three required secrets into .env
sh scripts/setup.sh

# 2. (LAN only) point browsers at this host — edit .env:
#    CONVEX_PUBLIC_URL=http://<lan-ip>:3210
#    SITE_URL=http://<lan-ip>:3000
#    (skip for a single machine — the localhost defaults already work)

# 3. Start everything
docker compose up -d
```

Open `SITE_URL` and sign up. The app deploys its Convex functions to the backend on
first boot — there is **no second "generate key / redeploy" step**.

### Path B — Public infrastructure (Coolify example, `gigfin.me`)

1. New resource → **Docker Compose (empty)** → paste this repo's `docker-compose.yml`,
   then keep the app and backend ports off the host's public interfaces: change
   `"3000:3000"` to `"127.0.0.1:3000:3000"` and `"3210:3210"` to
   `"127.0.0.1:3210:3210"` (or delete those two `ports:` entries). Coolify's proxy
   reaches the containers over the compose network, so the domains below still
   work. Ports Docker publishes skip host firewalls such as ufw and firewalld (only
   rules in the `DOCKER-USER` iptables chain apply to them), so a published 3000
   would let anyone bypass the proxy and send their own client-IP header.
2. Run `sh scripts/setup.sh` on any machine with Docker + openssl (it doesn't deploy
   anything — it just prints three portable secrets). Paste the three printed lines
   (`BETTER_AUTH_SECRET`, `CONVEX_INSTANCE_SECRET`, `CONVEX_SELF_HOSTED_ADMIN_KEY`)
   into Coolify's **Environment** UI, plus:
   - `CONVEX_PUBLIC_URL=https://convex.gigfin.me`
   - `SITE_URL=https://gigfin.me`
   - `GIGFIN_CLIENT_IP_HEADER=x-real-ip` (Coolify's proxy, Traefik, sets it to
     the client's address; see [Sign-in rate limiting](#sign-in-rate-limiting))
3. Assign one domain per service (Coolify allows one each — that's all you need):
   - `gigfin.me` → **gigfin** service, port `3000`
   - `convex.gigfin.me` → **convex** service, port `3210`
   - *(optional)* `convex-dash.gigfin.me` → **convex-dashboard** service, port `6791`

   Only the Convex **cloud** port (3210) is ever browser-facing; the site port (3211)
   stays internal, so a single domain per service is sufficient. Coolify's proxy
   reaches each service over the compose network, so the loopback-only host ports
   below don't get in its way.
4. Deploy — Coolify **pulls** the prebuilt image from GHCR.

> **Dashboard access:** the Convex dashboard requires your deployment URL +
> `CONVEX_SELF_HOSTED_ADMIN_KEY` to log in, so it is not open to the public. Exposing
> it on a domain is optional — you can also leave it unmapped and reach it over an SSH
> tunnel (`ssh -L 6791:127.0.0.1:6791 <host>`). Either way, keep the admin key secret.

### Ports

| Port | Service | Published on |
| --- | --- | --- |
| 3000 | GigFin app | all interfaces (Path B: `127.0.0.1`) |
| 3210 | Convex cloud API (the browser talks to it) | all interfaces (Path B: `127.0.0.1`) |
| 3211 | Convex HTTP actions (auth; the app reaches it in-network) | `127.0.0.1` only |
| 6791 | Convex admin dashboard | `127.0.0.1` only |

3211 is published on loopback only so that [local development](#local-development)
can reach it; nothing outside the host needs it.

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | ✓ | Session signing secret (from `scripts/setup.sh`) |
| `CONVEX_INSTANCE_SECRET` | ✓ | Pins the backend instance so the admin key stays valid (from `scripts/setup.sh`) |
| `CONVEX_SELF_HOSTED_ADMIN_KEY` | ✓ | Lets the app deploy Convex functions (from `scripts/setup.sh`) |
| `CONVEX_PUBLIC_URL` | ✓ | Where the **browser** reaches the Convex backend (3210). Local default works. |
| `SITE_URL` | ✓ | Public URL of the app. Local default works. |
| `RESEND_API_KEY` | — | Reserved for email features that aren't built yet: setting it changes nothing today. GigFin sends no email, so no instance has password reset or verification by email. |
| `GIGFIN_DISABLE_SIGNUP` | — | `true` locks registration to existing users (enforced at the auth layer — the sign-up endpoint is closed, not just hidden). `false` or unset reopens it; the app pushes the value to the backend on every start, and won't start if that fails. |
| `GIGFIN_CLIENT_IP_HEADER` | — | The header your reverse proxy sets to the client's IP (e.g. `x-real-ip`), so sign-in failures are also limited per client and session addresses are verified. A malformed name is ignored with a warning. See [Sign-in rate limiting](#sign-in-rate-limiting). |
| `ANALYTICS_SCRIPT_URL` / `ANALYTICS_SITE_ID` | — | Privacy-friendly analytics. Omit to disable. |
| `POSTGRES_URL` | — | External Postgres for the backend instead of the bundled SQLite volume |

Advanced/internal overrides (the `convex:*` URLs, instance name, host ports) are
fixed in `docker-compose.yml` and normally untouched — see the comments there.
`docker compose` refuses to start until the three required secrets are set.

### Sign-in rate limiting

Endpoints that check a password or a two-factor code (sign-in, password change and
verification, the two-factor settings that ask for your password, two-factor codes at
sign-in) are rate-limited by **failed** attempts: a successful sign-in never counts.
Requests that name no account (no or malformed email, no session) count nothing and
are rejected as usual. A request over a limit gets "Too many requests".

- **With a trusted client IP** (see below): at most 5 failures per minute for one
  account from one IP (IPv6 addresses are grouped by /64); a backstop of 30 failures
  per 15 minutes for one account across all IPs, against guesses spread over many
  addresses; and at most 20 failures per minute from one IP across accounts.
- **Without one:** clients can't be told apart, so there is no shared limit at all,
  only 5 failures per minute per account.
- **Sign-up:** every attempt counts, successful or not: 5 per hour per trusted IP.
  Without a trusted IP sign-up isn't limited; lock it with `GIGFIN_DISABLE_SIGNUP`
  if you don't want open registration.

All the limits for one attempt are checked and counted together, atomically, and a
refusal by one never uses up another's budget, so bursts of parallel requests can't
slip past them. Other auth endpoints are limited per trusted IP only (100 requests per
10 seconds); without a trusted IP they aren't limited, and session checks never are.

What these limits cost (accepted trade-offs):

- **A known email can be throttled.** Without a trusted IP, anyone who knows an
  account's email can keep it throttled by guessing wrong 5 times a minute; no other
  account is affected. With one, they can still block that account from every IP for
  up to 15 minutes at a time by spending the 30-failure backstop: about 10 of every 15
  minutes from a single IPv4 address, and continuously from several.
- **Shared addresses share the per-IP cap.** The 20-failures-per-minute cap can
  briefly (up to 60 seconds) block sign-in for everyone behind one address: carrier
  NAT, an office, a VPN exit.
- **Nothing here bounds request volume.** The limits count credential failures, not
  requests, so a public install should also rate-limit `/api/auth/*` at its reverse
  proxy. With Traefik (Coolify), for example, add a RateLimit middleware (it groups
  by client address) to the router that serves the app:

  ```yaml
  labels:
    - traefik.http.middlewares.gigfin-auth-rl.ratelimit.average=30
    - traefik.http.middlewares.gigfin-auth-rl.ratelimit.period=1m
    - traefik.http.middlewares.gigfin-auth-rl.ratelimit.burst=10
    # then list gigfin-auth-rl in the middlewares of a router matching
    # PathPrefix(`/api/auth/`) for the gigfin service
  ```

  nginx: `limit_req_zone $binary_remote_addr zone=gigfin_auth:10m rate=30r/m;` and
  `limit_req zone=gigfin_auth burst=10;` in a `location /api/auth/` block.
- **Port 3210 must not be public, and `/http/` must not be routed to it.** The
  backend serves the same auth endpoints under `/http/api/auth/*` on its cloud port,
  where requests skip the app's signed client IP (and any proxy limit on
  `/api/auth/*`). Path B binds 3210 to `127.0.0.1` so it's reachable only through the
  proxy domain; also have the proxy refuse `/http/` on that domain (the browser never
  needs it: the app reaches the HTTP actions in-network on 3211). nginx:
  `location /http/ { return 404; }`; Traefik: a higher-priority router for
  ``Host(`convex.example`) && PathPrefix(`/http/`)`` with an `ipallowlist`
  middleware allowing only `127.0.0.1/32`.

GigFin only trusts a client IP it can vouch for: the app reads it from the one header
named in `GIGFIN_CLIENT_IP_HEADER` (the last address in it, i.e. the one your proxy
added) and signs it for the backend, which ignores `X-Forwarded-For` and any
unsigned value. The app warns at start-up when `SITE_URL` isn't local and the
variable is unset.

- **Behind a reverse proxy** (Coolify, Traefik, nginx, Caddy): set
  `GIGFIN_CLIENT_IP_HEADER` to a header the proxy sets or appends to with the client's
  address: `x-real-ip` for Traefik/Coolify (nginx: `proxy_set_header X-Real-IP
  $remote_addr;`), or `x-forwarded-for` when the proxy appends to it. Behind
  Cloudflare, use `cf-connecting-ip`. Only name a header your proxy always
  overwrites or appends to, and make sure clients can reach the app only through
  the proxy (see Path B step 1: compose publishes port 3000 on every interface, and
  Docker-published ports skip ufw/firewalld); otherwise a client could send the
  header itself and pick its own address. The per-account backstop holds either way.
- **No proxy, or not set:** only the per-account limit applies.

Requests that reach the backend's HTTP actions directly (under `/http/` on the Convex
URL) carry no signed IP, so only the per-account limit applies to them.

The address shown for each session in **Settings → Active sessions** is the verified
client IP when `GIGFIN_CLIENT_IP_HEADER` is configured; otherwise it is the forwarded
address the app saw, which the client can set, so it isn't verified.

### Updating

```bash
docker compose pull && docker compose up -d   # or redeploy in Coolify
```

This updates the GigFin image. The Convex backend and dashboard images are pinned to
a tested release in `docker-compose.yml` and change only when a GigFin release moves
the pin: back up the data volume before such an update, since a backend upgrade
can't be undone.

### Build from source (optional)

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

## Migrating from GigFin v1

GigFin v2 is a ground-up rewrite and is **not a drop-in upgrade** from v1: v1
stored data in a local SQLite database (Drizzle), whereas v2 uses Convex. The two
are **not compatible** — you don't point v2 at a v1 database, you import it.

To bring your v1 ledger across:

1. Deploy v2 and create an account.
2. Go to **Settings → Data → Migrate from GigFin v1**.
3. Upload your v1 `db.sqlite` file.

The file is parsed **locally in your browser** (nothing is uploaded anywhere) and
your income, expenses, mileage, vehicles and charging vendors are imported into
your account. Money is converted to integer minor units automatically.

Operators who prefer the command line can use `scripts/migrate-sqlite.ts` instead.
(This applies from the release that makes `migrate:importForUser` an internal
function; earlier releases also needed a `MIGRATION_SECRET`.) It reads the v1 file
and imports it with
`bunx convex run migrate:importForUser`, authorised by the backend admin key alone
(no extra secret). Create the account first, find its id (see
[Operator tasks](#operator-tasks)), then, with `CONVEX_SELF_HOSTED_URL` and
`CONVEX_SELF_HOSTED_ADMIN_KEY` set (e.g. in `.env.local`):

```bash
SQLITE_PATH=~/db.sqlite MIGRATION_USER_ID=<user _id> bun scripts/migrate-sqlite.ts
```

What does **not** carry over: accounts / passwords, two-factor, sessions, and
app preferences (currency / units / tax jurisdiction) — set those up fresh in v2.

## Air-gap / offline

GigFin needs no internet at runtime. The backend's anonymous telemetry beacon is
disabled (`DISABLE_BEACON=true`) in the compose file, and the app image sets
`NEXT_TELEMETRY_DISABLED=1` so Next.js sends none either. Files (receipts) are stored
locally in the backend volume. Note: self-service password reset requires email
(`RESEND_API_KEY`); without it there is no self-service reset yet, so on an
email-less instance an operator must help recover a locked-out account.

## Operator tasks

These run Convex CLI commands with the admin key. The app container already holds it,
so on a compose deployment open a shell there first (`CI=1` keeps the Convex CLI
from contacting its crash reporter):

```bash
docker compose exec -e CI=1 gigfin sh
```

**Find a user's id** (by email):

```bash
bunx convex run --component betterAuth adapter:findOne \
  '{"model":"user","where":[{"field":"email","value":"user@example.com"}]}'
# → the "_id" field
```

**A user forgot their password.** There is no self-service password reset on any
GigFin instance yet (nothing sends email, whether or not `RESEND_API_KEY` is set),
and two-factor backup codes don't help: they only replace the authenticator code
at sign-in. Set a temporary password for them instead and ask them to change it in
**Settings → Security** once signed in:

```bash
USER_ID='<the _id from above>'
# 1. Type the temporary password (not echoed, kept out of shell history) and hash it
printf 'Temporary password: '; stty -echo; read -r PW; stty echo; echo
HASH=$(PW="$PW" bun -e 'import { hashPassword } from "better-auth/crypto"; console.log(await hashPassword(process.env.PW))')
unset PW
# 2. Store it
bunx convex run --component betterAuth adapter:updateOne \
  "{\"input\":{\"model\":\"account\",\"where\":[{\"field\":\"userId\",\"value\":\"$USER_ID\"},{\"field\":\"providerId\",\"value\":\"credential\"}],\"update\":{\"password\":\"$HASH\"}}}"
```

**Let someone in while sign-up is locked.** There is no operator "create user"
command: set `GIGFIN_DISABLE_SIGNUP=false` (or remove it) and recreate the app
container so it reads the new value (`docker compose up -d gigfin`, or **Redeploy**
in Coolify), let them sign up, then set it back to `true` and recreate it again.
`docker compose restart` is not enough: it keeps the old environment, so sign-up
would silently stay open. Anyone who reaches the sign-up page in that window can
register, so keep it short.

## Backup & restore

All data lives in the `gigfin-convex-data` Docker volume (SQLite + file storage). Back
it up with the Convex self-hosted snapshot export, or by snapshotting the volume while
the stack is stopped. See the
[Convex self-hosting docs](https://github.com/get-convex/convex-backend/tree/main/self-hosted).

## Local development

```bash
bun install
sh scripts/setup.sh                      # .env with the three secrets (compose needs them)
docker compose up -d convex              # the Convex backend (3210, and 3211 on loopback)

# .env.local for the Convex CLI and `next dev`, reusing the secrets from .env
{
  grep -E '^(BETTER_AUTH_SECRET|CONVEX_SELF_HOSTED_ADMIN_KEY)=' .env
  echo CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
  echo NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210
  echo NEXT_PUBLIC_CONVEX_SITE_URL=http://127.0.0.1:3211
  echo SITE_URL=http://localhost:3000
} > .env.local

# Better Auth runs in the backend, so it needs its own copy of these two
bunx convex env set BETTER_AUTH_SECRET "$(sed -n 's/^BETTER_AUTH_SECRET=//p' .env)"
bunx convex env set SITE_URL http://localhost:3000

bunx convex dev                          # terminal 1 — sync functions
bun run dev                              # terminal 2 — http://localhost:3000
```

Set `CI=1` in your shell if you don't want the Convex CLI's crash reporting.

Quality checks: `bun run lint`, `bunx tsc --noEmit`, `bun run test`, `bun run build`.

## Tech stack

Next.js 16 (App Router) · self-hosted Convex · Better Auth · Tailwind v4 ·
shadcn/ui (Base UI) · Biome · bun.

## License

[MIT](LICENSE)
