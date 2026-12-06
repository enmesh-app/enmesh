---
title: Enmesh Studio
description: Conversational SolidCraft (solidcore) and OrcaSlicer CAD workbench in the Enmesh Suite.
---

Enmesh Studio turns a plain-English part description into an editable single-solid SolidCraft (`.sc`) and STEP (`.step`) model. You inspect measured geometry in your browser, iterate parametrically or via desktop `.sc` exchange, and slice with OrcaSlicer. Each job exports G-code with a review report.

Source repository: [enmesh-app/enmesh-studio](https://github.com/enmesh-app/enmesh-studio) (MIT License).

## How Enmesh Studio Fits Into the Suite

1. Describe or import: Prompt a new part with the conversational CAD assistant, or import a single-solid `.sc` or `.step` file.
2. Inspect and revise: Review dimensions and renders in your browser, request parametric edits, or open the `.sc` file for desktop editing.
3. Slice with OrcaSlicer: Select a local OrcaSlicer preset or custom profile to generate G-code and a SHA-256 review report.
4. Push to Enmesh Hub: Upload `.sc`, `.step`, and `.stl` revisions to Enmesh Hub over the Manyfold-compatible v0 API, or send G-code to Printbuddy.

## Quick Start

Prerequisites: Python 3.11+, `solidcraft-cli` (or `uvx solidcraft`), and an installed `OrcaSlicer` binary. SolidCraft and OrcaSlicer run separately under their own licenses, and Enmesh Studio bundles neither binary.

```bash
git clone https://github.com/enmesh-app/enmesh-studio.git
cd enmesh-studio

# Optional: enable conversational CAD assistant
export OPENAI_API_KEY="sk-..."

# Start Enmesh Studio on loopback
python3 -m workbench \
  --data-dir /path/to/studio-data \
  --orca /path/to/OrcaSlicer \
  --port 8765
```

Open `http://127.0.0.1:8765/` and add a slicing profile before describing or importing a part.

## Studio Guides

All Enmesh Studio guides below live alongside Studio source code in [enmesh-app/enmesh-studio](https://github.com/enmesh-app/enmesh-studio/tree/main/docs) and sync into this site automatically:

- [Configuration and Deployment](/docs/studio/configuration/): CLI flags, OrcaSlicer JSON catalogs, reverse-proxy networking, OIDC roles, assistant setup, and review reports.
- [Desktop Editing and Integrations](/docs/studio/integrations/): Desktop `.sc` sync, Enmesh Hub or Manyfold uploads, and Printbuddy G-code handoffs.
- [CAD Worker and Hosted MCP](/docs/studio/cad-worker/): `solidcraft-cli` execution, single-solid gate, STL ray checks, and hosted MCP server.
- [Conversational CAD Architecture](/docs/studio/conversational-cad/): Modeling assistant boundaries, JSON command batches, and revision history.
- [Design Workspace](/docs/studio/design-workspace/): Browser layout, responsive previews, and measurement flow.
- [Studio Design and Slicing Model](/docs/studio/design/): Profile scoping, job snapshots, and review report structure.
- [Desktop Companion](/docs/studio/desktop-companion/): Configuring shared desktop `.sc` exchange directories.
