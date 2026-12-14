<div align="center">

<img src="apps/site/public/favicon.svg" alt="" width="58" height="58" />

# Enmesh

A self-hosted workshop for 3D printing.

[Quick start](#quick-start) · [Website](https://enmesh.app/) · [Docs](https://enmesh.app/docs/)

| Solid | Wireframe | Layers |
| :---: | :---: | :---: |
| ![Solid teal gear](apps/site/public/models/gear-solid.webp) | ![Gear mesh](apps/site/public/models/gear-wire.webp) | ![Partial print](apps/site/public/models/gear-layers.webp) |

[Download the demo gear](docs/assets/enmesh-gear.stl?raw=true) and open it in Hub to compare the live model with these reference images.

</div>

Find the model you saved months ago, see which version you printed, and plan the next batch.
Enmesh keeps the parts, source links, creator details, and print history together.

## The Enmesh Suite

| Tool | What you can do | Start here |
| --- | --- | --- |
| [Hub](apps/web/) | Search your library, inspect models, compare duplicates, and manage the print queue. | [Run Hub](#quick-start) |
| [Capture](apps/extension/) | Save a model or archive from your browser with its source, cover, and creator. | [Install the extension](https://enmesh.app/docs/capture/) |
| [Studio](https://github.com/enmesh-app/enmesh-studio) | Sketch and revise parts without AI, inspect assemblies, and prepare a body or plate for your slicer. | [Set up Studio](https://enmesh.app/docs/studio/) |

Hub and Studio can run independently.
Capture saves to a Hub workspace.
You can search, edit metadata, and slice existing models without AI.
[Optional tools](https://enmesh.app/docs/suite/) add captions, semantic search, Jev suggestions, and conversational CAD.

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
You can also upload the [sample STL](docs/assets/enmesh-gear.stl?raw=true) to the Managed Inbox.

## Desktop downloads

Download the desktop tools from [Enmesh releases](https://github.com/enmesh-app/enmesh/releases).
Use [Capture](https://enmesh.app/docs/capture/) in Firefox or Chromium to preview a model and save it to Hub.
With project search, you can attach guide sections to a matching Model Set by name.
[Pair a read-only NAS folder](https://enmesh.app/docs/storage-and-archives/#sync-a-remote-nas-catalog) with Hub.
The scanner can refresh a catalog on demand or on a schedule while it stays open.

[Studio releases](https://github.com/enmesh-app/enmesh-studio/releases) include the local workbench for Apple silicon and Linux x86-64.
Install SolidCraft separately to build parts.
You can [return an edited part](https://enmesh.app/docs/studio/desktop-companion/) as a new revision without managing session files.

## Choose a slicer

In Hub, choose one plate or prepare up to 20 projects for the same slicer.
Compare part positions, paint and material assignments before you open a copy.
[Match your local presets](https://enmesh.app/docs/print-queue/#match-local-presets) and download the names you approve.

Studio runs OrcaSlicer or PrusaSlicer locally.
We recommend OrcaSlicer for its preset browser.
You can also export STL for Bambu Studio, Cura or another desktop slicer without installing a slicer on the server.

[Compare slicer support](https://enmesh.app/docs/print-queue/#slicer-compatibility) for Hub desktop links, Studio profiles and 3MF conversion.
To [review desktop G-code](https://enmesh.app/docs/studio/design-workspace/#use-a-desktop-slicer), open the saved revision and link the text file.
Studio records the manual link and the file hash.
Review never starts a print.

## Try a project

1. [Connect a folder, NAS share, or bucket](https://enmesh.app/docs/storage-and-archives/). Browse model packs without extracting them.
2. [Search your catalog](https://enmesh.app/docs/search-syntax/) with a query such as `format:3mf is:multiplate`.
3. Open a model to inspect its dimensions and plates. Review the [usage rights, rights holder, and license](https://enmesh.app/docs/rights-and-licensing/).
4. [Prepare a 3MF in Hub](https://enmesh.app/docs/print-queue/#move-a-3mf-project-between-slicers). Review the copy and open it in your slicer.
5. [Review the G-code](https://enmesh.app/docs/storage-and-archives/#preview-a-slice) and link the slice to its source.
6. [Plan a batch](https://enmesh.app/docs/print-queue/) and export a checklist.

![Hub shows a desk stand, two plates, measurements, and licensing details](docs/assets/viewer-3mf.png)

The queue works without a printer connection.
Hub can read printer status through Moonraker, PrusaLink, and Bambu LAN.
Direct printing requires [separate setup](https://enmesh.app/docs/integrations/#9-start-a-print-from-print-queue) for Moonraker or PrusaLink.
Bambu LAN only reports status.
You can also import Spoolman inventory or send files to Printbuddy without starting a print.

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

## Repository structure

- [Apps](apps/) contains Hub, its API, Capture, and the website.
- [The geometry worker](workers/geometry-rs/) processes models and archives.
- [Packages](packages/) contains shared schemas and UI components.
- [Deployment](deploy/) contains the Dockerfiles and Compose definition.

See the [architecture guide](https://enmesh.app/docs/architecture/) for storage, workspaces, and background jobs.
[Studio](https://github.com/enmesh-app/enmesh-studio) has its own repository.

## Pick up a build after a break

Open a [build guide](https://enmesh.app/docs/capture/#plan-a-build) from a Model Set.
Start with local files or save project details from Printables or MakerWorld.
Each named build keeps its own decisions, part revisions, supplies, and assembly progress.
You can use the guide without AI or a printer connection.

Suppose you finished nine plates and started plate 10 before you left.
When you [return](https://enmesh.app/docs/capture/#resume-a-build), Hub asks what happened to plate 10.
Record the usable parts and see what remains.
Open All decisions to see why you chose each variant.
You decide which source changes to accept and [what to queue](https://enmesh.app/docs/print-queue/).

## Roadmap

See the [public roadmap](https://enmesh.app/docs/roadmap/) or track [individual issues](https://github.com/orgs/enmesh-app/projects/1) on GitHub.

## Contributing and security

Read the [contribution guide](CONTRIBUTING.md), [style guide](docs/style-guide.md), and [repository instructions](AGENTS.md).
Report vulnerabilities privately through the [security policy](SECURITY.md).

## License

[MIT](LICENSE)
