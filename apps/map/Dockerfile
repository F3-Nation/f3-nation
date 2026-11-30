# ---------- Stage 1: Prune monorepo ----------
# Node 25+ images no longer bundle Corepack; install it so pnpm comes from
# the root packageManager pin (version and hash).
ARG COREPACK_VERSION=0.36.0
FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS builder

ENV TURBO_TELEMETRY_DISABLED=1
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN apk add --no-cache libc6-compat && apk update
WORKDIR /app

ARG COREPACK_VERSION
RUN npm install -g corepack@${COREPACK_VERSION} && corepack enable

COPY . .
# turbo comes from the root lockfile (exact version and integrity hash), not a
# global npm install that would resolve whatever the registry serves today.
RUN pnpm install --frozen-lockfile --ignore-scripts --filter=f3-nation && \
    node_modules/.bin/turbo prune f3-map --docker

# ---------- Stage 2: Install + build ----------
FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS installer

ENV NEXT_TELEMETRY_DISABLED=1
ENV TURBO_TELEMETRY_DISABLED=1
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN apk add --no-cache libc6-compat openssl && apk update
WORKDIR /app

ARG COREPACK_VERSION
RUN npm install -g corepack@${COREPACK_VERSION} && corepack enable

# Install dependencies from pruned lockfile
COPY --from=builder /app/out/json/ .
COPY --from=builder /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN pnpm install --frozen-lockfile --ignore-scripts && \
    pnpm rebuild @posthog/cli

# Copy source and build
COPY --from=builder /app/out/full/ .

ENV NODE_ENV=production
ENV CI=true
ENV SKIP_ENV_VALIDATION=true
# Build-only: the Docker build has no DB/API access, so skip the build-time
# data fetch on `/` (renders empty). At runtime SKIP_SSG is unset, so ISR
# regeneration fetches real map data against the live DB. See page.tsx.
ENV SKIP_SSG=1

# Next.js inlines NEXT_PUBLIC_* at `next build` time into BOTH the client
# bundle and the standalone server output — a Cloud Run runtime env var for a
# NEXT_PUBLIC_* name does nothing on its own. These must be present during
# the image build. Defaults empty: keyless builds succeed and client PostHog
# is simply disabled (see instrumentation-client.ts).
ARG NEXT_PUBLIC_POSTHOG_KEY
ENV NEXT_PUBLIC_POSTHOG_KEY=$NEXT_PUBLIC_POSTHOG_KEY
# Defaulted, NOT bare: a bare `ARG` expands to an EMPTY STRING when no
# --build-arg is supplied, and the ENV below then bakes "" into the client
# bundle. env.ts validates this as z.enum(["true","false"]).optional(),
# which accepts an ABSENT var but rejects "" — and the browser has neither
# CI nor SKIP_ENV_VALIDATION set, so t3-env throws on import of ~/env and
# the app white-screens. preview-env.yml builds this image without the arg,
# so this default is load-bearing, not cosmetic.
ARG NEXT_PUBLIC_POSTHOG_SESSION_RECORDING=false
ENV NEXT_PUBLIC_POSTHOG_SESSION_RECORDING=$NEXT_PUBLIC_POSTHOG_SESSION_RECORDING
# Never set NEXT_PUBLIC_CHANNEL or F3_CHANNEL at build time. This image is built
# once and promoted unchanged from Staging to Production, so a build-time
# channel would be frozen into the bundle (NEXT_PUBLIC_*) or become a fallback
# default (F3_CHANNEL). The channel must come from the Cloud Run runtime env;
# the dev-mode sign-in gate depends on it.

# `turbo prune` copies the full catalog into pnpm-workspace.yaml but only this
# app's subset into the pruned lockfile. pnpm's verify-deps-before-run check (run
# by `pnpm run build`) flags that as catalog drift under strict catalogMode and
# fails the frozen install. Deps are already installed via the explicit frozen
# install above, so skip the redundant pre-run verification.
RUN printf '\nverifyDepsBeforeRun: false\n' >> pnpm-workspace.yaml

# Optional build-time source map upload to PostHog. The personal API key arrives
# only via a BuildKit secret mount on this RUN step (never ARG/ENV, so it stays
# out of image layers and `docker history`). When both the personal API key and
# project ID are absent, the build skips source map generation and upload;
# providing only one fails the build.
ARG POSTHOG_PROJECT_ID
ARG RELEASE_VERSION
RUN --mount=type=secret,id=posthog_personal_api_key \
    key=""; \
    if [ -f /run/secrets/posthog_personal_api_key ]; then \
      key="$(cat /run/secrets/posthog_personal_api_key)" || exit 1; \
    fi; \
    POSTHOG_PERSONAL_API_KEY="${key}" \
    POSTHOG_PROJECT_ID="${POSTHOG_PROJECT_ID}" \
    RELEASE_VERSION="${RELEASE_VERSION}" \
    pnpm turbo build --filter=f3-map

# Assert the next.config libvips tracing include landed (a zero-match glob is a silent no-op).
RUN test -n "$(find apps/map/.next/standalone -name 'libvips-cpp*')"

# Assert no .map files remain in client static assets so source maps are never served publicly.
RUN test -d apps/map/.next/static && \
    maps="$(find apps/map/.next/static -name '*.map')" && \
    test -z "${maps}"

# ---------- Stage 3: Production runner ----------
FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS runner

RUN apk add --no-cache libc6-compat openssl && apk update
WORKDIR /app

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 map

# Copy standalone output
COPY --from=installer --chown=map:nodejs /app/apps/map/.next/standalone ./
COPY --from=installer --chown=map:nodejs /app/apps/map/.next/static ./apps/map/.next/static
COPY --from=installer --chown=map:nodejs /app/apps/map/public ./apps/map/public

USER map

ENV PORT=8080
EXPOSE 8080

CMD ["node", "apps/map/server.js"]
