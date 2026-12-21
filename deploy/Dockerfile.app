# syntax=docker/dockerfile:1.7
# Multi-stage build for Enmesh App (Hono API + static Vite React SPA)

FROM rust:1-bookworm AS converter
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY workers/geometry-rs ./workers/geometry-rs
RUN cargo build --locked --release -p enmesh-geometry-worker

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@12.26.0 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/ui/package.json ./packages/ui/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY apps/site/package.json ./apps/site/
COPY apps/extension/package.json ./apps/extension/
RUN pnpm install --frozen-lockfile --filter @enmesh/api... --filter @enmesh/web...

FROM deps AS build
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/web ./apps/web
RUN pnpm --filter @enmesh/shared build \
 && pnpm --filter @enmesh/ui build \
 && pnpm --filter @enmesh/api build \
 && pnpm --filter @enmesh/web build

FROM build AS production
RUN pnpm --filter @enmesh/api deploy --prod --legacy /runtime \
 && cd /runtime \
 && rm -rf src scripts drizzle.config.ts tsconfig.json vitest.config.ts node_modules/@enmesh/shared/src \
 && find dist node_modules/@enmesh/shared/dist -type f -name '*.test.*' -delete \
 && node --input-type=module -e "await import('@enmesh/shared'); await import('./dist/app.js')"

FROM node:22-trixie-slim AS runtime
ARG ENMESH_EXTERNAL_ARCHIVE_HELPERS=0
ENV NODE_ENV=production
ENV PORT=3000
ENV SERVE_WEB_DIST=true
WORKDIR /app

RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends poppler-utils util-linux \
 && case "$ENMESH_EXTERNAL_ARCHIVE_HELPERS" in \
      0) ;; \
      1) apt-get install -y --no-install-recommends libarchive-tools p7zip-full ;; \
      *) echo "ENMESH_EXTERNAL_ARCHIVE_HELPERS must be 0 or 1" >&2; exit 1 ;; \
    esac \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && rm -rf /var/lib/apt/lists/*

COPY --from=converter /app/target/release/enmesh-geometry-worker /usr/local/bin/enmesh-geometry-worker
COPY --from=production /runtime ./apps/api
COPY --from=build /app/apps/api/scripts/verify-runtime.mjs ./apps/api/scripts/verify-runtime.mjs
COPY --from=build /app/apps/web/dist ./apps/web/dist

RUN --network=none node apps/api/scripts/verify-runtime.mjs \
    && mkdir -p /data/inbox /data/derivatives /library

EXPOSE 3000
CMD ["node", "apps/api/dist/index.js"]
