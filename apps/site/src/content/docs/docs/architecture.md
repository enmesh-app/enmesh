---
title: System Architecture
description: Monorepo layout, PostgreSQL-only job queue, multi-tenant RLS isolation, and the Rust geometry pipeline.
---

Enmesh is structured as a single `pnpm + Cargo` monorepo under the **MIT** license.

## Monorepo layout

```text
enmesh/
├── apps/
│   ├── web/            # Vite + React 19 + Tailwind v4 + TanStack Virtual + Three.js
│   ├── api/            # Hono + TypeScript + Drizzle ORM + Better Auth + SSE
│   ├── extension/      # Manifest V3 Browser Capture extension scaffold
│   └── site/           # Astro + Starlight suite website & docs (enmesh.app)
├── workers/
│   └── geometry-rs/    # Rust worker (sqlx + tokio + STL/3MF/OBJ/PLY/GLB + ZIP VFS + Phong renderer)
├── packages/
│   ├── shared/         # Zod schemas, license taxonomy, search query AST, slicer URIs
│   └── ui/             # Radix UI + Tailwind v4 design system primitives
└── deploy/
    ├── docker-compose.yml
    ├── Dockerfile.app
    └── Dockerfile.worker
```

## Zero-Redis PostgreSQL job queue

Instead of deploying and operating Redis/Sidekiq alongside PostgreSQL, Enmesh coordinates all background work directly in PostgreSQL 17:

1. `apps/api` inserts rows into `jobs` across three priority lanes: `interactive` > `ingest` > `analysis`.
2. A PostgreSQL `AFTER INSERT` trigger fires `NOTIFY enmesh_jobs`.
3. `workers/geometry-rs` maintains a `PgListener` on `enmesh_jobs` (with a 2s fallback poll) and claims jobs atomically with `SELECT ... FOR UPDATE SKIP LOCKED`.
4. Progress updates and `thumbnail.ready` events emit `NOTIFY enmesh_events`, which `apps/api` fans out to connected browsers via Server-Sent Events (`/api/v1/events`).

## Multi-tenant Row-Level Security (RLS)

Every tenant-scoped table (`storage_sources`, `file_entries`, `geometry_fingerprints`, `model_sets`, `creators`, `tags`, `collections`, `workspace_settings`, `api_keys`, `jobs`, etc.) carries `org_id` and enforces a PostgreSQL RLS policy against `current_setting('app.current_org_id', true)::uuid`. All API data access executes inside `withOrgTx(orgId, ...)` transactions.

## Rust geometry & thumbnail worker

`workers/geometry-rs` natively parses binary/ASCII `STL`, multi-plate `3MF` (extracting Bambu Studio / OrcaSlicer `Metadata/plate_*.json`, `slice_info.config`, filament swatches, and embedded thumbnails), `OBJ`, `PLY`, and `GLB`.

For meshes without embedded previews, Enmesh renders 512×512 studio-lit isometric PNG thumbnails using a pure-Rust z-buffered software Phong rasterizer—eliminating headless GPU/EGL/X11 failure modes in containers. Each processed mesh also stores a Stage-4 translation- and scale-normalized `canonical_mesh_hash` in `geometry_fingerprints` to power near-instant duplicate detection.
