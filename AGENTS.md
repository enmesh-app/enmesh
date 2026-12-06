# AGENTS.md — Working Agreement for AI Coding Agents

This file defines the architecture invariants, conventions, verification commands, and guardrails for AI coding agents working in the **Enmesh** monorepo. Read this file and [docs/style-guide.md](docs/style-guide.md) before making non-trivial edits.

---

## 1. Repository Map

```text
enmesh/
├── apps/
│   ├── web/              # Vite + React 19 + Tailwind v4 + TanStack Virtual + Three.js (Enmesh Hub UI)
│   ├── api/              # Hono + Drizzle ORM + PostgreSQL 17 RLS + Better Auth + SSE
│   ├── extension/        # Enmesh Capture MV3 browser extension
│   └── site/             # Astro + Starlight marketing site & docs (https://enmesh.app)
├── workers/
│   └── geometry-rs/      # Rust geometry parser, archive VFS, Phong thumbnailer, mesh hashing
├── packages/
│   ├── shared/           # Zod schemas, rights/license taxonomy, search AST, slicer URIs
│   └── ui/               # Radix UI + Tailwind v4 design system primitives
├── deploy/               # Docker Compose & Dockerfiles
└── docs/                 # Architecture spec, style guide, OSS evaluation, brand assets
```

---

## 2. Hard Invariants (Never Violate)

1. **In-place read-only storage (`local_ro`):**
   - Never write, move, rename, or drop sidecar files into `local_ro` user library folders.
   - All web uploads, thumbnails, and derivatives write strictly to `local_rw` (Managed Inbox) or `s3` / derivative storage.
2. **PostgreSQL Row-Level Security (RLS):**
   - Every tenant-scoped table MUST carry `org_id` with RLS enabled and queries executed inside `withOrgContext`.
   - New schema changes belong in numbered SQL migrations under `apps/api/drizzle/`.
3. **3-Part Rights & Licensing Model:**
   - Never collapse rights into a boolean `"Can Sell Prints"`.
   - Always distinguish:
     - `usageRights`: `owned` | `licensed` | `personal_only` | `third_party_exclusive` | `unverified`
     - `rightsHolder`: named person/studio/client holding the rights
     - `licenseSpdx`: license identifier (e.g. `CC-BY-4.0`, `Commercial-Tier`, `Proprietary`)
4. **UI Primitives (`@enmesh/ui`):**
   - Do not use native browser `<select>` elements in `apps/web`; use `@enmesh/ui` Radix-backed `Select`, `Dialog`, `Tabs`, `Switch`, `Popover`, `Tooltip`, and `DropdownMenu`.
   - Keep Three.js canvases and scrollable drawer sections guarded with `shrink-0` / `min-h-0` so flex layouts never collapse viewports.
5. **No Implied Third-Party Partnerships:**
   - Enmesh integrates with external tools (OrcaSlicer, Bambu Studio, PrusaSlicer, Cura, Printbuddy, Spoolman) over open HTTP APIs and URI schemes.
   - Never describe Printbuddy or other independent projects as "Featured Partners", "Official Partners", or part of the Enmesh Suite.
6. **Public Copy & Marketing Restraint:**
   - On marketing pages (`apps/site/src/pages/index.astro`, `README.md`, org profile), focus on maker value—do not lead with Apache-2.0 license badges, "strictly read-only" flexing, or deployment plumbing (container counts, "zero Redis"). Keep technical architecture details in `apps/site/src/content/docs/docs/architecture.md`.

---

## 3. Code Style & Tooling Rules

- **Package manager:** `pnpm` (v12, pinned in GitHub Actions workflows). Never use `npm` or `yarn` to install dependencies or generate competing lockfiles.
- **TypeScript:** Strict mode across all packages. Share DTOs and Zod schemas via `@enmesh/shared` rather than duplicating types across `apps/api` and `apps/web`.
- **Rust (`workers/geometry-rs`):** Edition 2021, zero compiler warnings, bounds-safe archive/mesh parsing, unit tests for every parser/geometry change.
- **Astro site (`apps/site`):** Set `ASTRO_TELEMETRY_DISABLED=1` in scripts (already configured in `apps/site/package.json`). Custom domain is `enmesh.app` (`apps/site/public/CNAME`).
- **Brand logos:**
  - Umbrella brand: `docs/assets/logos/enmesh.svg` (`apps/site/public/favicon.svg`)
  - Enmesh Hub (`apps/web`): `docs/assets/logos/enmesh-hub.svg` (`apps/web/public/favicon.svg`)
  - Enmesh Capture (`apps/extension`): `docs/assets/logos/enmesh-capture.svg` (`apps/extension/icon.svg`)
  - Enmesh Studio: `docs/assets/logos/enmesh-studio.svg`

---

## 4. Required Verification Before Completing Work

Run the commands applicable to the packages you touched and inspect the actual output:

```bash
# TypeScript strict checks across workspace
pnpm typecheck

# Vitest unit suites
pnpm test

# Full app + package production build
pnpm build

# Astro + Starlight site & docs build
pnpm build:site

# Rust geometry worker tests (must pass with zero warnings)
pnpm test:worker
```

For UI changes in `apps/web` or `apps/site`, verify in a real browser that there are zero console errors, zero failed network requests, and no broken layouts.

---

## 5. Git & Commit Conventions

- Follow [SECURITY.md](SECURITY.md) when reviewing security-sensitive changes or reporting a vulnerability.

- Follow **[Conventional Commits](CONTRIBUTING.md#conventional-commits)** for all commits and PR titles (`feat(scope): ...`, `fix(scope): ...`, `docs(scope): ...`, `ci(scope): ...`, etc.).
- Never commit `.env`, local database dumps, `data/`, `node_modules/`, `dist/`, `.astro/`, or `target/`.
- Do not force-push `main` or bypass CI checks.
