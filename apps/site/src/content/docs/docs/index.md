---
title: Introduction to Enmesh
description: Open-source (Apache-2.0), self-hosted SaaS 3D parts library, in-place archive browser, Rust geometry worker, and print workshop hub.
---

**Enmesh** is an Apache-2.0 open-source, self-hosted 3D parts hub designed for makers, print farms, and studios who want commercial-SaaS polish without cloud lock-in or copyleft restrictions.

![Enmesh Hub catalog showing rendered 3D thumbnails, ZIP contact sheet preview, millimeter dimensions, and workspace usage rights](/screenshots/catalog.png)

## What makes Enmesh different

- **3-container Docker footprint, zero Redis:** Runs `app` (Hono API + React 19 SPA), `geometry-worker` (Rust), and `postgres` (PostgreSQL 17 + `pgvector`). Background job queues use `FOR UPDATE SKIP LOCKED` + `LISTEN/NOTIFY` with live SSE UI updates.
- **Strictly read-only NAS indexing:** Point Enmesh at existing local drives or Synology/TrueNAS mounts (`local_ro`). It never moves, renames, or drops sidecar files into your library folders. Web uploads and derivatives write strictly to your Managed Inbox (`local_rw`) or S3/R2 bucket.
- **In-place archive VFS:** Browse compressed ZIP model packs with automatic 2×2 3D contact sheets and stream single STL, OBJ, or 3MF members into the Three.js viewer on demand—never forcing full archive extraction.
- **Rights holder vs. license terms:** Separate what a license permits from *who actually holds it* (`Owned`, `Commercial License Held`, `Personal Use Only`, `Third-Party / Client Exclusive`, `Unverified`), paired with Creator-level merchant tier tracking.
- **Multi-tenant from Day 1, zero-friction solo:** PostgreSQL Row-Level Security isolates every workspace, while a First-Run Setup Wizard lets a solo homelabber go from `docker compose up` to browsing models in under two minutes.

## Next steps

- [Quick Start (Docker Compose)](/docs/getting-started/) — run the full 3-container stack in minutes.
- [System Architecture](/docs/architecture/) — explore the monorepo, database RLS, and Rust worker pipeline.
- [The Enmesh Suite](/docs/suite/) — see how Enmesh Hub, Enmesh Capture, and Enmesh Studio fit together.
