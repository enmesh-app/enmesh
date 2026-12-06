---
title: Public Roadmap
description: Transparent milestone breakdown from Milestone 1 (live today) through v2/v3 fleet convergence.
---

Track live status, priorities, and individual work items across the entire suite on the **[Enmesh Suite Roadmap](https://github.com/orgs/enmesh-app/projects/1)** GitHub Project board.

## Milestone 1 — Foundation, Dual Storage, Catalog & 3D Viewer *(Live)*

- `pnpm + Cargo` monorepo under MIT with 3-container Docker Compose (`app`, `geometry-worker`, `postgres/pgvector`, zero Redis).
- Drizzle PostgreSQL schema with `pgvector` HNSW indexes, Row-Level Security (`org_id`), and `SKIP LOCKED` + `LISTEN/NOTIFY` job queue with SSE live progress.
- Better Auth, reverse-proxy SSO headers, revocable `enm_...` API keys, first-run Instance Admin wizard, and multi-workspace switcher.
- Dual storage drivers (`local_ro` read-only NAS + `local_rw` Managed Inbox + `s3` S3/R2) and in-place ZIP archive VFS with 2×2 3D contact-sheet previews.
- Pure-Rust `STL`, multi-plate `3MF`, `OBJ`, `GLB`, and `PLY` parser + software Phong thumbnail renderer + Stage-4 canonical mesh hashing.
- Interactive Three.js 3D viewer, 1-click desktop slicer handoffs, Virtual Model Sets, 3-part Rights & Licensing + Creator merchant tiers, and full Profile & Workspace Settings.

## Milestone 1.5 — Suite Bridge & Hardening *(Next)*

- Native Enmesh Studio → Enmesh Hub revision ingest API (`POST /api/v1/ingest/revisions`) and Manyfold v0 compatibility shim.
- Short-lived signed download tokens and on-the-fly streaming `STL → 3MF` wrapping for desktop slicer URI handoffs.
- Verified Enmesh Hub → Printbuddy push handoff route and UI action.
- Enmesh Studio native Hub ingest client, Docker Compose guide, and physical printer profile verification.
- Dependabot vulnerability triage plus PostgreSQL RLS/API and web integration test coverage.

## Milestone 2 — Full Archives, CAD Formats, 7-Stage Dedup & Measurements

- Extend Archive VFS to `RAR`, `7Z`, and `TAR/TGZ`.
- Headless F3D / OpenCASCADE + `rhino3dm` + Fusion `.f3d`/`.f3z` support (`STEP` assembly trees & part colors, `FBX`, `3DM`).
- Full 7-stage geometry-aware duplicate detection (`pgvector` 128-dim PCA/D2 shape vectors + side-by-side 3D diff review queue).
- Interactive 3D point-to-point & bounding-box measurement tool (undo/redo), timestamped screenshots, Smart Collections, and bulk metadata editing.

## Milestone 3 — Browser Capture, Print Queue, AI Search & MCP

- **Enmesh Capture** MV3 extension (Printables, MakerWorld, Thingiverse, Patreon, Cults3D, MyMiniFactory, Thangs, GitHub Releases + generic fallback).
- On-the-fly streaming `STL → 3MF` wrapping for slicer URIs.
- Manual Print Queue (batches, CSV/PDF checklists), filament library, and print-run failure tracking.
- Opt-in per-workspace BYOK + local Ollama AI vision tagging and hybrid FTS + `pgvector` semantic search.
- MCP server + full Printbuddy / Enmesh Studio bidirectional workflow UI.

## Milestone 4 — v2/v3 Fleet & Workshop Convergence

- G-code revision tracking and layer previewing tied directly to Model Sets.
- Live printer fleet integration (Moonraker/Klipper, Bambu LAN, PrusaLink, Spoolman, Printbuddy) and deeper workflows with Enmesh Studio.
- Cross-slicer 3MF converter and optional NAS sync daemon for hosted cloud workspaces.
