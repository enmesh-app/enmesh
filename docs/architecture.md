# Architecture & Technical Specification — Enmesh (Self-Hosted SaaS 3D Parts Hub)

> [!NOTE]
> **Status:** All v1 product, brand, org/repo, architecture, and **Enmesh Studio ↔ Printbuddy** integration decisions are locked in. Ready to scaffold Milestone 1.

---

## 1. Locked-In Decision Summary (ADR)

| Decision | Locked Choice |
| :--- | :--- |
| **License & Ethos** | **Apache-2.0** — pure permissive OSS ("free as in freedom and beer"), engineered with commercial-SaaS polish and optional managed hosting readiness. |
| **Tenancy & UX** | **Dual-mode from Day 1:** Strict multi-tenant `organization_id` / `workspace_id` isolation (PostgreSQL RLS), paired with a zero-friction solo homelab/NAS experience. |
| **Deployment Topology** | **3-container Docker Compose** (`app`, `geometry-worker`, `postgres` w/ `pgvector`) — **no Redis**. Job queues & worker coordination run on PostgreSQL (`SKIP LOCKED` + `LISTEN/NOTIFY`), scaling horizontally to K8s/cloud for SaaS. |
| **Authentication** | **Better Auth** supporting OIDC/SSO & trusted reverse-proxy headers (Authentik, Authelia, Cloudflare Access) out of the box, plus email/password, Passkeys, and Org RBAC. If no SSO is configured, a **first-run setup wizard** creates the initial Instance Admin. |
| **Storage & Write Policy** | **Dual storage adapter in v1:** S3/R2 object storage + **strictly read-only** local/NAS volume mounts by default. Web uploads & Browser Capture write to a dedicated managed **Inbox/Library** target (S3 or writable folder). Dedup cleanup supports virtual hide + opt-in recoverable trash on writable targets. |
| **Tech Stack** | **pnpm + Cargo monorepo:** Vite + React SPA (`apps/web`), standalone Hono/Fastify TypeScript API (`apps/api`), Rust + F3D/OpenCASCADE geometry & archive worker (`workers/geometry-rs`), MV3 Browser Capture extension (`apps/extension`), PostgreSQL 17 + `pgvector`. |
| **Feature Scope (v1 Parity)** | Full Meshory parity: in-place `ZIP`/`RAR`/`7Z`/`TAR` browsing, Virtual Model Sets, commercial license filtering, 7-stage geometry-aware dedup, `STL`/`3MF`/`OBJ`/`FBX`/`GLB`/`PLY`/`STEP`/`3DM`/`F3D` + measurements, 1-click slicer URI handoff + Print Queue, Browser Capture (Printables, MakerWorld, Thingiverse, Patreon, Cults3D, MyMiniFactory, Thangs, GitHub Releases + generic fallback), and opt-in BYOK + Ollama AI tagging & semantic search. |
| **Workshop & Fleet Roadmap** | **v1:** Manual Print Queue, filament library, 1-click slicer URI handoff, pluggable adapters + **Enmesh Studio** & **Printbuddy** integrations. **v2/v3:** Full print-farm suite (G-code revisions, live Moonraker/Klipper/Bambu status, direct print dispatch, potential merge/parity with Enmesh Studio & Printbuddy). |

---

## 2. Monorepo Layout

```text
enmesh/
├── apps/
│   ├── web/                  # Vite + React 19 + TS + Tailwind + TanStack Query/Virtual + Three.js (R3F)
│   ├── api/                  # Hono/Fastify + TS + Drizzle ORM + Better Auth + OpenAPI/tRPC + MCP server
│   └── extension/            # WXT / Manifest V3 Browser Capture extension (Chrome, Edge, Brave, Firefox)
├── workers/
│   └── geometry-rs/          # Rust worker (sqlx + tokio) + F3D/OpenCASCADE + rhino3dm + libarchive
├── packages/
│   ├── shared/               # Shared Zod schemas, license taxonomy, search query AST, URI protocols
│   └── ui/                   # Design system primitives (shadcn/Radix-based, dark/light SaaS polish)
├── deploy/
│   ├── docker-compose.yml    # 3-container homelab stack (app + geometry-worker + postgres/pgvector)
│   ├── Dockerfile.app        # Serves static Vite SPA + API from one container in self-hosted mode
│   └── Dockerfile.worker     # Rust binary + headless F3D (OSMesa/EGL) + libarchive + 7z/unrar
├── LICENSE                   # Apache-2.0
└── pnpm-workspace.yaml
```

