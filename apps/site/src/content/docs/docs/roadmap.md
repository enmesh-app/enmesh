---
title: Public roadmap
description: See what Enmesh supports today and what we plan for model views, part selection, and builds you can resume.
---

The [Enmesh Suite Roadmap](https://github.com/orgs/enmesh-app/projects/1) tracks issues across Hub, Capture, and Studio.

## Planned features

Today, [Print Queue](/docs/print-queue/) tracks batches and job results.
The following work is still on the roadmap.

### First, consistent views in Hub and Studio

The [sample gear](https://github.com/enmesh-app/enmesh/blob/main/docs/assets/enmesh-gear.stl) on the homepage shows the visual style we plan for both apps.
[Hub](https://github.com/enmesh-app/enmesh/issues/103) will use it for the live viewer, thumbnails, and layer previews.
[Studio](https://github.com/enmesh-app/enmesh-studio/issues/34) will use the same framing and measurement labels for parts and assemblies.

### Next, a guide for each build

The [planned guide](https://github.com/enmesh-app/enmesh/issues/105) will support [several named builds](https://github.com/enmesh-app/enmesh/issues/109) of one project.
Each build will keep its own choices and progress.
The guide will work with local files and without AI.

- [Capture](https://github.com/enmesh-app/enmesh/issues/106) will save the project description and designer replies from Printables.
  Hub will link [each correction](https://github.com/enmesh-app/enmesh/issues/107) to its source and flag unclear revisions.
- The guide will show how [choosing a variant](https://github.com/enmesh-app/enmesh/issues/112) affects other parts, quantities, supplies, and steps.
  When possible, it will show which measurements support a match and where fit remains uncertain.
- You will choose [which parts to queue](https://github.com/enmesh-app/enmesh/issues/110) and record partial successes or retries.
  You will decide [which source changes to accept](https://github.com/enmesh-app/enmesh/issues/111) without losing your notes or progress.

#### Return after a month away

Suppose you finished nine plates and started the tenth before you took a break.
If Hub lacks the result when you [return to the build](https://github.com/enmesh-app/enmesh/issues/113), it will ask what happened to plate 10.
It will show the nine completed plates and your next action.
One click will reveal your earlier choices and the reasons you recorded.
You can also see where you put the parts and what you still need to buy.
Opening the guide will never start a printer.

### Then, MakerWorld imports

Capture will import [MakerWorld projects](https://github.com/enmesh-app/enmesh/issues/108) into the same guide in Hub.
Capture will distinguish the model designer from the author of a print profile.
Your build notes will stay in Enmesh.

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
