# Release & Integration Strategy

Enmesh follows **Trunk-Based Development** on `main` paired with **Conventional Commits**, **Release Please** automated versioning, and **SLSA-attested multi-arch container publishing** to GitHub Container Registry (GHCR).

---

## 1. Branching & Integration Model

- **`main` is the single integration branch** and must always remain green and releasable.
- All changes—features, bug fixes, docs, and dependency updates—land via **short-lived topic branches** (`feat/...`, `fix/...`, `docs/...`, `ci/...`) and **Squash & Merge** pull requests.
- **Linear history:** Merge commits and rebase merges are disabled on the repository. Every squash merge automatically uses the CI-validated **Conventional Commit PR title** as the commit subject on `main`.
- **Automatic branch cleanup:** Merged head branches are automatically deleted on merge.

---

## 2. Branch & Tag Protection Rulesets

Enmesh uses GitHub **Repository Rulesets** to protect `main` and published release tags:

### `main` Branch Ruleset (`Protect main branch`)
- **Require pull requests before merging** (`1` approving review, dismiss stale reviews on new pushes, require Code Owner review for protected files in `.github/CODEOWNERS`).
- **Require up-to-date status checks to pass before merging:**
  - `Conventional PR Title`
  - `TypeScript Typecheck, Test & Build`
  - `Rust Geometry Worker Tests`
- **Require linear history** (no merge commits).
- **Block force pushes and branch deletion.**
- **Maintainer bypass:** Repository Administrators have explicit ruleset bypass so solo maintainers can merge verified PRs and Release Please PRs without being blocked by self-approval restrictions, while external contributors always go through full PR + CI + review.

### Release Tag Ruleset (`Protect release tags`)
- Protects all `v*` tags against deletion and force-updates once published.

---

## 3. Versioning & Release Lifecycle (Release Please)

Enmesh follows **[Semantic Versioning 2.0.0](https://semver.org/)** with pre-1.0 conventions (`0.x.y`) until `1.0.0` GA:

| Commit Type on `main` | Pre-1.0 (`0.x.y`) Bump | Post-1.0 (`x.y.z`) Bump |
| :--- | :--- | :--- |
| `fix:` / `perf:` | Patch (`0.1.0` → `0.1.1`) | Patch (`1.0.0` → `1.0.1`) |
| `feat:` | Patch (`0.1.0` → `0.1.1`) | Minor (`1.0.0` → `1.1.0`) |
| `feat!:` / `BREAKING CHANGE:` | Minor (`0.1.0` → `0.2.0`) | Major (`1.0.0` → `2.0.0`) |

### Automated Release Flow (`.github/workflows/release.yml`)

1. As Conventional Commits land on `main`, **Release Please** (`release-please-config.json` + `.release-please-manifest.json`) automatically opens and updates a living **Release PR** (`chore(release): release X.Y.Z`) that:
   - Updates `CHANGELOG.md` grouped by Features, Bug Fixes, Performance, and Documentation.
   - Bumps `version` in lockstep across `package.json`, all workspace `apps/*/package.json` & `packages/*/package.json`, `apps/extension/manifest.json`, and `Cargo.toml`.
2. When maintainers are ready to cut a release, they review and **Squash & Merge** the Release PR into `main`.
3. Merging the Release PR triggers `.github/workflows/release.yml` automatically:
   - Creates the immutable Git tag `vX.Y.Z` and publishes the GitHub Release with generated release notes.
   - Builds fresh multi-arch (`linux/amd64`, `linux/arm64`) Docker images (with no shared build cache) and pushes them to GHCR:
     - `ghcr.io/enmesh-app/enmesh-app:vX.Y.Z` (`X.Y`, `X`, `latest`)
     - `ghcr.io/enmesh-app/enmesh-geometry-worker:vX.Y.Z` (`X.Y`, `X`, `latest`)
   - Signs and attaches **SLSA Build Provenance Attestations** (`actions/attest-build-provenance@v2`) to every published image digest via GitHub OIDC.
4. Changes to `apps/site/**` on `main` continuously publish `https://enmesh.app` and `https://enmesh.app/docs` via `.github/workflows/pages.yml`.

---

## 4. Hotfixes

Because `main` stays continuously deployable:
1. Open a `fix(...)` PR against `main` with regression tests.
2. Once CI passes and the PR is squash-merged into `main`, Release Please immediately opens or updates the patch Release PR.
3. Merge the Release PR to publish `vX.Y.(Z+1)` and fresh container images automatically.

---

## 5. Dependency Hygiene

[`.github/dependabot.yml`](../.github/dependabot.yml) schedules grouped weekly PRs on Mondays for pnpm packages, Rust crates, Docker base images, and GitHub Actions—each formatted with Conventional Commit prefixes (`chore(deps)`, `build(deps)`, `ci(deps)`) so they run through the same CI checks as human contributions.
