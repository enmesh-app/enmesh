---
title: Print Queue and slicers
description: Plan a batch, export a checklist, and move 3MF projects between slicers.
---

Print Queue tracks work in Hub.
Adding a file or changing its status does not start a printer.

## Plan a batch

1. In Hub, open Print Queue.
2. Select New batch and enter a name.
3. Select Create batch.
4. Open a file or Model Set in your library.
5. Select Add to queue.
6. Set the quantity and choose the batch.
7. Select Add to queue in the dialog.

In Print Queue, select a batch to see its items.
Select Export CSV for a spreadsheet.
For a paper or PDF checklist, select Print / Save PDF.

Use Mark printing, Mark done, or Mark failed to record progress.
Select Requeue to try a job again.

## Inspect a slice

[Preview the layers](/docs/storage-and-archives/#preview-a-slice) of a G-code file before you print.
Link the slice to the source file in a Model Set to keep a history of your revisions.

[Studio](/docs/studio/design/#slice-an-assembly) can slice one body or the entire plate with OrcaSlicer.
For desktop slicers, use the [Hub handoff](/docs/integrations/#2-desktop-slicer-handoffs).

## Move a 3MF project between slicers

The geometry worker converts a local 3MF project for OrcaSlicer, Bambu Studio, or PrusaSlicer.
It creates a new file and leaves the source intact.
The command runs offline.

Install Rust and Cargo.
From the Enmesh repository root, replace these paths with your own.
Choose a new output file outside your read-only library.

```sh
cargo run --locked -p enmesh-geometry-worker -- convert-3mf --to orca /library/part.3mf /exports/part-orca.3mf
```

Use `--to bambu` for Bambu Studio or `--to prusa` for PrusaSlicer.
The converter preserves geometry and supported color assignments.
It omits printer commands, presets, support paint, and toolpaths.
Review the plate boundaries, colors, and filament slots in the target slicer.
Choose printer and material presets before you slice again.
See the [conversion limits](https://github.com/enmesh-app/enmesh/blob/main/workers/geometry-rs/README.md#before-you-slice).

## Connect a printer

Hub reads status from Moonraker, PrusaLink, and Bambu LAN.
Bambu LAN supports status only.
Direct printing requires separate [setup and explicit approval](/docs/integrations/#9-start-a-print-from-print-queue) for Moonraker or PrusaLink.
Sending G-code to Printbuddy does not start a print.

## Queue a plate from a build

Open the build guide for a Model Set.
Select a file for each printable part in the workbench.
Use the same file for parts on one plate.

1. Select Plan a plate.
2. Choose the file and enter a plate name or number.
3. Enter the number of plate copies.
4. Enter the quantity of each part on one plate.
5. Review any copies in the queue.
6. Select Add to queue.

A queue entry does not start a printer.
When you start work, select Mark as printing.
After the print, record the outcome in the guide.
For a partial result, enter the usable count for each part across all copies.

The queue shows an incomplete plate under Failed with its usable quantities.
To retry only missing parts, plan another plate with those parts.
A retry from the queue repeats the whole plate.
The guide keeps each attempt.
If you remove a plate during a print, the guide keeps its outcome open.

Record parts from other sources under On hand outside the queue.
Hub adds the usable parts from each print you record.
Print results do not complete assembly steps.
