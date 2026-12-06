---
title: The Enmesh Suite
description: How Enmesh Studio, Enmesh Hub, and Enmesh Capture fit together.
---

Enmesh is a modular 3D printing suite where each component stays focused and connects over open HTTP APIs.

## Suite Map

| | Component | Role | Status |
| :---: | :--- | :--- | :--- |
| <img src="/logos/enmesh-studio.svg" alt="Enmesh Studio" width="28" height="28" /> | [Enmesh Studio](/docs/studio/) (`enmesh-app/enmesh-studio`) | Conversational SolidCraft (`solidcore`) and OrcaSlicer workbench pushing parametric CAD revisions and sliced G-code to Enmesh Hub | Active |
| <img src="/logos/enmesh-hub.svg" alt="Enmesh Hub" width="28" height="28" /> | [Enmesh Hub](/docs/getting-started/) (`enmesh-app/enmesh`) | Self-hosted 3D parts library, archive VFS, Rust geometry engine, Three.js viewer, Rights tracking, and Integration Hub | Milestone 1 Live |
| <img src="/logos/enmesh-capture.svg" alt="Enmesh Capture" width="28" height="28" /> | [Enmesh Capture](/docs/capture/) (`apps/extension`) | Manifest V3 browser extension capturing web downloads, attributions, and Patreon or Tribes packs into Managed Inbox | Scaffolded (Milestone 3) |

## External Integrations

Outside the Enmesh suite, Enmesh Hub connects with desktop slicers (OrcaSlicer, Bambu Studio, PrusaSlicer, Cura). It also connects with Printbuddy and Spoolman over open HTTP APIs. Enmesh is an independent project and is not affiliated with or endorsed by those external tools.

## Design Principles

- MIT license across every component (`enmesh-app/enmesh` and `enmesh-app/enmesh-studio`).
- No lock-in: Original library folders stay untouched on disk or S3 while metadata stays in standard PostgreSQL 17 tables.
- Solo or multi-tenant: Solo makers run a local homelab in minutes, while teams run PostgreSQL RLS isolation and SSO authentication.
