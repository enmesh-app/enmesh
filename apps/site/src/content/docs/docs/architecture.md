---
title: System Architecture
description: Monorepo layout, PostgreSQL job queue, multi-tenant RLS isolation, and the Rust geometry pipeline.
---

Hub, Capture, and this site share a repository under the MIT license.
[Studio](https://github.com/enmesh-app/enmesh-studio) has its own repository.

## Delivery

Hub and Studio are independent web services. Users open them in a browser.
The [Compose bundle](/docs/getting-started/) pins Hub and its geometry worker to the same version.
Studio has a separate release cycle and a persistent project volume.
Capture is a browser extension. A remote scanner can send a catalog to Hub without direct database access.
CAD tools, slicers and printers remain independent.

## Monorepo Layout

```text
enmesh/
├── apps/
│   ├── web/            # Vite + React 19 + Tailwind v4 + TanStack Virtual + Three.js
│   ├── api/              # Hono + TypeScript + Drizzle ORM + Better Auth + SSE
│   ├── extension/      # Enmesh Capture browser extension (Manifest V3)
│   └── site/           # Astro + Starlight suite website & docs (enmesh.app)
├── workers/
│   └── geometry-rs/    # Rust worker (sqlx + tokio + STL/3MF/OBJ/PLY/GLB + archives + Phong renderer)
├── packages/
│   ├── shared/         # Zod schemas, license taxonomy, search query AST, slicer URIs
│   └── ui/             # Radix UI + Tailwind v4 design system primitives
└── deploy/
    ├── docker-compose.yml
    ├── Dockerfile.app
    └── Dockerfile.worker
```

## PostgreSQL Job Queue

Enmesh coordinates all background jobs directly in PostgreSQL 17 with no separate queue broker:

1. `apps/api` inserts rows into `jobs` across three priority lanes: `interactive`, `ingest`, and `analysis`.
2. A PostgreSQL `AFTER INSERT` trigger emits `NOTIFY enmesh_jobs`.
3. `workers/geometry-rs` runs a `PgListener` on `enmesh_jobs` (with a 2-second poll fallback) and claims rows atomically with `SELECT ... FOR UPDATE SKIP LOCKED`.
4. Workers emit `NOTIFY enmesh_events`, and `apps/api` forwards live progress to connected browsers over Server-Sent Events (`/api/v1/events`).

## Multi-Tenant Row-Level Security (RLS)

Each tenant table (`storage_sources`, `file_entries`, `model_sets`, `jobs`, and related tables) carries `org_id`. PostgreSQL RLS policies isolate rows by matching `current_setting('app.current_org_id', true)::uuid`. All tenant queries run inside `withOrgTx(orgId, ...)` transactions.

## Rust Geometry and Thumbnail Worker

`workers/geometry-rs` parses binary and ASCII `STL`, `OBJ`, `PLY`, `GLB`, and multi-plate `3MF` files natively in Rust. Multi-plate `3MF` parsing extracts Bambu Studio and OrcaSlicer `Metadata/plate_*.json`, `slice_info.config`, filament swatches, and embedded previews.

If a file contains a preview, the worker uses it.
Otherwise, it renders a 512 × 512 thumbnail from the mesh without a GPU or display.
It uses WebP for STEP, IGES, and FBX files and PNG for other meshes.
For duplicate detection, the worker stores a normalized mesh hash (`canonical_mesh_hash`) in `geometry_fingerprints`.
