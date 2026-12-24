# syntax=docker/dockerfile:1

# One bun version for every stage, pinned for reproducible builds. Keep it in
# step with the bun used in CI and local development (`bun --version`).
ARG BUN_VERSION=1.4.5

FROM oven/bun:${BUN_VERSION} AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM oven/bun:${BUN_VERSION} AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build-time placeholders only — pages render dynamically and the server reads
# the real CONVEX_URL / CONVEX_SITE_URL from env at runtime (these just satisfy
# module init during `next build`).
ENV NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210
ENV NEXT_PUBLIC_CONVEX_SITE_URL=http://127.0.0.1:3211
# No outbound Next.js telemetry: the image must run on a no-egress network.
ENV NEXT_TELEMETRY_DISABLED=1
RUN bun run build

FROM oven/bun:${BUN_VERSION} AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV NEXT_TELEMETRY_DISABLED=1
# Full app (incl. convex/ source + CLI) so the entrypoint can deploy functions
# to the self-hosted backend.
COPY --from=build /app ./
RUN chmod +x docker-entrypoint.sh
EXPOSE 3000
ENTRYPOINT ["./docker-entrypoint.sh"]
