# Enmesh Style Guide

This guide defines the engineering, UI/visual design, and brand-voice conventions across the Enmesh suite (**Enmesh Hub**, **Enmesh Capture**, and **Enmesh Studio**).

---

## 1. TypeScript & Frontend (`apps/web`, `packages/ui`, `packages/shared`)

- **Strict TypeScript everywhere:** Avoid `any`; prefer `unknown` narrowed via Zod schemas or explicit type guards.
- **Single source of truth for contracts:** Put shared request/response types, enums, rights taxonomy, and search AST definitions in `@enmesh/shared`.
- **State management:**
  - Server state lives in TanStack Query (`useQuery` / `useMutation`) with targeted query invalidation.
  - Ephemeral UI state stays local with `useState` / URL params; avoid global mutable singletons.
- **Virtualization & performance:**
  - Catalog grids must remain virtualized (`@tanstack/react-virtual`) to handle 10k–100k+ entries smoothly.
  - Lazy-load heavy assets (Three.js geometry, archive members) on user intent.
- **UI primitives & accessibility:**
  - Use Radix-backed primitives from `@enmesh/ui` (`Select`, `Dialog`, `Tabs`, `Switch`, `Popover`, `Tooltip`, `DropdownMenu`). Never ship raw native `<select>` controls.
  - Every icon-only button requires an `aria-label`. Keep keyboard navigation and focus rings (`focus-visible`) intact.
  - Guard fixed-height visual containers (like `ThreeViewer`) inside flex columns with `shrink-0` and pair scrollable siblings with `min-h-0`.

---

## 2. Backend & Database (`apps/api`)

- **HTTP layer (Hono):** Validate all request params, queries, and JSON bodies with Zod before touching storage or the database. Return structured JSON errors with accurate HTTP status codes.
- **Tenant safety:** Wrap every tenant-scoped query in `withOrgContext` so PostgreSQL Row-Level Security (`org_id`) enforces isolation even if a `WHERE` clause is omitted.
- **Storage drivers:** Respect driver capabilities strictly—`local_ro` is strictly read-only; never perform writes, renames, or sidecar creation against read-only storage mounts.
- **Migrations:** Add forward-only SQL migrations in `apps/api/drizzle/` numbered sequentially (`0004_...sql`) and keep Drizzle schema definitions in `apps/api/src/db/schema.ts` in lockstep.
- **Background jobs:** Enqueue via the PostgreSQL `jobs` table (`FOR UPDATE SKIP LOCKED` + `NOTIFY enmesh_jobs`) and push status changes to connected clients via SSE.

---

## 3. Rust Geometry Worker (`workers/geometry-rs`)

- **Edition & warnings:** Target Rust 2021 and keep `cargo test` and `cargo build` completely warning-free.
- **Defensive parsing:** Treat all user-supplied meshes and archive entries as untrusted input—guard against zip bombs, path traversal (`..`), malformed headers, and NaN/Inf vertices.
- **Testing:** Add focused unit tests in `workers/geometry-rs/src/tests.rs` whenever adding a parser, bounding-box calculation, archive handler, or hash stage.

---

## 4. Visual Design & Brand System

Enmesh aims for the precision and restraint of a machined industrial workshop tool—high density without visual noise.

### Surface & Accent Palette
| Role | Hex | Usage |
| :--- | :--- | :--- |
| Canvas | `#0e1014` | Primary app and marketing page background |
| Elevated Surface | `#14171f` / `#151922` | Cards, drawers, modals, sidebar |
| Hairline Border | `#222732` / `#262c39` | Crisp 1px structural dividers |
| Primary Text | `#edf0f5` | Headings, active labels |
| Muted Text | `#9aa5b8` / `#7f899c` | Metadata, secondary labels, timestamps |
| Enmesh / Hub Accent | `#14b8a6` (`#5eead4` highlight) | Primary actions, active focus, Enmesh Hub |
| Capture Accent | `#f59e0b` (`#fde68a` highlight) | Enmesh Capture extension identity |
| Studio Accent | `#38bdf8` (`#bae6fd` highlight) | Enmesh Studio CAD identity |

### Typography
- **UI & Headings:** `Plus Jakarta Sans` (clean geometric legibility at compact sizes).
- **Technical Data:** `JetBrains Mono` with `tabular-nums` for dimensions (`mm`/`in`), triangle counts, weights, print times, hashes, and API keys.

### Component Brand Family
All suite marks live in `docs/assets/logos/` and share the same `64×64` machined dark squircle (`rx="15"`), hexagonal precision geometry, and luminous vertex nodes:
- **Enmesh** (`enmesh.svg`) — Teal woven tessellated hex mesh (umbrella org & `enmesh.app`).
- **Enmesh Hub** (`enmesh-hub.svg`) — Teal hex with radiating spokes into a central hub core (`apps/web`).
- **Enmesh Capture** (`enmesh-capture.svg`) — Amber viewfinder brackets locking onto a 3D crystal (`apps/extension`).
- **Enmesh Studio** (`enmesh-studio.svg`) — Sky-blue CAD wireframe with dashed back edges & parametric top sketch plane.

---

## 5. Voice, Copy & Documentation

- **Speak to makers, not infrastructure checklists:** Lead with tangible workflows (finding parts fast, peeking inside ZIP packs, tracking who holds commercial print rights) rather than deployment internals.
- **Be precise about rights:** Use clear terms (`Owned`, `Commercial License Held`, `Personal Use Only`, `Third-Party Exclusive`, `Unverified`) rather than ambiguous shorthand like "Can Sell Prints".
- **Be accurate about third-party tools:** Refer to external slicers and workshop tools (OrcaSlicer, Bambu Studio, PrusaSlicer, Cura, Printbuddy, Spoolman) as supported third-party integrations—never as official partners.
- **Use Conventional Commits:** Follow [CONTRIBUTING.md](../CONTRIBUTING.md#conventional-commits) for every commit and PR title.
