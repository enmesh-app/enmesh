---
title: Enmesh Studio
description: Sketch parts without AI, inspect assemblies and review G-code from your slicer.
---

[Draw a part](/docs/studio/design-workspace/) and change its dimensions without an AI service.
Studio uses SolidCraft on the server to build the solid.
You can also import SolidCraft (`.sc`) and STEP (`.step`, `.stp`) documents.
An optional assistant can turn a description into an editable part.

## Quick start

For Studio alone, follow the [container setup guide](/docs/studio/configuration/).
For a shared installation, start in your [Compose bundle folder](/docs/getting-started/).

1. Put the Linux build of `solidcraft-cli` for your server in `tools/` and give it execute permission.
2. Run `docker compose --profile studio up -d --wait`.
3. Run `docker compose exec studio /opt/bin/solidcraft-cli --version` to check the tool.
4. Open [Studio](http://127.0.0.1:8765/) on the server. Open Printer profiles to check available tools.

The image keeps CAD tools and slicers separate. You can open Studio without them.
For a remote host, use an SSH tunnel to port 8765 or [configure an authenticated HTTPS proxy](/docs/studio/configuration/).
Studio stores work in the `studio-data` volume at `/data`.
If you used the old launcher, stop it and [copy your projects](/docs/studio/configuration/#move-data-from-the-old-launcher) before you start.
You can [edit a saved revision in another CAD tool](/docs/studio/desktop-companion/) and return the `.sc` file in your browser.

You can start with [desktop file exchange](/docs/studio/design-workspace/#use-a-desktop-slicer) and no slicer on the server.
To slice inside Studio, [configure OrcaSlicer or PrusaSlicer](/docs/studio/configuration/#local-slicers).
[Compare slicers](/docs/print-queue/#slicer-compatibility) before you choose.

## Make a mounting plate without AI

1. Select Sketch and then Open workbench.
2. Choose Mounting plate and select Load template.
3. Select Both to see the sketch and the solid together.
4. Drag a hole to move it.
5. Select the plate in Features.
6. Use the depth arrow or enter 6 mm under Shared dimensions for thickness.
7. [Measure the draft](/docs/studio/design-workspace/#measure-the-draft) and review the solid.
8. Select Build and save revision.

[Interactive modeling](/docs/studio/design-workspace/#model-a-part-interactively) uses the local SolidCraft worker.
Undo reverses a drag.
The preview does not save your changes.

Select a revision to download the SolidCraft document, STEP file or STL mesh.
Select Prepare slice and choose a local profile or Desktop slicer · file exchange.
Review the report before you print.

The [sketch editor](/docs/studio/design-workspace/#edit-features) also supports custom polygons, rectangles and circles.
Try a [hardware pocket](/docs/studio/design-workspace/#size-a-pocket) or [test a fit](/docs/studio/design-workspace/#test-a-fit) before you print the full part.
Measure your hardware and allow space for cables and fasteners.

## Fit a part to your hardware

[Link dimensions](/docs/studio/design-workspace/#link-profiles) to keep bolt holes a fixed distance from the edges of a plate.
[Round the corners or add a counterbore](/docs/studio/design-workspace/#shape-the-solid).
For an existing SC or STEP part, [save a variant](/docs/studio/design-workspace/#adapt-an-existing-part) and keep the original.

[Compare the case and lid](/docs/studio/design-workspace/#review-a-case-and-lid) against your printer limits.
The review uses outer bounds and wall samples.
Measure critical faces and print a test piece.

After you slice, [export the review](/docs/studio/design-workspace/#record-a-slice-review-in-hub) and open a named build in Hub.
Under Studio reviews, choose the JSON file.
Review changes to the part and accept the revision that you want.
Hub keeps the prior review and your print progress.

## Slice an assembly

1. Import a SolidCraft or STEP file.
2. Select Preview model.
3. Select Prepare slice.
4. Under Parts to slice, choose a body or Entire plate.
5. Review the dimensions.
6. For a desktop slicer, select Export selection as STL.

For local slicing, choose a profile and select Slice selection.
Inspect the G-code and review report.

The [assembly preview](/docs/studio/design/#slice-an-assembly) shows the whole model.
Plate export keeps the relative positions of all bodies.
Review spacing and bed contact before you print.
Studio requires an explicit choice for assemblies and keeps one solid per saved design revision.

## Work with other tools

- [Edit a design](/docs/studio/design-workspace/) in the browser or return an [external CAD edit](/docs/studio/desktop-companion/).
- [Send a revision to Hub](/docs/studio/integrations/) or save G-code to Printbuddy for review.
- [Configure an assistant](/docs/studio/conversational-cad/) to create and revise parts.
- [Connect an external MCP client](/docs/studio/cad-worker/#use-an-external-mcp-client) for CAD operations over HTTPS.
