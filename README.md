# [![Enmesh Hub. Find the part. Plan the print. A gear in solid and layer views.](docs/assets/enmesh-hub.jpg)](https://enmesh.app/)

<div align="center">

[Quick start](#quick-start) · [Downloads](https://github.com/enmesh-app/enmesh/releases) · [Docs](https://enmesh.app/docs/) · [Agents](#for-agents-and-contributors)

</div>

Enmesh Hub is a self-hosted model library and print queue.
Find a part inside an archive, see which version you printed, and pick up a build where you left off.

This repository includes [Hub](apps/web/), [Capture](apps/extension/), and the [Enmesh website](apps/site/).
For CAD, open [Enmesh Studio](https://github.com/enmesh-app/enmesh-studio). Each tool works without AI.

## Quick start

Install Git and Docker with the Compose plugin.
Clone the repository and create your local environment file.

```sh
git clone https://github.com/enmesh-app/enmesh.git
cd enmesh
cp .env.example .env
```

In `.env`, replace `BETTER_AUTH_SECRET` and `POSTGRES_PASSWORD` with separate random values.
Run `openssl rand -hex 32` once for each value.
To index an existing folder, set `ENMESH_HOST_LIBRARY_DIR` to its absolute path on the host.

From the repository root, start Hub.

```sh
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
```

Open [Hub on this computer](http://localhost:3000/) and create your first workspace.
If you mounted a library, attach `/library` in the setup wizard.

## Try the gear

[Download the demo STL](docs/assets/enmesh-gear.stl?raw=true) and upload it to the Managed Inbox.
Switch to wireframe to inspect the teeth.
To [preview the layers](https://enmesh.app/docs/storage-and-archives/#preview-a-slice), slice the model and open the G-code in Hub.
You can follow the whole workflow without a printer connection.

## Work with your library

| What you have | Where to start |
| --- | --- |
| A folder of models | [Connect storage](https://enmesh.app/docs/storage-and-archives/) or [sync a NAS catalog](https://enmesh.app/docs/storage-and-archives/#sync-a-remote-nas-catalog). [Search](https://enmesh.app/docs/search-syntax/) for `format:3mf is:multiplate`. |
| A project on Printables or MakerWorld | [Save it with Capture](https://enmesh.app/docs/capture/) and [review the designer’s corrections](https://enmesh.app/docs/capture/#review-corrections). |
| An unfinished build | [Resume a build](https://enmesh.app/docs/capture/#resume-a-build) to see the last recorded step, missing parts, and your earlier decisions. |
| A 3MF for another slicer | [Prepare a copy](https://enmesh.app/docs/print-queue/#move-a-3mf-project-between-slicers) and [match local presets](https://enmesh.app/docs/print-queue/#match-local-presets). |
| A batch of parts | [Choose plates and quantities](https://enmesh.app/docs/print-queue/) and export a checklist. |

[![Hub shows a two-plate desk stand.](docs/assets/viewer-3mf.png)](https://enmesh.app/docs/rights-and-licensing/)

<details>
<summary>Connect printers and inventory</summary>

Hub reads status from Moonraker, PrusaLink, and Bambu LAN.
Direct printing requires [separate setup](https://enmesh.app/docs/integrations/#9-start-a-print-from-print-queue) for Moonraker or PrusaLink.
Bambu LAN only reports status.
You can also import Spoolman inventory or send files to Printbuddy without starting a print.

</details>

<details>
<summary>Desktop downloads and slicer compatibility</summary>

[Get desktop tools](https://github.com/enmesh-app/enmesh/releases) for Capture and NAS sync.
[Studio downloads](https://github.com/enmesh-app/enmesh-studio/releases) support Apple silicon and Linux x86-64.
Studio can run OrcaSlicer or PrusaSlicer locally, or export an STL for your desktop slicer.

You can [compare slicers](https://enmesh.app/docs/print-queue/#slicer-compatibility), [review desktop G-code](https://enmesh.app/docs/studio/design-workspace/#use-a-desktop-slicer), or [return a desktop edit](https://enmesh.app/docs/studio/desktop-companion/) as a revision.

</details>

## For agents and contributors

[Agent instructions](AGENTS.md) · [Architecture](docs/architecture.md) · [Contributing](CONTRIBUTING.md) · [Style guide](docs/style-guide.md) · [Markdown docs](https://enmesh.app/llms.txt)

[Hub MCP tools](https://enmesh.app/docs/integrations/#5-enmesh-hub-mcp-tools) provide read-only access to a workspace.
For code changes, start with the files for your task.

| Task | Entry points |
| --- | --- |
| Change the interface | [Hub](apps/web/src/) · [UI components](packages/ui/src/) · [Shared types](packages/shared/src/) |
| Work on the API | [Routes](apps/api/src/routes/) · [Database](apps/api/src/db/) · [Migrations](apps/api/drizzle/) · [Integrations](apps/api/src/integrations/) |
| Save models from the browser | [Capture quick start](apps/extension/README.md) · [Extractors](apps/extension/src/extractors/) |
| Inspect geometry or archives | [Rust worker](workers/geometry-rs/) · [Source](workers/geometry-rs/src/) |
| Deploy or update docs | [Compose](deploy/docker-compose.yml) · [Website](apps/site/src/pages/) · [Guides](apps/site/src/content/docs/docs/) · [Studio originals](https://github.com/enmesh-app/enmesh-studio/tree/main/docs) |

## Local development

Use Node.js 22 or later, pnpm 12, Rust, Cargo, Docker, and Poppler.
Follow the [development guide](https://enmesh.app/docs/local-development/) for database setup and test prerequisites.

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the API and Hub web app. |
| `pnpm dev:worker` | Run the geometry worker in another terminal. |
| `pnpm dev:site` | Preview the site and synced Studio guides. |
| `pnpm typecheck` | Run workspace type checks. |
| `pnpm test` | Run JavaScript and TypeScript tests. |
| `pnpm test:worker` | Run Rust tests. |
| `pnpm build` | Build the packages, API, web app, and extension. |
| `pnpm build:site` | Build the public site and documentation. |

See the [roadmap](https://enmesh.app/docs/roadmap/) and [project board](https://github.com/orgs/enmesh-app/projects/1).
[Report a security issue privately](SECURITY.md).
Enmesh uses the [MIT license](LICENSE).

## Trademarks and independence

All third-party trademarks, registered trademarks, service marks, and logos are the property of their respective owners.
Enmesh uses these marks solely to identify products and services or describe compatibility.
Enmesh is an independent project.
The owners of these marks do not sponsor, endorse, or certify Enmesh and have no affiliation with the project.