> [!TIP]
> Serving the compiled Vite SPA from the `api` container in self-hosted Docker Compose keeps the homelab footprint to **3 containers total** (`app`, `geometry-worker`, `postgres`), while SaaS deployments can serve `apps/web` from a CDN/edge and scale `apps/api` and `workers/geometry-rs` independently.

---

## 3. Core Subsystems Design

### 3.1 Dual Storage & Virtual Archive VFS
- Every stored resource resolves through a unified `StorageDriver` interface (`s3`, `local_ro`, `local_rw`):
  - **Read-only local/NAS mounts:** Indexed in place via periodic + `inotify`/polling scans. Never writes sidecar files or modifies user folders.
  - **Managed Inbox target (S3/R2 or writable folder):** Receives drag-and-drop web uploads, Browser Capture imports (organized cleanly by creator/source), and generated derivatives (thumbnails, web `.glb` previews, extracted metadata).
- **In-Place Archive Browsing (`ZIP`, `RAR`, `7Z`, `TAR/TGZ`):**
  - The Rust worker scans archive headers via `libarchive` (and HTTP Range requests for S3 `ZIP` central directories) and inserts virtual `file_entries` rows pointing to `(parent_archive_id, inner_path, compressed_size, uncompressed_size, byte_offset)`.
  - Single-file previews, thumbnails, and slicer handoffs stream only the requested member on demand—never forcing full archive extraction.

### 3.2 PostgreSQL-Only Job Queue (Zero Redis)
- Shared `jobs` table in PostgreSQL with `job_type`, `org_id`, `priority`, `payload_json`, `status`, `attempts`, `locked_by`, `locked_at`, `run_after`.
- **Rust workers** claim jobs using `SELECT ... FOR UPDATE SKIP LOCKED` and wake instantly via PostgreSQL `LISTEN/NOTIFY` (with a 2s fallback poll).
- **Live UI progress** (scan progress, thumbnail rendering, dedup runs) streams to the browser via Server-Sent Events (SSE) from `apps/api` backed by Postgres `LISTEN/NOTIFY`.
- Job lanes prevent starvation: `interactive` (on-demand preview/extract) > `ingest` (scan/3MF parse/thumbnail) > `analysis` (7-stage dedup, AI tagging).

### 3.3 Geometry, CAD Rendering & 7-Stage Duplicate Pipeline (`workers/geometry-rs`)
1. **Format Ingestion:**
   - **Native Rust:** Fast binary/ASCII `STL`, `OBJ`, `PLY`, `GLB/glTF`, and full `3MF` XML parsing (Bambu Studio / OrcaSlicer / PrusaSlicer multi-plate configs, embedded thumbnails, filament slots, print times/weights).
   - **Headless F3D / OpenCASCADE (`f3d` / OCCT):** `STEP`/`STP` (preserving assembly tree & part colors), `FBX`, `IGES`, plus consistent studio-lit WebP thumbnails & optimized web `.glb` derivatives.
   - **Rhino & Fusion:** `rhino3dm` for `.3dm` meshes; ZIP/preview + body extraction for Fusion `.f3d`/`.f3z`.
2. **7-Stage Duplicate Detection:**
   - **Stage 1–2 (Exact):** File size + raw `SHA-256` (catches exact copies across folders & archives).
   - **Stage 3 (Archive Manifest):** Sorted hash of archive member hashes (catches re-zipped or renamed packs).
   - **Stage 4 (Canonical Mesh Hash):** Vertex-quantized, translation/scale-normalized sorted triangle hash (catches re-exported ASCII↔binary STLs or format conversions like STL↔3MF).
   - **Stage 5 (Shape Geometry Vector):** PCA-aligned D2 distance distribution + bounding-box aspect ratio + volume/surface-area invariants → 128-dim vector stored in `pgvector` (HNSW index) to surface remesh/decimation/rotation near-duplicates.
   - **Stage 6 (Relative Positioning / Assembly):** Multi-part component overlap scoring across folders.
   - **Stage 7 (Folder / Pack Matching):** Aggregated Jaccard similarity of member fingerprints across folders/archives.
   - Exact matches auto-group; near-duplicates enter a **side-by-side 3D diff review queue**.

