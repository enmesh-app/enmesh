---
title: Introduction to Enmesh
description: Self-hosted 3D printing suite for CAD design, visual model curation, and browser capture.
---

Enmesh is a self-hosted, MIT-licensed 3D printing software suite for makers, print farms, and design studios.

![Enmesh Hub 3D model catalog](/screenshots/catalog.png)

## Components of the Suite

The suite connects three focused tools over open HTTP APIs:

- [Enmesh Studio](/docs/studio/): Builds editable SolidCraft parts from plain language descriptions, exports `.sc`, `.step`, and `.stl` revisions, and creates OrcaSlicer G-code with SHA-256 reports.
- [Enmesh Hub](/docs/getting-started/): Organizes local folders, NAS shares, S3 buckets, and ZIP packs into a visual 3D catalog with Three.js inspection and rights tracking.
- [Enmesh Capture](/docs/capture/): Planned browser extension that saves web downloads, creator attributions, and Patreon or Tribes packs into your Hub Managed Inbox.

## Key Capabilities

- Non-destructive storage: Read-only mounts (`local_ro`) stay untouched on your drive or NAS. Web uploads and derivatives write only to your Managed Inbox (`local_rw`) or S3 bucket.
- In-place ZIP browsing: Compressed packs render 2x2 3D contact sheets and stream individual `STL`, `OBJ`, and `3MF` entries on demand without extraction.
- Rights clarity: Track `usageRights`, `rightsHolder`, and `licenseSpdx` separately alongside Creator merchant tiers.
- Solo or multi-tenant workspaces: PostgreSQL Row-Level Security isolates each workspace, and the First-Run Setup Wizard initializes single-user setups in minutes.

## Next Steps

- [Quick Start (Docker Compose)](/docs/getting-started/): Start the Enmesh Hub stack.
- [Enmesh Studio Overview](/docs/studio/): Design parts with SolidCraft and slice with OrcaSlicer.
- [The Enmesh Suite](/docs/suite/): See how Hub, Studio, and Capture fit together.
