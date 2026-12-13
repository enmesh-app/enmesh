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

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV PORT=3000
ENV SERVE_WEB_DIST=true
WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends libarchive-tools p7zip-full poppler-utils util-linux \
 && rm -rf /var/lib/apt/lists/*

COPY --from=converter /app/target/release/enmesh-geometry-worker /usr/local/bin/enmesh-geometry-worker
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/packages/shared ./packages/shared
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/drizzle ./apps/api/drizzle
COPY --from=build /app/apps/web/dist ./apps/web/dist

RUN mkdir -p /data/inbox /data/derivatives /library

EXPOSE 3000
CMD ["node", "apps/api/dist/index.js"]
