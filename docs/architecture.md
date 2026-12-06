# Architecture Specification

This specification documents locked architectural decisions, core subsystems, and the v1 integration contract between Enmesh Hub, Enmesh Studio, and Printbuddy. For the current monorepo layout and phased roadmap, see [apps/site/src/content/docs/docs/architecture.md](../apps/site/src/content/docs/docs/architecture.md) and [apps/site/src/content/docs/docs/roadmap.md](../apps/site/src/content/docs/docs/roadmap.md).

## 1. Architectural Decision Record

| Decision | Locked Choice |
| :--- | :--- |
| License | MIT across the Enmesh suite. |
| Tenancy | Multi-tenant `org_id` isolation using PostgreSQL RLS paired with a single-user first-run wizard. |
| Deployment | Three-container Docker Compose (`app`, `geometry-worker`, `postgres` with `pgvector`) and no Redis. |
| Authentication | Better Auth for email, password, passkeys, OIDC, and trusted reverse-proxy headers (`X-Enmesh-Proxy-Secret`). |
| Storage Write Policy | `local_ro` mounts stay read-only. Web uploads and derivatives write to `local_rw` or `s3` storage. |
| Stack | pnpm + Cargo monorepo with React 19, Hono, Drizzle ORM, Rust (`sqlx` and `tokio`), and PostgreSQL 17. |
| Rights Model | Three-part model keeping `usageRights`, `rightsHolder`, and `licenseSpdx` separate. |
| Workshop Scope | v1 delivers library catalog, archive VFS, slicer URI handoffs, and open HTTP bridges to Studio and Printbuddy. |

## 2. Core Subsystems Design

### 2.1 Dual Storage and Archive VFS

- Every stored file resolves through a `StorageDriver` interface (`local_ro`, `local_rw`, or `s3`).
- Local read-only mounts index files in place without writing sidecars or modifying user folders.
- Managed Inbox targets (`local_rw` or `s3`) store browser uploads, captures, thumbnails, and `.glb` derivatives.
- In Milestone 1, `workers/geometry-rs` indexes local `ZIP` archives in place and streams single entries on demand. Milestone 2 adds `RAR`, `7Z`, `TAR/TGZ`, and S3 HTTP Range `ZIP` reading.

### 2.2 PostgreSQL Job Queue

- Background tasks live in a PostgreSQL `jobs` table across three lanes: `interactive`, `ingest`, and `analysis`.
- Rust workers wake on `NOTIFY enmesh_jobs` (with a 2-second poll fallback) and claim rows using `FOR UPDATE SKIP LOCKED`.
- Workers emit `NOTIFY enmesh_events`, and `apps/api` pushes live progress updates to browsers over Server-Sent Events (`/api/v1/events`).

### 2.3 Geometry, Rendering, and Duplicate Pipeline

1. Milestone 1 parsers read `STL`, `OBJ`, `PLY`, `GLB`, and multi-plate `3MF` metadata in Rust. They render 512x512 WebP thumbnails via software Phong shading.
2. Milestone 2 adds native Rust SolidCraft (`STEP`, `IGES`), `FBX`, `rhino3dm`, and Fusion previews (`.f3d`, `.f3z`).
3. Duplicate detection runs in seven stages: byte size, `SHA-256`, archive manifest, canonical mesh hash (live), 128-dim PCA/D2 `pgvector` vectors, assembly overlap, and folder Jaccard matching.

### 2.4 Search, Rights, and Capture

- Structured search (`@enmesh/shared`) filters by free text, format, tags, creator, archive membership, multi-plate flag, and usage rights (`rights:*`).
- Virtual Model Sets link loose files across folders without changing files on disk.
- Milestone 3 adds the `apps/extension` MV3 Browser Capture extension for authenticated browser uploads into the Managed Inbox.

## 3. Database Schema Overview (PostgreSQL 17 + pgvector)

Tenant-scoped tables carry `org_id`, enforce Row-Level Security policies, and execute inside `withOrgTx`:

- Auth and orgs: `organizations`, `users`, `memberships`, `api_keys`, `sso_providers`, `workspace_settings`
- Storage and files: `storage_sources`, `file_entries`, `geometry_fingerprints`, `duplicate_groups`, `duplicate_group_items`
- Catalog and rights: `model_sets`, `model_set_items`, `creators`, `tags`, `collections`, `jobs`
- Workshop and AI (Milestone 3+): `ai_enrichments`, `print_queue_items`, `print_runs`, `filaments`, `integration_connections`

