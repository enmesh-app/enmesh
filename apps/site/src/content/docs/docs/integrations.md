---
title: Printbuddy & Studio Integration Contract
description: Verified v1 bidirectional HTTP integration contracts between Enmesh Hub, Enmesh Studio, and Printbuddy.
---

Configure connections under **Settings → Integrations** and issue revocable `enm_...` tokens under **Settings → API Keys**. All integration probes disable HTTP redirects (`redirect: "manual"`) so API keys are never forwarded to another host.

## 1. Enmesh Studio → Enmesh Hub

- **Native Revision Ingest (`POST /api/v1/ingest/revisions`):** Accepts multi-file CAD revision bundles (`model.FCStd`, `model.stl`, `program.py`, measurements, checks, optional sliced G-code) with `Idempotency-Key: enmesh-rev:{project_id}:{revision_id}`, creating or updating a first-class Model Set with CAD provenance.
- **Manyfold v0 Compatibility Shim:** Optional compatibility routes allow existing Enmesh Studio setups to target Enmesh Hub immediately.

## 2. Enmesh Hub → Printbuddy (Push Handoff)

Enmesh Hub follows the verified safety state machine established in Enmesh Studio's Printbuddy client:

- **Origin & redirect safety:** Exact `https://` origin (or loopback `127.0.0.1` / `localhost`), redirects disabled.
- **Deterministic correlation & reconciliation:** Handles Printbuddy's non-idempotent `POST /api/v1/library/files` safely—on `5xx` or timeout, retries run in `reconcile_only` mode (listing `/api/v1/library/files?folder_id=...` and verifying exact SHA-256 bytes before ever re-uploading).
- **Mandatory readback verification:** Downloads `GET /api/v1/library/files/{id}/download` and asserts exact byte length and SHA-256 before marking a handoff complete.
- **Queue & viewer deep-links:** Optionally queues `.gcode` / `.gcode.3mf` / `.bgcode` via `POST /api/v1/library/files/add-to-queue` and links directly to `{public_origin}/gcode-viewer?library_file={id}`.

## 3. Printbuddy → Enmesh Hub (Browse, Pull & Print History)

Authenticated via workspace-scoped `enm_...` API keys (`X-API-Key` or `Authorization: Bearer`):

| Endpoint | Purpose |
| :--- | :--- |
| `GET /api/v1/health` | Service and database health probe |
| `GET /api/v1/auth/me` | Verify API key identity and active workspace |
| `GET /api/v1/models` | Browse and search Model Sets (alias for `/api/v1/model-sets`) |
| `GET /api/v1/models/{id}` | Inspect Model Set files, tags, and rights |
| `GET /api/v1/files/{id}/download` | Stream raw model bytes or single archive members |
| `POST /api/v1/models/{id}/prints` | Report completed, failed, or cancelled print runs back to Enmesh Print History |
