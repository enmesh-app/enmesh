---
title: Enmesh Studio
description: Inspect assemblies, edit SolidCraft parts, and review slices from OrcaSlicer.
---

Studio opens SolidCraft (`.sc`) and STEP (`.step`, `.stp`) documents.
Import a design to inspect its dimensions and prepare a slice without an AI service.
An optional assistant can turn a description into an editable part.

## Quick start

Install Python 3.11 or later, the SolidCraft CLI, and OrcaSlicer.
Studio uses these independent tools under their own licenses.

Clone the [Studio repository](https://github.com/enmesh-app/enmesh-studio).
Replace the data directory and OrcaSlicer paths with your own paths.

```bash
git clone https://github.com/enmesh-app/enmesh-studio.git
cd enmesh-studio
python3 -m workbench \
  --data-dir /path/to/studio-data \
  --orca /path/to/OrcaSlicer \
  --port 8765
```

Open [Studio on this computer](http://127.0.0.1:8765/).
Add a [slicing profile](/docs/studio/configuration/) before you prepare a slice.

## Slice an assembly

1. Import a SolidCraft or STEP file.
2. Select Preview model.
3. Select Prepare slice.
4. Under Parts to slice, choose a body or Entire plate.
5. Review the dimensions and select a slicer profile.
6. Select Slice selection.
7. Inspect the G-code and review report.

The [assembly preview](/docs/studio/design/#slice-an-assembly) shows the whole model.
Plate export keeps the relative positions of all bodies.
Review spacing and bed contact before you print.
Studio requires an explicit choice for assemblies and keeps one solid per saved design revision.

## Work with other tools

- [Edit a design](/docs/studio/design-workspace/) in the browser or use the [desktop companion](/docs/studio/desktop-companion/).
- [Send a revision to Hub](/docs/studio/integrations/) or save G-code to Printbuddy for review.
- [Configure an assistant](/docs/studio/conversational-cad/) to create and revise parts.
- [Connect an external MCP client](/docs/studio/cad-worker/#use-an-external-mcp-client) for CAD operations over HTTPS.
