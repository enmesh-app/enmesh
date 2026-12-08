---
title: Public Roadmap
description: Milestone breakdown from Milestone 1 through Milestone 4 fleet convergence.
---

Track live status, priorities, and issues across the suite on the [Enmesh Suite Roadmap](https://github.com/orgs/enmesh-app/projects/1) GitHub Project board.

## Milestone 1: Foundation, Dual Storage, Catalog, and 3D Viewer (Live)

- pnpm and Cargo monorepo under MIT with three-container Docker Compose (`app`, `geometry-worker`, `postgres/pgvector`).
- Drizzle PostgreSQL schema with `pgvector` HNSW indexes, Row-Level Security (`org_id`), and `SKIP LOCKED` plus `LISTEN/NOTIFY` job queue with SSE updates.
- Better Auth, reverse-proxy SSO headers, revocable `enm_...` API keys, first-run Instance Admin wizard, and multi-workspace switcher.
- Dual storage adapters (`local_ro` NAS + `local_rw` Managed Inbox + `s3`) and in-place ZIP archive VFS with 2x2 3D contact sheets.
- Pure-Rust `STL`, multi-plate `3MF`, `OBJ`, `GLB`, and `PLY` parser, software Phong thumbnail renderer, and Stage-4 canonical mesh hashing.
- Interactive Three.js 3D viewer, desktop slicer URI handoffs, Virtual Model Sets, 3-part usage rights tracking, and Profile and Workspace Settings.

## Milestone 1.5: Suite Bridge and Hardening (Next)

- Native Enmesh Studio to Enmesh Hub revision ingest API (`POST /api/v1/ingest/revisions`) and Manyfold v0 compatibility shim.
- Short-lived signed download tokens and streaming `STL` to `3MF` wrapping for desktop slicer URI handoffs.
- Byte-matched Enmesh Hub to Printbuddy push handoff route and UI button.
- Enmesh Studio native Hub ingest client, Docker Compose guide, and physical printer profile testing.
- Dependabot vulnerability triage plus PostgreSQL RLS, API, and web integration test suites.

## Milestone 2: Full Archives, CAD Formats, 7-Stage Dedup, and Measurements

- Extend Archive VFS to `RAR`, `7Z`, `TAR/TGZ`, and S3 HTTP Range `ZIP` inspection.
- Add native Rust SolidCraft (`STEP`, `IGES`), `FBX`, `rhino3dm` (`3DM`), and Fusion (`.f3d`, `.f3z`) support.
- Finish 7-stage duplicate detection (`pgvector` 128-dim PCA/D2 shape vectors and side-by-side 3D diff queue).
- Interactive 3D measurements with undo/redo, timestamped screenshots, Smart Collections, and bulk metadata edits.

## Milestone 3: Browser Capture, Print Queue, AI Search, and MCP

- Enmesh Capture MV3 extension for Printables, MakerWorld, Thingiverse, Patreon, Cults3D, MyMiniFactory, Thangs, GitHub Releases, and generic links.
- Manual Print Queue with batches and CSV/PDF checklists, Filament Library, and print failure tracking.
- Optional thumbnail captions from Ollama or an OpenAI-compatible endpoint. Captions extend text search, and Ollama embeddings add matches by meaning.
- Optional Jev decisions for README rights, Capture metadata, file roles, search ranking, and Studio visual review. Geometry rules shortlist duplicate files before the separate thumbnail comparison.
- Enmesh Hub MCP server and multi-provider LLM backends for Enmesh Studio.

## Milestone 4: Fleet and Workshop Convergence

- G-code revision tracking and layer previews linked directly to Model Sets.
- Live printer fleet adapters for Moonraker/Klipper, Bambu LAN, PrusaLink, and Spoolman.
- Cross-slicer 3MF converter, local NAS sync agent for hosted workspaces, and multi-body assemblies in Enmesh Studio.
