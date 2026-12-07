---
title: Printbuddy and Studio Integrations
description: Bidirectional HTTP integration architecture between Enmesh Hub, Enmesh Studio, and Printbuddy.
---

Configure external connections under `Settings` -> `Integrations` and issue scoped `enm_...` API keys under `Settings` -> `API Keys`. Every outbound probe sets `redirect: "manual"` so API keys never forward to another host.

## 1. Enmesh Studio to Enmesh Hub

- Native revision ingest (`POST /api/v1/ingest/revisions`, [issue #33](https://github.com/enmesh-app/enmesh/issues/33)): Live in Milestone 1.5. Accepts multi-file CAD bundles (`model.sc`, `model.step`, `model.stl`, `program.json`, measurements, checks, G-code) with `Idempotency-Key: enmesh-rev:{project_id}:{revision_id}`.
- Manyfold v0 compatibility shim ([issue #34](https://github.com/enmesh-app/enmesh/issues/34)): Live in Milestone 1.5 (`/upload`, `/models`). Lets Enmesh Studio (`workbench/manyfold.py`) upload directly to Enmesh Hub with `upload` and `write` scoped tokens.

## 2. Desktop Slicer Handoffs

Desktop slicers fetch files outside your browser session. Enmesh Hub mints single-use 5-minute download tokens (`POST /api/v1/files/:id/slicer-token`, [issue #35](https://github.com/enmesh-app/enmesh/issues/35)) and serves `GET /api/v1/files/:id/dl/:token/:filename`. Bambu Studio and OrcaSlicer handoffs can request `?format=3mf` to wrap `.stl` meshes into `.3mf` on the fly without touching disk.

## 3. Enmesh Hub to Printbuddy (Push Handoff)

The Hub push handoff (`POST /api/v1/files/:id/handoff/printbuddy`, [issue #36](https://github.com/enmesh-app/enmesh/issues/36)) uses the safety state machine from Enmesh Studio (`workbench/printbuddy.py`):

- Origin and redirect safety: Accepts only `https://` origins (or `127.0.0.1` and `localhost` loopback) with HTTP redirects disabled.
- Timeout reconciliation: Before re-uploading after 5xx or network timeout, retries query `/api/v1/library/files?folder_id=...` and compare bytes.
- Readback match: Downloads `GET /api/v1/library/files/{id}/download` and checks exact byte length and SHA-256 before reporting success.
- Queue and viewer links: Optionally calls `POST /api/v1/library/files/add-to-queue` for `.gcode`, `.gcode.3mf`, or `.bgcode` files and links to `{public_origin}/gcode-viewer?library_file={id}`.

## 4. Printbuddy to Enmesh Hub (Browse and Print History)

These endpoints are live in Milestone 1 and authenticate with workspace `enm_...` API keys (`X-API-Key` or `Authorization: Bearer`):

| Endpoint | Purpose | Status |
| :--- | :--- | :--- |
| `GET /api/v1/health` | Service and database health probe | Live (M1) |
| `GET /api/v1/auth/me` | Return API key identity and workspace | Live (M1) |
| `GET /api/v1/model-sets` | Browse and search Model Sets (`/api/v1/models` alias planned) | Live (M1) |
| `GET /api/v1/model-sets/:id` | Inspect Model Set files, tags, and rights | Live (M1) |
| `GET /api/v1/files/:id/download` | Stream model bytes or single archive members | Live (M1) |
| `POST /api/v1/model-sets/:id/prints` | Report completed, failed, or canceled print runs | Live (M1) |

To report print runs, use a workspace key with the `prints:write` or `write` scope. Hub includes these runs in the file and Model Set print history.

Use Print Queue to plan batches and export checklists. To save a PDF, open the checklist in the browser print dialog and select Save as PDF.
