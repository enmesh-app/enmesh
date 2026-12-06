<div align="center">

<img src="apps/site/public/favicon.svg" alt="Enmesh" width="64" height="64" />

# Enmesh

A self-hosted 3D parts hub, in-place archive browser, and print workshop suite.

[Website](https://enmesh.app) · [Documentation](https://enmesh.app/docs/) · [Quick Start](#quick-start) · [Roadmap](#roadmap).

</div>

![Enmesh Hub catalog.](docs/assets/catalog.png)

---

## Highlights

- Index local drives, NAS shares, and S3 or R2 buckets in place without moving folders or dropping sidecar files. Web uploads and derivatives write to your Managed Inbox.
- Browse ZIP packs with automatic 2x2 3D contact sheets. Stream single `STL`, `OBJ`, or `3MF` entries on demand.
- Inspect `STL`, `3MF`, `OBJ`, `PLY`, and `GLB` models in Three.js with Solid, Wireframe, and X-Ray views. Check millimeter dimensions, plate weights, filament swatches, and desktop slicer handoffs.
- Group loose multi-part files, sliced 3MFs, photos, and build notes across folders into unified Virtual Model Sets without changing files on disk.
- Track rights holders separately from license terms (`Owned`, `Commercial License Held`, `Personal Use Only`, `Third-Party Exclusive`, `Unverified`) and manage Creator merchant memberships.
- Start quickly on a single homelab server, or run multi-workspace deployments with SSO reverse-proxy headers and revocable `enm_...` API keys.

![Enmesh 3D viewer and 3MF metadata](docs/assets/viewer-3mf.png)

---

## The Enmesh Suite

| | Component | Role | Status |
| :---: | :--- | :--- | :--- |
| <img src="docs/assets/logos/enmesh-hub.svg" alt="Enmesh Hub" width="28" height="28" /> | Enmesh Hub (this repo) | Self-hosted 3D parts library, archive VFS, Rust geometry engine, Three.js viewer, and Integration Hub | Milestone 1 Live |
| <img src="docs/assets/logos/enmesh-capture.svg" alt="Enmesh Capture" width="28" height="28" /> | Enmesh Capture (`apps/extension`) | Browser extension for saving models, creator attributions, and Patreon or Tribes packs | Scaffolded (Milestone 3) |
| <img src="docs/assets/logos/enmesh-studio.svg" alt="Enmesh Studio" width="28" height="28" /> | [Enmesh Studio](https://github.com/enmesh-app/enmesh-studio) | Conversational SolidCraft (`solidcore`) and OrcaSlicer CAD workbench pushing revisions and G-code to Enmesh Hub | Active Companion App |

Enmesh Hub connects with OrcaSlicer, Bambu Studio, PrusaSlicer, and Cura over URI schemes. It also connects with Printbuddy and Spoolman over HTTP APIs.

---

## Quick Start

```bash
git clone https://github.com/enmesh-app/enmesh.git
cd enmesh
cp .env.example .env
# Edit .env to set BETTER_AUTH_SECRET and optional ENMESH_HOST_LIBRARY_DIR

docker compose -f deploy/docker-compose.yml up -d --build
```

Open `http://localhost:3000` to finish the First-Run Setup Wizard.

---

## Local Development

Prerequisites: Node.js 22+, pnpm 12+, Rust and Cargo, and Docker.

```bash
# 1. Start PostgreSQL 17 + pgvector
docker compose -f deploy/docker-compose.yml up -d --wait postgres

# 2. Configure environment and folders
cp .env.example .env
mkdir -p data/inbox data/derivatives data/library

# 3. Install dependencies and run database migrations
pnpm install
pnpm db:migrate

# 4. Run API + React SPA (Terminal 1) and Rust Geometry Worker (Terminal 2)
pnpm dev
pnpm dev:worker
```

| Command | Description |
| :--- | :--- |
| `pnpm dev` | Runs hot-reload Hono API (`:3000`) and Vite React 19 SPA (`:5173`) |
| `pnpm dev:worker` | Runs the Rust geometry, archive VFS, and thumbnail worker |
| `pnpm dev:site` | Previews the Astro and Starlight site and docs (`:4321`) |
| `pnpm build` | Builds `@enmesh/shared`, `@enmesh/ui`, `@enmesh/api`, and `@enmesh/web` |
| `pnpm build:site` | Builds the static site and docs into `apps/site/dist` |
| `pnpm typecheck` | Runs TypeScript checks across all workspace packages |
| `pnpm test` | Runs Vitest unit test suites |
| `pnpm test:worker` | Runs Rust geometry worker unit tests |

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

Open [enmesh.app/docs](https://enmesh.app/docs/) or [docs/architecture.md](docs/architecture.md) for architecture details.

## Roadmap

Track status on the [Enmesh Suite Roadmap](https://github.com/orgs/enmesh-app/projects/1) board or [Roadmap docs](https://enmesh.app/docs/roadmap/).

---

## Contributing and Security

Read [CONTRIBUTING.md](CONTRIBUTING.md), [docs/style-guide.md](docs/style-guide.md), and [AGENTS.md](AGENTS.md) before opening a pull request. Report security vulnerabilities privately under [SECURITY.md](SECURITY.md).

---

## License

Licensed under the [MIT License](LICENSE).
