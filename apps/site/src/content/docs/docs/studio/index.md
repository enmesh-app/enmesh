---
title: Enmesh Studio
description: Conversational FreeCAD + OrcaSlicer CAD workbench in the Enmesh Suite.
---

**Enmesh Studio** turns a part description into an editable single-solid FreeCAD model, lets you review measured geometry or open revisions directly in FreeCAD Desktop, and slices with OrcaSlicer into downloadable G-code with an auditable review report.

Source repository: [enmesh-app/enmesh-studio](https://github.com/enmesh-app/enmesh-studio) (MIT License)

## How Enmesh Studio Fits Into the Suite

1. **Describe or import** — Chat through a functional part with the conversational CAD assistant, or import an existing single-solid `.FCStd` file.
2. **Inspect & iterate** — Review measured dimensions and renders in the browser, request feature changes, or click **Open in FreeCAD** to refine locally and auto-import a child revision on save.
3. **Slice with OrcaSlicer** — Pick from your local OrcaSlicer JSON preset catalog or imported custom profiles to generate G-code and a full SHA-256 verified review report.
4. **Publish to Enmesh Hub** — Push editable `.FCStd` + `.stl` revisions straight into **Enmesh Hub** (via the Manyfold-compatible v0 API) or hand off verified G-code to external tools like Printbuddy.

## Quick Start

**Prerequisites:** Python 3.11+, an isolated [CAD worker](/docs/studio/cad-worker/), and an installed `OrcaSlicer` binary. *(FreeCAD and OrcaSlicer are installed separately under their own licenses; Enmesh Studio does not distribute their binaries.)*

```bash
git clone https://github.com/enmesh-app/enmesh-studio.git
cd enmesh-studio

# Optional: enable conversational CAD assistant
export OPENAI_API_KEY="sk-..."

# Start Enmesh Studio on loopback
python3 -m workbench \
  --data-dir /path/to/studio-data \
  --freecad /path/to/FreeCAD \
  --orca /path/to/OrcaSlicer \
  --port 8765
```

Open **http://127.0.0.1:8765/**, add a slicing profile in **Settings → Printer profiles**, and start describing or importing a part.

## Studio Documentation Guides

All detailed Enmesh Studio guides below are authored alongside Studio's source code in [`enmesh-app/enmesh-studio`](https://github.com/enmesh-app/enmesh-studio/tree/main/docs) and synced automatically into this documentation site:

- [Configuration & Deployment](/docs/studio/configuration/) — CLI flags, OrcaSlicer JSON preset catalogs, reverse-proxy networking, OIDC roles, assistant settings, and slice review reports.
- [Desktop Editing & Integrations](/docs/studio/integrations/) — FreeCAD Desktop round-tripping, Enmesh Hub / Manyfold uploads, and Printbuddy G-code handoffs.
- [Isolated CAD Worker](/docs/studio/cad-worker/) — Building and operating the containerized FreeCAD worker supervisor.
- [Conversational CAD Architecture](/docs/studio/conversational-cad/) — Modeling assistant boundaries, native FreeCAD API generation, and revision history.
- [Design Workspace](/docs/studio/design-workspace/) — Browser layout, responsive previews, and measurement flow.
- [Studio Design & Slicing Model](/docs/studio/design/) — Profile scoping, job snapshots, and review report design.
- [FreeCAD Desktop Companion](/docs/studio/desktop-companion/) — Installing `EnmeshDesktop` inside FreeCAD's user `Mod` directory.
