# GigFin — Agent Guide

GigFin is a **self-hosted, air-gappable** income/expense ledger for gig-economy workers
(delivery / rideshare / freelance). Next.js 16 (App Router) + **self-hosted Convex** +
Better Auth + shadcn/ui (Base UI variant). This is a greenfield rewrite (v2) of an
original SQLite/Drizzle implementation (deleted once the migration completed).

## Core design principle: air-gap first

GigFin MUST run fully on a private network with **no internet egress**. Self-hosted Convex
is the only hard dependency (shipped in the compose stack). **Every** outward integration
(email, analytics, anything added later) is:

- **off unless its env vars are set**,
- degrades gracefully (UI hides/disables it; backend no-ops or throws a friendly error),
- never on the critical path.

`lib/features.ts` is the single place that reads env and exposes capability flags. Route all
optional-integration gating through it. This pattern is the template for any future integration.

## Package manager

Use **bun** exclusively (never npm/yarn/pnpm). `bun install`, `bun add <pkg>`, `bun run <script>`.
Commit `bun.lock`.

## Quality checks

| Command | What it does |
| --- | --- |
| `bun run dev` | Next.js dev server |
| `bun run build` | Production build |
| `bun run lint` | `biome check` |
| `bun run format` | `biome format --write` |
| `tsc --noEmit` | Type check |
| `bun run test` | `vitest run` (incl. `convex-test` for Convex functions) |

All four (lint, typecheck, test, build) must be green before a release.

## Convex conventions

- Schema in `convex/schema.ts` via `defineSchema`/`defineTable`; index common query paths
  (`by_user`, `by_user_date`, `by_user_type`). Use literal-union validators for enum-like fields.
- Domain modules split by feature with thin aggregator re-exports to preserve `api.<module>.<fn>` callsites.
- Every query/mutation is **ownership-gated**: use `getAuthedUserId(ctx)` and `requireOwner(ctx, doc)`.
  Never trust an implicit `userId` filter alone.
- User-facing failures: `throw new ConvexError({ code, message })`. Programmer errors: `throw new Error(...)`.
- `convex/_generated` is committed and Biome-ignored. **Never hand-edit it.**

### Regenerating Convex types

Codegen needs a running backend (there is no always-on dev deployment — it fails
offline). After any change to `convex/schema.ts` or a Convex function signature, use
a throwaway backend (no `.env` needed; same image tag as `docker-compose.yml`):

```
docker run -d --name gigfin-codegen -p 127.0.0.1:3210:3210 -p 127.0.0.1:3211:3211 \
  -e CONVEX_SITE_ORIGIN=http://127.0.0.1:3211 -e DISABLE_BEACON=true \
  ghcr.io/convex/convex-backend:26984c6a3edad03fda0d181642f0eb25b1107ed2
until curl -sf http://127.0.0.1:3210/version >/dev/null; do sleep 1; done
KEY=$(docker exec gigfin-codegen ./generate_admin_key.sh | tail -1)
CI=1 CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210 \
  CONVEX_SELF_HOSTED_ADMIN_KEY="$KEY" bunx convex dev --once
docker rm -f gigfin-codegen
```

Then commit the regenerated `convex/_generated/*` alongside the change. The key is
minted by the container itself, so it always matches (no `BadAdminKey`); the
auth config needs `CONVEX_SITE_ORIGIN` set, or the push fails with
`InvalidAuthConfig`. `CI=1`
keeps the Convex CLI's crash reporter off. `convex dev` may rewrite the
`NEXT_PUBLIC_CONVEX_*` lines of an existing `.env.local`; check them afterwards.

Using the compose stack instead: `docker compose up -d convex` refuses to start
until `.env` holds the three required secrets, so run `sh scripts/setup.sh` first
(it writes `.env` with an admin key that matches its pinned instance secret), then
run `bunx convex dev --once` with that key in `.env.local`. If it fails with
`BadAdminKey` (the `gigfin-convex-data` volume was initialised with a different
`INSTANCE_SECRET`), mint a key from the running container and use it just for the
codegen run — do NOT hand-edit the generated files:

```
KEY=$(docker compose exec -T convex ./generate_admin_key.sh | tail -1)
CI=1 CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210 \
  CONVEX_SELF_HOSTED_ADMIN_KEY="$KEY" bunx convex dev --once
```

## Validation

- Convex `v` validators validate function args at the data boundary.
- Shared input contracts: define Zod schemas once in `lib/schemas/`, derive Convex validators with
  `convex-helpers` (`zodToConvex` / `zCustomMutation`), and reuse the same Zod schema in shadcn `Form`
  + react-hook-form. Single source of truth — no Drizzle, no ad-hoc `if` checks.

## Money & dates

- **All money is integer minor units** (pence/cents). Format only at the display boundary.
- Dates are ISO `YYYY-MM-DD` strings with consistent field naming across tables.

## Components

- shadcn/ui Base UI variant (`components.json` → `style: "base-nova"`, `@base-ui/react`, lucide icons).
- UI primitives in `components/ui/`; domain components in `components/<feature>/`; layout in
  `components/layout/`. Route-scoped components under `app/.../_components/`.

## Commits & releases

- Conventional commits: `feat|fix|chore|refactor|docs|test|perf|ci(scope): subject`.
- **Version bump + tag go in their own commit**, never bundled with implementation. Bump
  `package.json` (runtime reads version from it), commit, then `git tag vX.Y.Z`.
- Push commits touching `.github/workflows/**` over **SSH** (the gh HTTPS token lacks `workflow` scope).
- Tagged `v*` builds publish a `linux/amd64` GHCR image; CI enforces tag == `package.json` version.

## Migration

`scripts/migrate-sqlite.ts` does a one-time import from `~/db.sqlite` (the original instance) into
self-hosted Convex. See `docs/` and the rewrite plan for the credential-portability details.

## External design memory (dev vault)

All design memory for this repo lives in the private GitHub repo **`sayedhfatimi/dev-vault`**: specs, plans, decisions, session logs and the issue tracker. Locally it is cloned at `~/Projects/dev-vault`. In a cloud session, attach it as a second repository next to this one. It is the only durable store; Claude's local memory doesn't reach other devices or cloud sessions.

This repo's folder there is **`projects/gigfin/`**.

**Before non-trivial work, read `_meta/claude-protocol.md` in the vault and follow it.** It covers pulling, what to read (including the owner's standing rules in `_shared/working-rules.md`), the mandatory end-of-session update, and committing and pushing the vault. If the vault isn't available, say so before starting work.

**Specs and implementation plans live in the vault, never in this repo.** This overrides any skill's default location (e.g. superpowers' `docs/superpowers/specs/`).

Changes to this repo's own `CLAUDE.md` are committed and pushed normally, with no version bump or release.
