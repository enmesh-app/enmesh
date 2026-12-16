# Enmesh Style Guide

This guide defines code, visual design, and documentation conventions for the Enmesh suite (`Enmesh Hub`, `Enmesh Capture`, and `Enmesh Studio`).

## Browser delivery

Run Hub and Studio as independent web services on a Linux server.
Use versioned images and test the Compose download before publication.
Keep the remote scanner optional and its source mount read-only.
Ship Capture as a browser extension. Do not add Enmesh desktop installers, launchers or required local helpers.
Keep file exchange with external CAD tools and slicers available.
When you change distribution, explain migration and preserve earlier releases.

## Infrastructure as code

Start with the Enmesh Pulumi project for changes to shared infrastructure.
Check which stack owns the resource. Make the change in code and review the preview before applying it.
After deployment, check the result from the user's point of view.

If the provider lacks a setting, check for a supported API before you use an admin console.
Record the intended policy and the manual steps in the infrastructure repository.
Document what automation can check and what still needs an owner.
For public container releases, pull the image without signing in. A public repository can have private packages.
Never commit credentials or private configuration to a public repository.

## 1. TypeScript and Frontend (`apps/web`, `packages/ui`, `packages/shared`)

- Write strict TypeScript everywhere. Avoid `any`. Narrow `unknown` inputs with Zod schemas or explicit type guards.
- Put shared request schemas, enums, rights types, slicer URIs, and search AST parsers in `@enmesh/shared`.
- Keep server data in TanStack Query (`useQuery` and `useMutation`) with targeted query invalidation.
- Keep temporary UI state local in `useState` or URL parameters.
- Keep catalog grids virtualized (`@tanstack/react-virtual`) to support 10k to 100k+ entries smoothly.
- Lazy-load heavy 3D geometry and archive members on user action.
- Use Radix-backed components from `@enmesh/ui` (`Select`, `Dialog`, `Tabs`, `Switch`, `Popover`, `Tooltip`, `DropdownMenu`). Never use native `<select>` elements.
- Add an `aria-label` to every icon-only button and preserve keyboard `focus-visible` outlines.
- Add `shrink-0` to fixed-height Three.js viewports and `min-h-0` to scrollable drawer panes inside flex columns.

## 2. Backend and Database (`apps/api`)

- Parse all route parameters, queries, and JSON bodies in Hono with Zod before reading storage or PostgreSQL. Return structured JSON errors with accurate HTTP status codes.
- Run every tenant-scoped query inside `withOrgTx` so PostgreSQL Row-Level Security (`org_id`) isolates every workspace.
- Respect storage adapter boundaries. Never write, rename, or drop sidecar files on `local_ro` mounts.
- Put forward-only SQL migrations in `apps/api/drizzle/` with sequential prefixes (`0004_...sql`), and update `apps/api/src/db/schema.ts` to match.
- Queue background work through the PostgreSQL `jobs` table (`FOR UPDATE SKIP LOCKED` and `NOTIFY enmesh_jobs`) and push live events over SSE.

## 3. Rust Geometry Worker (`workers/geometry-rs`)

- Target Rust Edition 2021 and keep `cargo build` and `cargo test` free of compiler warnings.
- Treat all user meshes and archive entries as untrusted input. Reject zip bombs, `..` path traversal, malformed headers, and `NaN`/`Inf` vertices.
- Add focused unit tests in `workers/geometry-rs/src/tests.rs` for every parser, bounding box, archive handler, or hash change.

## 4. Visual Design and Brand System

Enmesh pairs high data density with clean, low-noise industrial surfaces.

| Role | Hex | Usage |
| :--- | :--- | :--- |
| Canvas | `#0e1014` | Primary app and site background |
| Card Surface | `#14171f` / `#151922` | Cards, drawers, modals, sidebar |
| Hairline Border | `#222732` / `#262c39` | Structural 1px dividers |
| Primary Text | `#edf0f5` | Headings and active labels |
| Muted Text | `#9aa5b8` / `#7f899c` | Metadata, secondary labels, timestamps |
| Enmesh Hub Accent | `#14b8a6` (`#5eead4` highlight) | Primary actions, focus rings, Enmesh Hub |
| Capture Accent | `#f59e0b` (`#fde68a` highlight) | Enmesh Capture extension |
| Studio Accent | `#38bdf8` (`#bae6fd` highlight) | Enmesh Studio CAD workbench |

- UI and headings font: `Plus Jakarta Sans`.
- Measurements, triangle counts, weights, hashes, and API keys font: `JetBrains Mono` with `tabular-nums`.
- Component logos live in `docs/assets/logos/` on a shared `64x64` dark rounded square (`rx="15"`): `enmesh.svg` (umbrella mesh), `enmesh-hub.svg` (teal hub core), `enmesh-capture.svg` (amber viewfinder crystal), and `enmesh-studio.svg` (sky-blue wireframe).

## 5. Voice, Copy, and Documentation

- Write technical documentation, runbooks, and governance docs in plain English (`simple-english` skill): short sentences, active voice, present or simple past tense, condition before command, one word for one meaning, and zero filler words.
- Run `ste_lint.py` on edited Markdown docs to remove rule violations before opening a pull request.
- Show makers how to complete a task on marketing pages and in public guides.
- Keep personal equipment details, dated test logs, and issue status in the project tracker.
- Explain compatibility limits where readers choose a device or tool. Distinguish tests with simulators from tests on physical devices.
- Distinguish the three rights dimensions (`Owned`, `Commercial License Held`, `Personal Use Only`, `Third-Party Exclusive`, `Unverified`) rather than using vague labels.
- Refer to external tools (SolidCraft, OrcaSlicer, Bambu Studio, PrusaSlicer, Cura, FreeCAD, Manyfold, Printbuddy, Spoolman) as independent projects integrated over CLI or open HTTP APIs. Never call them partners.
- Name features, controls, and code identifiers for the task they perform. Use “decision model” for a model that evaluates specific choices.
- Use provider names for setup, data transfers, and compatibility.
- Preserve protocol names, existing client contracts, model identifiers, and credits. Keep provider details in the integration code.
- Include the [trademark notice](../README.md#trademarks-and-independence) in public guides and product READMEs.
- Follow [CONTRIBUTING.md](../CONTRIBUTING.md#conventional-commits) for commit messages and PR titles.

## 6. Optional AI

Keep AI off by default. If AI is off, unavailable, or unconfigured, keep core workflows usable.

Support Ollama and OpenAI-compatible endpoints for generation tasks that use a shared API. Make the endpoint and model choice explicit. Require separate workspace consent before sending thumbnails to a model.

Use decision models for bounded tasks such as comparing two candidate thumbnails. A decision model returns an advisory result in a set format. The application applies its own permissions and rules before it changes data. If the model is off or unavailable, keep a manual review path.

## 7. Maker workflows

Every maker workflow must be available through the application.
Routine use must never require a development environment.
Command-line tools can support automation and advanced use.

Start each maker guide with the steps in the application.
Give makers an install path that needs no source build.
Keep server setup, automation and contributor instructions separate.
Test the documented path from a maker account before release.