### 3.4 Organization, Search & Commercial License Tracking
- **Virtual Model Sets:** Many-to-many grouping of 3D files, multi-plate 3MFs, sliced G-codes, photos, PDFs, and readmes across arbitrary folders/archives into one unified card with custom cover, creator, source URL, and notes.
- **Commercial License Taxonomy:** First-class structured fields (`license_spdx`, `commercial_prints_allowed: boolean | unknown`, `attribution_required`, `source_terms_url`) with 1-click toolbar filtering (`license:commercial`) and query syntax (`-tag:unsupported format:3mf creator:"..."`).
- **Smart Collections:** Saved JSON filter AST queries that update dynamically as new files arrive.
- **Opt-In AI Tagging & Semantic Search:** Configured per workspace/library (BYOK OpenRouter, OpenAI, Anthropic, Gemini, or local Ollama/OpenAI-compatible endpoint). Sends rendered multi-angle thumbnails + filename context to vision LLM → stores tags/descriptions + text embeddings in `pgvector` for hybrid FTS + vector semantic search.

### 3.5 Interactive Web 3D Viewer & Slicer Handoff
- **Viewer (`Three.js` / R3F):** Smooth orbit/pan/zoom, multi-plate 3MF switcher, STEP assembly tree visibility toggles & part colors, wireframe/X-ray/matcap modes, **interactive point-to-point & bounding-box measurement tool with undo/redo**, and timestamped screenshot capture.
- **1-Click Slicer Handoff:** Short-lived signed URLs launched via desktop protocol schemes (`orcaslicer://`, `bambustudio://`, `prusaslicer://`, `cura://`), with on-the-fly streaming `STL → 3MF` wrapping where slicers require 3MF URIs.

### 3.6 Browser Capture Extension (`apps/extension`)
- Manifest V3 extension (Chrome, Edge, Brave, Firefox) paired to any self-hosted or SaaS instance URL + workspace via scoped API key / OAuth PKCE.
- Site-specific extractors for **Printables, MakerWorld, Thingiverse, Patreon, Cults3D, MyMiniFactory, Thangs, GitHub Releases**, plus a **generic page fallback** that detects downloadable `.stl`/`.3mf`/`.step`/`.zip`/`.rar`/`.7z` links and page metadata/images.
- Supports browser-session-authenticated downloads (essential for Patreon, Cults3D, and private MakerWorld/MMF libraries) by uploading directly from the extension to the target workspace's Managed Inbox.

---

## 4. Database Schema Highlights (PostgreSQL 17 + `pgvector`)

Core tenant-scoped tables (all carrying `org_id` + RLS policy):
- `organizations`, `users`, `memberships`, `api_keys`, `sso_providers`
- `storage_sources` (`kind: s3 | local_ro | local_rw`, root config, scan schedule, AI opt-in settings)
- `file_entries` (virtual file/archive-member graph, `sha256`, `format`, `dimensions_mm`, `plate_count`, `thumbnail_key`, `web_glb_key`, `extracted_meta_json`)
- `geometry_fingerprints` (`canonical_mesh_hash`, `shape_vector vector(128)`, `tri_count`, `volume_mm3`, `bbox_ratios`)
- `duplicate_groups` & `duplicate_group_items` (`match_stage`, `confidence`, `resolution_status`)
- `model_sets`, `model_set_items`, `creators`, `tags`, `collections` (manual & smart `filter_ast`)
- `ai_enrichments` (`description`, `suggested_tags`, `embedding vector(1536)`, `provider`, `model`)
- `print_queue_items`, `print_runs`, `filaments`, `integration_connections`

---

## 5. Phased Implementation Roadmap

### Milestone 1 — Foundation, Dual Storage, Catalog & 3D Viewer
- Scaffold `pnpm + Cargo` monorepo, Apache-2.0 license, 3-container Docker Compose (`app`, `geometry-worker`, `postgres/pgvector`), Drizzle schema + RLS.
- Better Auth + OIDC/proxy-header auth + first-run Instance Admin wizard + Org/Workspace switcher.
- Dual storage adapters (`s3` + `local_ro` NAS scanner + Managed Inbox) + Postgres job queue + SSE live progress.
- `STL`, `3MF` (multi-plate metadata), `OBJ`, `GLB`, `PLY` + companion media + in-place `ZIP` browsing.
- Rust headless thumbnailing + virtualized high-density grid UI + Three.js 3D viewer + Model Sets, tags, creators, commercial license filter, full-text search.

