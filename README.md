<div align="center">

<img src="apps/site/public/favicon.svg" alt="Enmesh" width="64" height="64" />

# Enmesh

**A visual, self-hosted 3D parts hub, in-place archive browser, and print workshop suite.**

[Website](https://enmesh.app) · [Documentation](https://enmesh.app/docs/) · [Quick Start](#quick-start) · [Roadmap](#roadmap)

</div>

<br />

<p align="center">
  <img src="docs/assets/catalog.png" alt="Enmesh Hub catalog showing rendered 3D thumbnails, ZIP contact sheet preview, millimeter dimensions, and workspace usage-rights badges" width="100%" />
</p>

---

## Highlights

- **Keep your existing folders untouched:** Index local drives, NAS shares, or S3/R2 buckets in place without rearranging folders or writing sidecar clutter. Web uploads and derivatives stay cleanly in your Managed Inbox.
- **Browse ZIP packs without extracting:** Compressed model packs display automatic **2×2 3D contact sheets** in the catalog and stream single `.stl`, `.obj`, or `.3mf` files directly into the 3D viewer or slicer on demand.
- **Interactive 3D Viewer & Multi-Plate 3MF:** Inspect `STL`, `3MF`, `OBJ`, `PLY`, and `GLB` models in Three.js with Solid/Wireframe/X-Ray shading, exact physical dimensions, volume, OrcaSlicer/Bambu Studio plate weights & filament color swatches, and 1-click desktop slicer handoffs.
- **Virtual Model Sets:** Group loose multi-part files, sliced 3MFs, photos, and notes across folders into one unified card without moving files on disk.
- **Clear Rights & Licensor Tracking:** Distinguish **Owned**, **Commercial License Held**, **Personal Use Only**, and **Third-Party / Client Exclusive** models with named rights holders and Creator-level merchant tier tracking.
- **Solo or Multi-Workspace Ready:** Quick first-run setup for personal homelabs, plus multi-workspace isolation, SSO/reverse-proxy header auth, and revocable `enm_...` API keys.

<p align="center">
  <img src="docs/assets/viewer-3mf.png" alt="Enmesh interactive Three.js 3D viewer, multi-plate 3MF filament metadata, slicer handoff, and Rights & Licensing editor" width="100%" />
</p>

---

## The Enmesh Suite

| | Component | Role | Status |
| :---: | :--- | :--- | :--- |
| <img src="docs/assets/logos/enmesh-hub.svg" alt="Enmesh Hub" width="28" height="28" /> | **Enmesh Hub** *(this repo)* | Self-hosted 3D parts library, archive VFS, Rust geometry engine, Three.js viewer, Rights & Licensing, and Integration Hub | **Milestone 1 Live** |
| <img src="docs/assets/logos/enmesh-capture.svg" alt="Enmesh Capture" width="28" height="28" /> | **Enmesh Capture** (`apps/extension`) | Browser extension (Chrome, Edge, Brave, Firefox) for capturing models, creator attributions, and Patreon/Tribes packs | Scaffolded *(Milestone 3)* |
| <img src="docs/assets/logos/enmesh-studio.svg" alt="Enmesh Studio" width="28" height="28" /> | **[Enmesh Studio](https://github.com/enmesh-app/enmesh-studio)** | Companion FreeCAD + OrcaSlicer conversational CAD workbench pushing revisions and sliced G-code to Enmesh Hub | Companion App |

Enmesh Hub also includes third-party integrations for desktop slicers (OrcaSlicer, Bambu Studio, PrusaSlicer, Cura) and external workshop tools such as Printbuddy and Spoolman over open HTTP APIs.

---

## Quick Start

```bash
git clone https://github.com/enmesh-app/enmesh.git
cd enmesh
cp .env.example .env
# Edit .env to set BETTER_AUTH_SECRET and optional ENMESH_HOST_LIBRARY_DIR

docker compose -f deploy/docker-compose.yml up -d --build
```

Open **http://localhost:3000** to complete the First-Run Setup Wizard.

---

## Local Development

**Prerequisites:** Node.js 22+, pnpm 10+, Rust / Cargo, and Docker.

```bash
# 1. Start PostgreSQL 17 + pgvector
docker compose -f deploy/docker-compose.yml up -d --wait postgres

# 2. Configure environment & folders
cp .env.example .env
mkdir -p data/inbox data/derivatives data/library

# 3. Install dependencies & run database migrations
pnpm install
pnpm db:migrate

# 4. Run API + React SPA (Terminal 1) and Rust Geometry Worker (Terminal 2)
pnpm dev
pnpm dev:worker
```

| Command | Description |
| :--- | :--- |
| `pnpm dev` | Hot-reload Hono API (`:3000`) and Vite React 19 SPA (`:5173`) |
| `pnpm dev:worker` | Run the Rust geometry, archive VFS, and thumbnail worker |
| `pnpm dev:site` | Preview the Astro + Starlight site & docs (`:4321`) |
| `pnpm build` | Build `@enmesh/shared`, `@enmesh/ui`, `@enmesh/api`, and `@enmesh/web` |
| `pnpm build:site` | Build static site & docs into `apps/site/dist` |
| `pnpm typecheck` | Run TypeScript strict checks across all workspace packages |
| `pnpm test` | Run Vitest unit suites |
| `pnpm test:worker` | Run Rust unit tests |

---

## Repository Structure

```text
enmesh/
├── apps/
│   ├── web/                  # Vite + React 19 + Tailwind v4 + TanStack Virtual + Three.js
│   ├── api/                  # Hono + Drizzle ORM + PostgreSQL RLS + Better Auth + SSE
│   ├── extension/            # Enmesh Capture MV3 browser extension scaffold
│   └── site/                 # Astro + Starlight suite site & docs (enmesh.app)
├── workers/
│   └── geometry-rs/          # Rust worker (STL/3MF/OBJ/PLY/GLB + ZIP VFS + thumbnailer)
├── packages/
│   ├── shared/               # Zod schemas, rights/license taxonomy, search AST, slicer URIs
│   └── ui/                   # Radix UI + Tailwind v4 design system primitives
├── deploy/                   # Docker Compose & container build files
└── docs/                     # Architecture spec & OSS landscape evaluation
```

Full architectural documentation is available at **[enmesh.app/docs](https://enmesh.app/docs/)** and in [docs/architecture.md](docs/architecture.md).

---

## Roadmap

Track live work items across the entire suite on the **[Enmesh Suite Roadmap](https://github.com/orgs/enmesh-app/projects/1)** GitHub Project board.

| Milestone | Status | Scope |
| :--- | :---: | :--- |
| **Milestone 1** | **Live** | Virtualized catalog, rendered 3D thumbnails (`STL`, multi-plate `3MF`, `OBJ`, `GLB`, `PLY`), in-place `ZIP` contact sheets & streaming, Three.js viewer, 1-click slicer handoffs, Virtual Model Sets, 3-part Rights & Licensors, Profile & Workspace Config |
| **Milestone 2** | Next | `RAR`/`7Z`/`TAR` archive browsing, `STEP` assembly trees & colors, `FBX`/`3DM`/`F3D`, 7-stage geometry-aware dedup with side-by-side 3D diffing, interactive 3D measurements |
| **Milestone 3** | Planned | Enmesh Capture extension (Printables, MakerWorld, Thingiverse, Patreon, Cults3D, MMF, Thangs, GitHub Releases), Print Queue + filament library, opt-in BYOK & Ollama AI vision tagging & semantic search, MCP server |
| **Milestone 4** | Future | G-code revision tracking & layer previews, live printer fleet integrations (Moonraker/Klipper, Bambu LAN, PrusaLink, Spoolman, Printbuddy), cross-slicer 3MF conversion |

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) (including our Conventional Commits standard and AI-assisted contribution guidelines), [docs/style-guide.md](docs/style-guide.md), and [AGENTS.md](AGENTS.md) before opening a pull request.

---

See [SECURITY.md](SECURITY.md) for vulnerability reporting and code review guidance.

---

## License

Licensed under the [MIT License](LICENSE).
