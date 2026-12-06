---
title: The Enmesh Suite
description: How Enmesh Hub, Enmesh Capture, and Enmesh Studio fit together.
---

Enmesh is designed as a modular workshop suite where every component stays focused and integrates over clean HTTP APIs.

## Suite map

| | Component | Role | Status |
| :---: | :--- | :--- | :--- |
| <img src="/logos/enmesh-hub.svg" alt="Enmesh Hub" width="28" height="28" /> | **Enmesh Hub** (`enmesh-app/enmesh`) | Flagship self-hosted 3D parts library, archive VFS, Rust geometry & dedup engine, Three.js viewer, Rights & Licensing, and Integration Hub | **Milestone 1 Live** |
| <img src="/logos/enmesh-capture.svg" alt="Enmesh Capture" width="28" height="28" /> | **Enmesh Capture** (`apps/extension`) | Manifest V3 browser extension for Chrome, Edge, Brave, and Firefox capturing models, metadata, and authenticated Patreon/Tribes downloads into your Managed Inbox | Scaffolded (Milestone 3) |
| <img src="/logos/enmesh-studio.svg" alt="Enmesh Studio" width="28" height="28" /> | **[Enmesh Studio](https://github.com/enmesh-app/enmesh-studio)** (`enmesh-app/enmesh-studio`) | Companion conversational FreeCAD + OrcaSlicer design workbench pushing parametric CAD revisions and sliced G-code into Enmesh Hub | Companion App (v1 API + Manyfold shim) |

## Third-party integrations

Outside the Enmesh suite, Enmesh Hub supports standard integrations with desktop slicers (OrcaSlicer, Bambu Studio, PrusaSlicer, Cura) and independent self-hosted tools such as Printbuddy and Spoolman over open HTTP APIs and scoped API keys. Enmesh is an independent project and is not affiliated with or endorsed by those projects.

## Design philosophy

- **MIT across the entire suite:** Simple, permissive open source across Enmesh Hub, Enmesh Capture, and Enmesh Studio.
- **No lock-in:** Your original files stay untouched on your NAS or S3 bucket; metadata lives in standard PostgreSQL 17 tables.
- **Works solo or multi-tenant:** Zero friction for one maker at home, full PostgreSQL RLS tenant isolation and OIDC/SSO for teams and studios.
