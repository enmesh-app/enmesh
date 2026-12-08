# AGENTS.md

This file sets the architecture rules, conventions, commands, and guardrails for AI coding agents in the Enmesh monorepo. Read this file and [docs/style-guide.md](docs/style-guide.md) before making edits.

## 1. Repository Map

```text
enmesh/
├── apps/
│   ├── web/              # Vite + React 19 + Tailwind v4 + TanStack Virtual + Three.js (Enmesh Hub UI)
│   ├── api/              # Hono + Drizzle ORM + PostgreSQL 17 RLS + Better Auth + SSE
│   ├── extension/        # Enmesh Capture MV3 browser extension
│   └── site/             # Astro + Starlight suite site and docs (https://enmesh.app)
├── workers/
│   └── geometry-rs/      # Rust geometry parser, archive VFS, Phong thumbnailer, mesh hashing
├── packages/
│   ├── shared/           # Zod schemas, rights/license taxonomy, search AST, slicer URIs
│   └── ui/               # Radix UI + Tailwind v4 design system primitives
├── deploy/               # Docker Compose and Dockerfiles
└── docs/                 # Architecture spec, style guide, OSS evaluation, brand assets
```

## 2. Architecture Rules

1. Read-only storage (`local_ro`):
   - Never write, move, rename, or add sidecar files inside `local_ro` user library folders.
   - All web uploads, thumbnails, and derivatives must write to `local_rw` (Managed Inbox) or `s3` storage.
2. PostgreSQL Row-Level Security (RLS):
   - Every tenant-scoped table must include `org_id` with RLS enabled.
   - Execute all tenant-scoped database queries inside `withOrgTx`.
   - Put new schema changes in numbered SQL migrations under `apps/api/drizzle/`.
3. Three-part rights and licensing model:
   - Never collapse rights into a boolean `"Can Sell Prints"` flag.
   - Always keep `usageRights` (`owned`, `licensed`, `personal_only`, `third_party_exclusive`, `unverified`), `rightsHolder`, and `licenseSpdx` separate.
4. UI primitives (`@enmesh/ui`):
   - Never use native browser `<select>` elements in `apps/web`. Use `@enmesh/ui` Radix components instead.
   - Keep Three.js canvases and scrollable drawer sections marked with `shrink-0` and `min-h-0` so flex layouts never collapse viewports.
5. Independent external tools:
   - Enmesh connects with OrcaSlicer, Bambu Studio, PrusaSlicer, Cura, Printbuddy, and Spoolman over open HTTP APIs and URI schemes.
   - Never call Printbuddy or other independent projects partners or part of the Enmesh Suite.
6. Public marketing copy:
   - On marketing pages (`apps/site/src/pages/index.astro`, `README.md`, org profile), focus on maker workflows.
   - Do not lead marketing pages with MIT badges, read-only claims, or container counts. Keep architecture details in `apps/site/src/content/docs/docs/architecture.md`.
7. Optional AI:
   - Follow the [optional AI policy](docs/style-guide.md#6-optional-ai) for model providers, workspace consent, and fallback behavior.
7. Optional AI:
   - Keep AI, including Jev and other decision models, off by default and enable it only by choice.
   - If AI is disabled, unconfigured, or unavailable, keep core workflows usable. Provide manual controls or a fallback that runs in application code.
   - Explain what features that depend on AI require. Keep permissions, validation, and writes in application code.

## 3. Code Style, Docs, and Brand Assets

- Use `pnpm` (v12, pinned in GitHub Actions workflows) for Node dependencies. Never run `npm` or `yarn` to create lockfiles.
- Use strict TypeScript across all packages. Put shared data models and Zod schemas in `@enmesh/shared`.
- Keep Rust code in `workers/geometry-rs` on Edition 2021 with zero compiler warnings, safe archive bounds, and unit tests.
- Keep `ASTRO_TELEMETRY_DISABLED=1` set on `apps/site` scripts. Keep the custom domain `enmesh.app` in `apps/site/public/CNAME`.
- Write technical documentation and prose in plain English (`simple-english` skill: short sentences, active voice, one word for one meaning, zero violations in `ste_lint.py`).
- Keep brand logos under `docs/assets/logos/`: `enmesh.svg`, `enmesh-hub.svg`, `enmesh-capture.svg`, and `enmesh-studio.svg`.

## 4. Required Steps Before You Finish

Run these commands for the packages you changed and read the full output:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm build:site
pnpm test:worker
```

If you change UI code in `apps/web` or `apps/site`, test it in a real browser. Make sure that the console prints zero errors, zero requests fail, and layouts hold cleanly.

## 5. Git and Commit Rules

- Read [SECURITY.md](SECURITY.md) before making security changes or reporting a vulnerability.
- Use [Conventional Commits](CONTRIBUTING.md#conventional-commits) on every commit message and PR title (`feat(scope): ...`, `fix(scope): ...`, `docs(scope): ...`, `ci(scope): ...`).
- Never commit `.env` files, database dumps, `data/`, `node_modules/`, `dist/`, `.astro/`, or `target/`.
- Never force-push `main` or bypass CI tests.