### Milestone 2 — Full Archives, CAD Formats, 7-Stage Dedup & Measurements
- Extend Archive VFS to `RAR`, `7Z`, `TAR/TGZ`.
- Add F3D/OpenCASCADE + `rhino3dm` + Fusion `.f3d`/`.f3z` support (`STEP` assembly trees/colors, `FBX`, `3DM`).
- Implement 7-stage geometry-aware duplicate detection (`pgvector` shape vectors + side-by-side 3D comparison queue).
- Interactive 3D measurement tool (undo/redo) + screenshots + Smart Collections + bulk metadata editor.

### Milestone 3 — Browser Capture, Slicer Handoff, Print Queue & AI Search
- MV3 Browser Capture extension (Printables, MakerWorld, Thingiverse, Patreon, Cults3D, MyMiniFactory, Thangs, GitHub Releases + generic fallback).
- 1-click slicer URI handoff (`orcaslicer://`, `bambustudio://`, `prusaslicer://`, `cura://`) with on-the-fly STL→3MF packaging.
- Manual Print Queue (batches, CSV/PDF checklists), filament library, print history & failure tracking.
- Opt-in per-library BYOK + Ollama AI vision tagging & hybrid FTS + `pgvector` semantic search.
- MCP server + REST/Webhook integration layer wired to **Enmesh Studio** and **Printbuddy**.

### Milestone 4 — v2/v3 Fleet & Workshop Convergence
- G-code revision tracking & layer previewing tied to Model Sets.
- Live printer fleet integration (Moonraker/Klipper, Bambu LAN, PrusaLink, Spoolman) — deep integration or convergence with Printbuddy & Enmesh Studio.
- Cross-slicer 3MF converter + optional NAS sync daemon for hosted SaaS users + WASM parametric tools.

---

## 6. Verified Enmesh Studio ↔ Printbuddy v1 Integration Contract

### 6.1 Inspected Repository Checkouts
- **Enmesh Studio:** `codex/manyfold-export` @ `92099fe2dec4bad10ddfc64cbd198c552e159d37`
- **Enmesh Library Handoff (worktree):** `codex/printbuddy-library-handoff` @ `901792e5f7e4675aa14104b90d4e2f34d9267003`
- **Printbuddy:** `codex/rinkhals-ace-pro-73` @ `e68052798e5d05effd2c74414a41728cd4b1dab5`

### 6.2 Confirmed Printbuddy Library API & Auth Behavior
Base API prefix: `app_settings.api_prefix = "/api/v1"` (`backend/app/core/config.py:87`), mounted at `/api/v1/library` (`backend/app/main.py:6859`).

| Operation | Endpoint | Auth / Permission Applied | Request / Response Contract |
| :--- | :--- | :--- | :--- |
| **List files** | `GET /api/v1/library/files` | `auth_middleware` + `require_permission_if_auth_enabled(Permission.LIBRARY_READ)` | Query: `folder_id`, `project_id`, `include_root: bool = True`. Returns `list[FileListResponse]` (`id`, `folder_id`, `filename`, `file_type`, `file_size`, `thumbnail_path`, `source_type`, `print_count`, `duplicate_count`, `created_by_id`, `created_at`, plus extracted print metadata). Header: `Cache-Control: no-cache, no-store, must-revalidate`. |
| **Upload file** | `POST /api/v1/library/files` | `auth_middleware` + `require_permission_if_auth_enabled(Permission.LIBRARY_UPLOAD)` | `multipart/form-data` field `file` (+ optional `folder_id`, `generate_stl_thumbnails=True`, `target_printer_id`). Returns **HTTP 200** `FileUploadResponse` (`id`, `filename`, `file_type`, `file_size`, `thumbnail_path`, `duplicate_of`, `metadata`). |
| **Download bytes** | `GET /api/v1/library/files/{file_id}/download` | `auth_middleware` + `require_permission_if_auth_enabled(Permission.LIBRARY_READ)` | Streams raw bytes (`application/octet-stream`); `404` if missing or soft-deleted (`deleted_at IS NOT NULL`). |
| **Queue sliced file** | `POST /api/v1/library/files/add-to-queue` | `require_permission_if_auth_enabled(Permission.QUEUE_CREATE)` | Body: `{ "file_ids": [int] }`. Only accepts `.bgcode`, `.gcode`, `.gcode.3mf`. Returns `{ added, errors }`. |
| **Slicer token** | `POST /api/v1/library/files/{file_id}/slicer-token` | `require_permission_if_auth_enabled(Permission.LIBRARY_READ)` | Returns `{ "token": str }` (5-min single-use token consumed at `GET /api/v1/library/files/{file_id}/dl/{token}/{filename}`). |
| **Viewer deep-link** | `GET {public_origin}/gcode-viewer?library_file={file_id}` | Browser session (SPA route) | Opens Printbuddy React UI with embedded PrettyGCode preview for `file_id`. |

