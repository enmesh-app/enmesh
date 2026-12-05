# Meshory Review, OSS Landscape & Self-Hosted SaaS Scope

## 1. Executive Summary

- **Is there an OSS alternative with full Meshory feature parity?** **No.** However, the self-hosted OSS ecosystem has grown significantly beyond Manyfold—most notably **PrintStash** (`xiao-villamor/PrintStash`) and **GyroidVault** (`TeeCodeDev/GyroidVault`), plus **Printventory** (`TechJeeper/Printventory`).
- **Closest existing OSS match:** **PrintStash** (Python + TypeScript, AGPL-3.0) already covers ~65–70% of Meshory's catalog/format/import/AI features in a web app, plus deeper G-code/printer workflows—but it is **single-tenant**, lacks **in-place archive browsing (ZIP/RAR/7Z)**, lacks **geometry-shape near-duplicate detection**, and is **AGPL-3.0**.
- **Fork Manyfold vs. Build Greenfield:** **Do not fork Manyfold** for a self-hosted SaaS. Its AGPL-3.0 license, Rails/Bootstrap SSR + ActivityPub architecture, disk-path-coupled model schema, and coarse global library visibility fight against both SaaS multi-tenancy and Meshory's core UX (virtual Model Sets, in-place archives, geometry deduplication, print queues).
- **Decision:** Build greenfield under **Apache-2.0** (see [architecture.md](architecture.md)).

---

## 2. Meshory Feature Breakdown & Web/SaaS Translation

| Domain | Meshory Feature | Web / Self-Hosted SaaS Equivalent |
| :--- | :--- | :--- |
| **Indexing & Storage** | Non-destructive in-place scanning of local drives & NAS; scales to 100k+ models; no sidecar clutter. | **Dual storage drivers:** (1) S3/R2 object storage (multi-tenant SaaS default), (2) Local/NAS bind-mount read-only scanner (self-hosted mode), plus optional local CLI/sync agent for cloud tenants with a home NAS. |
| **Archives** | Browse, thumbnail, and extract individual files inside `ZIP`, `RAR`, `7Z`, `TAR/TGZ` **in place** without unpacking. | Virtual archive index table in DB storing inner entry paths/offsets. For S3 `ZIP` files, HTTP Range requests read central directory + single entries without downloading the whole archive; `RAR`/`7Z` streamed in background workers. |
| **3D & CAD Formats** | `STL`, `3MF` (incl. multi-plate Bambu/Prusa), `OBJ`, `FBX`, `GLB`, `PLY`, `STEP`, Rhino `3DM`, Fusion `F3D/F3Z`, `DWG` + photos, PDFs, readmes, videos. | Server-side geometry worker using **F3D / OpenCASCADE** (`STEP`/`IGES`), **Assimp/Trimesh** (`FBX`/`OBJ`/`STL`/`PLY`/`GLB`), **rhino3dm** (`3DM`), custom **3MF XML parser** (plates, filaments, metadata), and embedded preview extraction for `F3D/F3Z`. |
| **Thumbnails & 3D Viewer** | Auto-rendered thumbnails; built-in 3D viewer with multi-plate 3MF view, STEP assembly trees/colors, interactive measurements (undo/redo), timestamped screenshots. | Background headless thumbnail renderer (PNG/WebP + cached lightweight `.glb` web derivative) + **Three.js / React Three Fiber** viewer with plate switcher, part tree, raycast measurement tool, and screenshot capture. |
| **Duplicate Detection** | **7-stage pipeline:** file size, raw bytes, exact mesh structure, shape geometry, relative positioning, archive contents, and folder packs; auto-group exact copies + near-duplicate review queue. | Multi-stage worker pipeline: (1) size + SHA-256, (2) archive manifest hash, (3) canonicalized mesh hash, (4) PCA-normalized **3D shape embedding / D2 descriptor** indexed in `pgvector` for fast near-duplicate clustering + UI review queue. |
| **Organization** | **Model Sets** (group loose multi-part files across folders into one card without moving files), nested & **Smart Collections** (auto-filing rules), tags, notes, batch edit, creator info, **commercial license filtering** ("can I sell prints?"). | First-class virtual `Asset` + `ModelSet` (many-to-many) schema decoupled from physical paths; saved rule queries for Smart Collections; structured license taxonomy (`commercial_allowed`, attribution, share-alike). |
| **Search & AI** | Instant full-text search with query syntax (`-tag:`, license filters); BYOK AI tagging & descriptions (OpenAI, Anthropic, Gemini, OpenRouter, Ollama) + semantic vector search. | PostgreSQL FTS + `pgvector` embeddings (vision-LLM captioning on rendered thumbnails + text embeddings); tenant-level BYOK or local Ollama. |
| **Browser Capture** | **Meshory Capture** extension (Chrome/Edge/Brave/Firefox) pulling models, images, descriptions, creators & links from Printables, MakerWorld, Thingiverse, Patreon, Cults3D, MyMiniFactory, Thangs. | Open-source WebExtension (Manifest V3) authenticating via API token / OAuth to any self-hosted or SaaS instance URL; scrapes page metadata + triggers background fetch or browser-assisted download upload. |
| **Slicer & Print Queue** | Auto-detects 16+ slicers (1-click handoff); 3MF cross-slicer converter (beta); manual print queue/batches with CSV/PDF checklists; filament library; print history & failure tracking; time/filament estimates. | Browser URI protocol handoffs (`orcaslicer://`, `bambustudio://`, `prusaslicer://`, `cura://`) with on-the-fly signed URLs & STL→3MF packaging; Kanban/batch print queue + Spoolman sync + bidirectional Printbuddy integration. |
| **Built-in Tools (Beta)** | Parametric generators: nameplate, keyring, vase/planter, clicker builders. | Post-parity WASM module (e.g., ManifoldCAD / OpenSCAD WASM in browser). |

