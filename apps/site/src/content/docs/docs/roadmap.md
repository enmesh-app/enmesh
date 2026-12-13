---
title: Public roadmap
description: Features available in Enmesh and hardware tests that remain open.
---

The [Enmesh Suite Roadmap](https://github.com/orgs/enmesh-app/projects/1) tracks issues across Hub, Capture, and Studio.

## Next up

[Hub issue 103](https://github.com/enmesh-app/enmesh/issues/103) tracks the live viewer upgrade.
The [sample gear](https://github.com/enmesh-app/enmesh/blob/main/docs/assets/enmesh-gear.stl) matches the reference renders on the homepage.
The goal is to make lighting, edges, measurements, and layer paths easier to read across the app.

## Available on the main branches

### Library and model review

- [Browse folders and archives](/docs/storage-and-archives/) or sync a catalog from a remote NAS.
- Inspect geometry, take measurements, and compare potential duplicates.
- Save searches as smart collections and group related files into Model Sets.
- Track [usage rights, rights holders, and licenses](/docs/rights-and-licensing/) separately.

### Capture and search

- [Save a download](/docs/capture/) with its source and creator from a signed-in browser.
- [Search with text and filters](/docs/search-syntax/) or enable optional captions and semantic search.
- Use optional Jev suggestions for creator matching, pack roles, thumbnails, and license review.

### Design and slicing

- [Import a design](/docs/studio/) or use an optional CAD assistant.
- Inspect an assembly and slice a body or plate with OrcaSlicer.
- Save Studio revisions to Hub and [preview G-code layers](/docs/storage-and-archives/#preview-a-slice).
- [Convert 3MF projects](/docs/print-queue/#move-a-3mf-project-between-slicers) between slicers.
- [Connect external MCP clients](/docs/suite/#connect-an-mcp-client) to read Hub data or build parts in Studio.

### Print management

- [Plan batches](/docs/print-queue/), export checklists, and record failed prints.
- Read printer status and import spool inventory from Spoolman.
- Send files to Printbuddy or enable [direct printing](/docs/integrations/#9-start-a-print-from-print-queue) for Moonraker or PrusaLink.

## Open hardware test

[Studio issue 11](https://github.com/enmesh-app/enmesh-studio/issues/11) tracks the physical test of the Voron 0.1 preset.
The stock OrcaSlicer profile produced G-code for a fit coupon.
Compatibility with the installed nozzle and active Klipper configuration remains unverified.
