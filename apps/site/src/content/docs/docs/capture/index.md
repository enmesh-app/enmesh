---
title: Enmesh Capture
description: Manifest V3 browser extension for capturing 3D models, creator attributions, and Patreon/Tribes packs into Enmesh Hub.
---

**Enmesh Capture** is the browser extension companion in the Enmesh Suite, currently scaffolded in [`apps/extension`](https://github.com/enmesh-app/enmesh/tree/main/apps/extension) and scheduled for full release in **Milestone 3**.

## Planned Capabilities

- **One-click model capture:** Pull STL, 3MF, OBJ, ZIP packs, cover renders, descriptions, and source links directly into your **Enmesh Hub** Managed Inbox without cluttering read-only NAS shares.
- **Creator & license preservation:** Capture the creator profile, source URL, and license terms at download time so your 3-part Rights & Licensing metadata (`usageRights`, `rightsHolder`, `licenseSpdx`) stays accurate from day one.
- **Authenticated browser downloads:** Use your existing browser session for Patreon, Tribes, MyMiniFactory, Printables, MakerWorld, Thingiverse, Cults3D, Thangs, and GitHub Releases—no credentials ever stored on the Enmesh server.
- **Scoped API authentication:** Connects to any self-hosted Enmesh Hub instance using revocable `enm_...` API keys with minimal upload scopes.

## Status

See the [Public Roadmap](/docs/roadmap/) for Milestone 3 progress and the [Hub Integrations & API](/docs/integrations/) guide for the scoped API key model Capture builds on.