## 4. Studio and Printbuddy v1 Integration Contract

### 4.1 Inspected Repositories

- Enmesh Studio reference commit: `92099fe2dec4bad10ddfc64cbd198c552e159d37` (`workbench/printbuddy.py` and `workbench/manyfold.py`)
- Printbuddy reference commit: `e68052798e5d05effd2c74414a41728cd4b1dab5` (`backend/app/main.py` and `backend/app/core/auth.py`)

### 4.2 Confirmed Printbuddy Library API Behavior

Base API prefix is `/api/v1/library`:

| Operation | Endpoint | Permission | Notes |
| :--- | :--- | :--- | :--- |
| List files | `GET /api/v1/library/files` | `LIBRARY_READ` | Pass `?folder_id=<id>` or `?include_root=false` for subfolder reconciliation. |
| Upload file | `POST /api/v1/library/files` | `LIBRARY_UPLOAD` | Returns HTTP 200. Always creates a new row, regardless of `duplicate_of`. |
| Download bytes | `GET /api/v1/library/files/{file_id}/download` | `LIBRARY_READ` | Streams raw bytes. For deleted entries, returns `404`. |
| Queue file | `POST /api/v1/library/files/add-to-queue` | `QUEUE_CREATE` | Accepts `.bgcode`, `.gcode`, and `.gcode.3mf`. |
| Slicer token | `POST /api/v1/library/files/{file_id}/slicer-token` | `LIBRARY_READ` | Issues a 5-minute single-use download token. |
| Viewer link | `GET {public_origin}/gcode-viewer?library_file={file_id}` | Browser session | Opens Printbuddy PrettyGCode preview. |

Auth and upload constraints observed in Printbuddy:

1. When auth is enabled, any active `bb_...` API key passes non-admin routes (`X-API-Key` or `Authorization: Bearer`) and sets `created_by_id` to `NULL`.
2. When `target_printer_id` targets a Bambu network printer, raw `.gcode` uploads fail with HTTP `400` because Bambu network mode requires `.gcode.3mf`.
3. Omitting `target_printer_id` lets Printbuddy store raw `.gcode` library files cleanly.

### 4.3 Safety State Machine (`workbench/printbuddy.py`)

Enmesh Hub reuses the upload safety pattern proved in Enmesh Studio:

1. Accept only exact `https://` origins (or `127.0.0.1`/`localhost` loopback) and block HTTP redirects so keys never leak to another host.
2. Acquire a per-artifact lock (`409` on concurrent push) and compute local length and `SHA-256` before opening a connection.
3. Upload with deterministic filename `enmesh-{safe_stem}-{job_id}.gcode`.
4. Clear the pending receipt on HTTP `4xx`. On `5xx` or network timeout, switch retries to `reconcile_only` mode so a duplicate `POST` never runs.
5. Read back `GET /api/v1/library/files/{id}/download` and match exact byte count and `SHA-256` before recording success.

### 4.4 Bidirectional Integration Endpoints

1. Studio to Hub revision ingest (Milestone 1.5, issues `#33` and `#34`): `POST /api/v1/ingest/revisions` with `Idempotency-Key: enmesh-rev:{project_id}:{revision_id}`, plus Manyfold v0 compatibility routes (`/upload`, `/models`).
2. Hub to Printbuddy push handoff (Milestone 1.5, issue `#36`): `POST /api/v1/files/:id/handoff/printbuddy` using the 5-step safety state machine above.
3. Printbuddy to Hub browse and print callbacks: `GET /api/v1/health`, `GET /api/v1/auth/me`, `GET /api/v1/model-sets` (with `/api/v1/models` alias planned), `GET /api/v1/files/:id/download`, and `POST /api/v1/model-sets/:id/prints` (live in Milestone 1).

```mermaid
flowchart TB
    Ext["Enmesh Capture (MV3 Extension)"] -->|API Key| Hub
    Studio["Enmesh Studio (SolidCraft + Orca)"] -->|"Native Ingest API (+ Manyfold v0 shim)"| Hub
    Hub["Enmesh Hub<br/>React SPA + Hono API + Rust Worker + PG/pgvector"]
    Hub -->|"Byte-Verified Push + Queue"| PB["Printbuddy"]
    PB -->|"Browse + Print History Callback"| Hub
```