---

## 3. Existing Open-Source Self-Hosted Alternatives

| Capability | **Meshory** *(Target)* | **Manyfold** | **PrintStash** | **GyroidVault** | **Printventory** |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **License** | Proprietary (Desktop) | **AGPL-3.0** | **AGPL-3.0** | **AGPL-3.0** | **MIT** |
| **Stack** | Native Desktop | Rails + PG + Sidekiq + Three.js | Python + TS + SQLite/PG | Node.js + SQLite | Electron + SQLite + Docker mode |
| **Self-Hosted Web** | No | Yes | Yes | Yes | Secondary (Server mode) |
| **True Multi-Tenant SaaS** | No | No *(global catalog)* | No *(single-org RBAC)* | No *(single-org RBAC)* | No *(single-user)* |
| **S3 / Object Storage** | No | Yes | Yes (+NAS/WebDAV/SFTP) | No (Local/NAS) | No (Local/NAS) |
| **In-Place Archive Browsing** | ZIP/RAR/7Z/TAR | Unpacks first | Indexes extracted | ZIP only | ZIP only |
| **Broad Formats (STEP/3DM/FBX)** | Full (+F3D/DWG) | STL/3MF/OBJ/STEP (F3D) | STL/3MF/OBJ/STEP/3DM/FBX | STL/3MF/STEP/OBJ/G-code | Mainly STL/3MF |
| **Geometry-Aware Dedup** | **7-stage** | Basic file size/hash | Source-mesh SHA-256 | File SHA-256 | File SHA-256 |
| **Model Sets / Assemblies** | Virtual cross-folder | Folder = Model | Multi-part assemblies | Folder = Model | Basic grouping |
| **Browser Capture Extension** | 9+ sites (incl. Patreon) | None | Printables/MakerWorld/Thingiverse | None | URL paste |
| **AI Tagging & Semantic Search** | BYOK + Semantic | None | Local AI semantic search | MCP server only | AI tagging + MCP |
| **Print Queue & Filament** | Queue + Filament + History | None | G-code revisions + Cost + Fleet | Print log + Klipper | Queue + Spoolman + BOM |
| **Commercial License Filter** | Dedicated filter | License field | Basic metadata | Basic | Basic |
| **Slicer Handoff** | 16+ local slicers | Download / OctoPrint | Slicer/Moonraker | 1-click URI + STL→3MF | Local slicer launch |
