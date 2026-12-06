---
title: Local Development
description: Run the Enmesh pnpm + Cargo monorepo locally with hot-reload for API, React SPA, and Rust worker.
---

## Prerequisites

- **Node.js 22+** and **pnpm 10+**
- **Rust / Cargo** (edition 2021+)
- **Docker** (for PostgreSQL 17 + `pgvector`)

## Setup

```bash
# 1. Start PostgreSQL 17 + pgvector
docker compose -f deploy/docker-compose.yml up -d --wait postgres

# 2. Configure environment & local storage folders
cp .env.example .env
mkdir -p data/inbox data/derivatives data/library

# 3. Install workspace dependencies & apply SQL migrations
pnpm install
pnpm db:migrate
```

## Run all services in dev mode

```bash
# Terminal 1 — Hono API (http://localhost:3000) + Vite React SPA (http://localhost:5173)
pnpm dev

# Terminal 2 — Rust geometry & archive worker
pnpm dev:worker
```

> If port `3000` is already in use on your machine, set `PORT=3100`, `APP_ORIGIN=http://localhost:3100`, `BETTER_AUTH_URL=http://localhost:3100`, and `VITE_API_ORIGIN=http://localhost:3100` in `.env`. Vite reads `VITE_API_ORIGIN` automatically.

## Build, typecheck, and test

```bash
pnpm build          # Compiles @enmesh/shared, @enmesh/ui, @enmesh/api, and @enmesh/web
pnpm typecheck      # Runs TypeScript strict checks across all packages
pnpm test           # Runs Vitest unit tests (search AST, license helpers, storage confinement)
pnpm test:worker    # Runs Rust unit tests (STL/3MF/OBJ parsers, ZIP VFS, Phong thumbnailer)
```

## Site & docs preview

```bash
pnpm --filter @enmesh/site dev
```

Opens the suite landing page at `http://localhost:4321/` and Starlight docs at `http://localhost:4321/docs/`.
