---
title: Public roadmap
description: See what you can use on the main branches and which hardware test remains open.
---

The [Enmesh Suite Roadmap](https://github.com/orgs/enmesh-app/projects/1) tracks issues across Hub, Capture, and Studio.

## Slicer interoperability

[Prepare a 3MF in Hub](https://github.com/enmesh-app/enmesh/issues/128) is the first release.
Hub reads the source metadata and prepares a file for [your slicer](/docs/print-queue/#move-a-3mf-project-between-slicers).
Review the result before you open or download it.
Hub can reuse a matching copy.
The original stays intact.

Hub supports [single plate export](https://github.com/enmesh-app/enmesh/issues/131) and [visual comparison](https://github.com/enmesh-app/enmesh/issues/132) for plates.
You can also use [batch conversion](https://github.com/enmesh-app/enmesh/issues/133) and [printer and material mappings](https://github.com/enmesh-app/enmesh/issues/134) across slicers.

## Maker workflows without development tools

The December 13 audit covered 20 public guides and the linked worker instructions.
These gaps remain open.

- [Pair and refresh a remote NAS catalog](https://github.com/enmesh-app/enmesh/issues/129) without a source build.
- [Install Capture](https://github.com/enmesh-app/enmesh/issues/130) without Node or a temporary browser installation.
- [Start Studio](https://github.com/enmesh-app/enmesh-studio/issues/52) without a source checkout.
- [Return a desktop edit](https://github.com/enmesh-app/enmesh-studio/issues/53) without managing session files.

Server deployment, credentials, proxy configuration and developer tools belong in separate operator and contributor guides.

## Studio roadmap for printable parts

These four milestones focus on the steps from a sketch or download to a physical build.
Each workflow must work without AI.

1. [Interactive modeling](https://github.com/enmesh-app/enmesh-studio/issues/42) is available on the main branch. [Move a profile](/docs/studio/design-workspace/#model-a-part-interactively) and measure the result before you save.
2. [Mechanical design](https://github.com/enmesh-app/enmesh-studio/issues/43) supports [linked dimensions and constraints](/docs/studio/design-workspace/#link-profiles), fillets and hole patterns.
3. [Adaptation](https://github.com/enmesh-app/enmesh-studio/issues/44) lets you [fit a design to hardware](/docs/studio/design-workspace/#adapt-an-existing-part) and save variants alongside the original.
4. [Manufacturing readiness](https://github.com/enmesh-app/enmesh-studio/issues/45) includes [fit and wall estimates](/docs/studio/design-workspace/#review-a-case-and-lid). You can [link a slice review](/docs/studio/design-workspace/#record-a-slice-review-in-hub) to a named Hub build.

## Available on the main branches

### Design printable parts without AI

[Studio](/docs/studio/) supports the [manual CAD workflow](https://github.com/enmesh-app/enmesh-studio/issues/36) from sketch to slice.

- [Save editable designs](https://github.com/enmesh-app/enmesh-studio/issues/37) with the local SolidCraft worker.
- [Draw a sketch](https://github.com/enmesh-app/enmesh-studio/issues/38) and change the features that add or remove material.
- [Choose hardware dimensions and fit](https://github.com/enmesh-app/enmesh-studio/issues/39) for a test print.
- [Reopen a revision and review a slice](/docs/studio/design-workspace/#reopen-and-slice) without a model provider.

### Resume a build

Start a [build guide](/docs/capture/#plan-a-build) with local files, Printables, or MakerWorld.
Each [named build](https://github.com/enmesh-app/enmesh/issues/109) keeps its own choices and progress.
The guide works without AI or a printer connection.

Suppose you finished nine plates and started the tenth before you took a break.
If Hub lacks the result when you [return to the build](/docs/capture/#resume-a-build), it asks what happened to plate 10.
You can see the nine completed plates and your next action.
Select All decisions to see your choices and the reasons you recorded.
Open Inventory and notes to find parts and see what you still need to buy.
Opening the guide never starts a printer.

- [Capture](/docs/capture/) saves the description and designer replies that the page shows.
  It keeps MakerWorld print profiles separate from part revisions.
- Hub links [corrections](https://github.com/enmesh-app/enmesh/issues/107) to their sources and flags unclear revisions.
  You decide [which changes to accept](/docs/capture/#review-changes-to-a-project) for each build.
- [Record choices and measurements](/docs/capture/#choices) and review the effects on parts, quantities, and steps.
- [Queue selected work](/docs/print-queue/) and record usable parts from each attempt.

### Model views

Open the [sample gear](https://github.com/enmesh-app/enmesh/blob/main/docs/assets/enmesh-gear.stl) in Hub to compare it with the homepage images.
[Hub](https://github.com/enmesh-app/enmesh/issues/103) and [Studio](https://github.com/enmesh-app/enmesh-studio/issues/34) share the same colors and framing.
The live views depend on the model, camera, and slice.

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
- [Choose a slicer](https://github.com/enmesh-app/enmesh-studio/issues/50) for a body or plate. [Compare local slicing and file exchange](/docs/print-queue/#slicer-compatibility).
- [Review desktop G-code](/docs/studio/design-workspace/#use-a-desktop-slicer) against a saved revision.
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
