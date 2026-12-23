# syntax=docker/dockerfile:1.7
# Multi-stage build for Enmesh App (Hono API + static Vite React SPA)

FROM rust:1-bookworm AS converter
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY workers/geometry-rs ./workers/geometry-rs
RUN cargo build --locked --release --manifest-path workers/geometry-rs/Cargo.toml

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
 && mkdir -p scripts \
 && cp /app/apps/api/scripts/verify-runtime.mjs scripts/ \
 && chmod -R a+rX /runtime /app/apps/web/dist

FROM cgr.dev/chainguard/wolfi-base@sha256:0832f44406b8c9adac5783a829e2cae1daa7a7f32f56e61135f13151995385fc AS packages
ARG ENMESH_EXTERNAL_ARCHIVE_HELPERS=0
RUN --mount=type=bind,source=deploy/wolfi.sh,target=/wolfi.sh sh /wolfi.sh hub

FROM scratch AS runtime
COPY --from=packages /wolfi/ /
COPY LICENSE /usr/share/doc/enmesh/LICENSE
WORKDIR /app
ENV NODE_ENV=production PORT=3000 SERVE_WEB_DIST=true
COPY --from=base /usr/local/bin/node /usr/local/bin/node
COPY --from=base /usr/local/LICENSE /usr/share/doc/node/LICENSE
COPY --chmod=755 deploy/prepare-data.sh /usr/local/bin/prepare-data
COPY --from=converter /app/target/release/enmesh-geometry-worker /usr/local/bin/enmesh-geometry-worker
COPY --from=production /runtime ./apps/api
COPY --from=build /app/apps/web/dist ./apps/web/dist

USER 65532:65532
RUN --network=none node apps/api/scripts/verify-runtime.mjs \
 && cd apps/api \
 && node --input-type=module -e "await import('@enmesh/shared'); await import('./dist/app.js')"

EXPOSE 3000
CMD ["node", "apps/api/dist/index.js"]