**Verified Auth Rules & Gotchas (`backend/app/core/auth.py` & `main.py`):**
1. **Auth disabled (`auth_enabled != "true"`):** All `/api/v1/library/*` routes allow unauthenticated calls.
2. **Auth enabled (`auth_enabled == "true"`):** Accepts either a user JWT (`Authorization: Bearer <jwt>`, enforcing RBAC `Permission.LIBRARY_READ` / `LIBRARY_UPLOAD`) **or** an API key (`X-API-Key: bb_<token>` or `Authorization: Bearer bb_<token>`).
3. **Important API-key nuance:** In `require_permission_if_auth_enabled`, any valid, enabled, unexpired `bb_...` API key passes all non-admin permissions (including `library:read`, `library:upload`, `queue:create`, and `require_ownership_permission` returns `can_modify_all=True`) regardless of the key's `can_queue` / `can_control_printer` / `can_read_status` flags, and returns `current_user = None` (so uploaded `LibraryFile.created_by_id` is `NULL`).
4. **Root-only default listing gotcha:** `GET /api/v1/library/files` defaults to `include_root=True` (only `folder_id IS NULL`). Any client uploading into a non-root `folder_id` MUST pass `?folder_id=<id>` (or `?include_root=false`) when reconciling existing files.
5. **Non-idempotent server upload:** `POST /api/v1/library/files` calculates SHA-256 and sets `duplicate_of` in the response, **but still creates a new `LibraryFile` row and disk copy**. Clients must deduplicate/reconcile on their side.
6. **Bambu raw `.gcode` rejection:** Omitting `target_printer_id` allows raw `.gcode` uploads (`printer_provider=None`); passing a Bambu `target_printer_id` rejects raw `.gcode` with HTTP `400` (Bambu network mode requires `.gcode.3mf`).

### 6.3 Verified Enmesh Studio Client State Machine & Retry Rules (`workbench/printbuddy.py` & `web.py`)
Enmesh Studio's existing Printbuddy handoff (`POST /api/jobs/{job_id}/printbuddy`, `maker` OIDC role required) establishes the exact safety baseline our new platform preserves and generalizes:
1. **Origin & Redirect Safety:** Requires exact `https://` origin (or `http://127.0.0.1` / `http://localhost` loopback) and disables HTTP redirects (`_NoRedirect`) so `X-API-Key` is never forwarded to another host.
2. **Per-Artifact Lock & Local Integrity:** Acquires non-blocking `flock` (`409` on concurrent push) and verifies local artifact bytes match the recorded SHA-256 and byte length before network I/O.
3. **Deterministic Correlation Filename:** `enmesh-{safe_stem}-{job_id}.gcode` (bounded regex) allows duplicate-free reconciliation without requiring server-side idempotency keys.
4. **Uncertain-Outcome Reconciliation (`reconcile_only`):**
   - Before uploading, writes a `pending: true` receipt (`origin`, `sha256`).
   - **4xx (`PrintbuddyRejected`):** Treated as definitively not persisted — clears the pending receipt so a subsequent attempt may safely re-upload.
   - **5xx / Timeout / Transport Error:** Keeps `pending: true` receipt; subsequent retries run in `reconcile_only=True` mode (lists `/api/v1/library/files`, finds matching filename, downloads and SHA-256 verifies the bytes, and returns the existing `id` without issuing a second `POST`). If not yet visible, raises `PrintbuddyPending` (`409`) rather than risking a duplicate upload.
5. **Mandatory Readback Verification:** After receiving `id` from `POST /api/v1/library/files`, downloads `GET /api/v1/library/files/{id}/download` and asserts exact byte length + SHA-256 before marking the receipt complete.

### 6.4 Bidirectional v1 Contract for the New Enmesh Platform
1. **Enmesh Studio → Enmesh Library (Push CAD Revisions + Sliced G-Code):**
   - **Native Enmesh Ingest API (`POST /api/v1/ingest/revisions`):** Accepts a multi-file revision bundle (`model.FCStd`, `model.stl`, `program.py`, `measurements`, `features`, `checks`, optional `output.gcode` + `review.json`) with an explicit `Idempotency-Key` header (`enmesh-rev:{project_id}:{revision_id}`) — creating/updating a first-class **Model Set** with full CAD provenance.
   - **Optional Manyfold v0 Compatibility Endpoint (`POST /upload`, `PATCH /upload/{id}`, `POST /models`):** Lets unmodified `enmesh-studio` (`workbench/manyfold.py`) save directly into Enmesh on Day 1 simply by pointing `STUDIO_MANYFOLD_ORIGIN` at Enmesh.
2. **Enmesh Library → Printbuddy (Push-to-Printbuddy Handoff):**
   - Implements the exact verified `PrintbuddyClient` state machine from `workbench/printbuddy.py` (in TypeScript inside `apps/api`), supporting `.gcode`, `.gcode.3mf`, `.bgcode`, `.3mf`, and `.stl` with `folder_id` reconciliation (`?include_root=false` / `?folder_id=`), byte-verified readback, optional 1-click `POST /api/v1/library/files/add-to-queue`, and deep-linking to `{public_origin}/gcode-viewer?library_file={id}`.
3. **Printbuddy → Enmesh Library (Browse, Pull & Print-History Callback):**
   - Modeled directly on Printbuddy's existing `backend/app/api/routes/gyroidvault.py` integration pattern.
   - Expose clean, revocable-API-key-authenticated endpoints (`GET /api/v1/health`, `GET /api/v1/auth/me`, `GET /api/v1/models`, `GET /api/v1/models/{id}`, `GET /api/v1/files/{id}/download`, `POST /api/v1/models/{id}/prints`) so Printbuddy can browse Enmesh, deduplicate imports via stable `source_url`, and report completed/failed prints back into Enmesh's Print History.

---

## 7. Brand Architecture, GitHub Org & Suite Map

### 7.1 Naming & Suite Hierarchy
- **Umbrella Brand & Flagship Platform:** **Enmesh**
  - **Enmesh Hub / Vault** *(v1 Core App)* — The Meshory-parity self-hosted SaaS 3D Parts Library, Archive VFS, Geometry Dedup, Print Queue, and Integration Hub.
  - **Enmesh Capture** *(v1 Browser Extension)* — MV3 extension (`apps/extension`) capturing models, metadata, and creator packs directly into your Enmesh workspace.
  - **Enmesh Studio** *(v1 Companion Workbench → v2 Native `/studio` Module)* — Existing conversational FreeCAD + OrcaSlicer design workbench; stays intact on its isolated CAD worker in v1, connected via shared OIDC, top-bar app switcher, Manyfold v0 shim, and the native Enmesh revision-bundle ingest API.
  - **Printbuddy** *(v1 Bidirectional Fleet Partner → v2/v3 Fleet Convergence)* — Connected bidirectionally in v1 (verified push + queue/viewer deep-link AND Printbuddy-side browse/pull/print-history sync).

### 7.2 GitHub Org, Repositories & Packaging
- **GitHub Organization:** [`enmesh-app`](https://github.com/enmesh-app)
- **Domain:** [`enmesh.app`](https://enmesh.app) (`studio.enmesh.app`, `docs.enmesh.app`, `cloud.enmesh.app`)
- **Flagship Repository:** [`enmesh-app/enmesh`](https://github.com/enmesh-app/enmesh) (pnpm + Cargo monorepo, `@enmesh/*` workspace packages, `ghcr.io/enmesh-app/enmesh` and `ghcr.io/enmesh-app/worker`).
- **Companion Repositories:** Transfer `cpritchett/enmesh-studio` into `enmesh-app/enmesh-studio` when ready.

```mermaid
flowchart TB
    Ext["Enmesh Capture (MV3 Extension)"] -->|API Key / OAuth| Hub
    Studio["Enmesh Studio (FreeCAD + Orca)"] -->|"v1 Native Ingest API (+ Manyfold v0 shim)"| Hub
    Hub["Enmesh (Hub / Vault — Flagship App)<br/>React SPA + Hono API + Rust/F3D Worker + PG/pgvector"]
    Hub -->|"Push + Byte-Verified Reconciliation + Queue"| PB["Printbuddy (Fleet & Slicer)"]
    PB -->|"Browse / Pull (source_url dedup) + Print History Callback"| Hub
```
