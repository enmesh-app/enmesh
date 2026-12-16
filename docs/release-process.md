# Release and Integration Process

Enmesh uses Trunk-Based Development on `main`, Conventional Commits, Release Please automation, and signed multi-architecture container builds on GitHub Container Registry (GHCR).

## 1. Branching and Integration

- `main` is the single integration branch and must stay green and ready to release.
- Land all changes through short-lived branches (`feat/...`, `fix/...`, `docs/...`, `ci/...`) and squash-merge pull requests.
- Merge commits and rebase merges are disabled on `enmesh-app/enmesh`.
- Each squash merge uses the CI-approved Conventional Commit PR title as its commit subject on `main`.
- GitHub deletes head branches automatically after merge.

## 2. Branch and Tag Protection Rulesets

GitHub Repository Rulesets protect `main` and release tags. These rulesets are managed declaratively in `enmesh-app/infra`:

- Protect `main` branch: requires pull requests with one review, Code Owner approval on `.github/CODEOWNERS` paths, and linear history. Also requires `Conventional PR Title`, `TypeScript Typecheck, Test & Build`, and `Rust Geometry Worker Tests` checks.
- Maintainer bypass: repository administrators can bypass PR approval rules to merge verified PRs and Release Please PRs. External contributors always go through full PR review and CI.
- Protect release tags: blocks deletion and force updates on published `v*` tags.

## 3. Automated Versioning and Releases

Enmesh follows [Semantic Versioning 2.0.0](https://semver.org/) with pre-1.0 rules (`0.x.y`) until `1.0.0`.

| Commit Type on `main` | Pre-1.0 (`0.x.y`) Bump | Post-1.0 (`x.y.z`) Bump |
| :--- | :--- | :--- |
| `fix:` / `perf:` | Patch (`0.1.0` to `0.1.1`) | Patch (`1.0.0` to `1.0.1`) |
| `feat:` | Patch (`0.1.0` to `0.1.1`) | Minor (`1.0.0` to `1.1.0`) |
| `feat!:` / `BREAKING CHANGE:` | Minor (`0.1.0` to `0.2.0`) | Major (`1.0.0` to `2.0.0`) |

How `.github/workflows/release.yml` publishes a release:

1. On each push to `main`, Release Please uses `release-please-config.json` and `.release-please-manifest.json` to open or update the release PR. It updates `CHANGELOG.md`, the package manifests and `apps/extension/manifest.json`. It sets the workspace version in `Cargo.toml` and the `enmesh-geometry-worker` version in `Cargo.lock`.
2. When a maintainer merges the Release PR into `main`, Release Please creates Git tag `vX.Y.Z` and publishes the GitHub Release notes.
3. The workflow then builds fresh `linux/amd64` (on `ubuntu-latest`) and `linux/arm64` (on `ubuntu-24.04-arm`) container images with no shared cache.
4. `docker buildx imagetools create` merges both architectures into multi-arch manifests under `ghcr.io/enmesh-app/enmesh-app` and `ghcr.io/enmesh-app/enmesh-geometry-worker` tagged with `X.Y.Z`, `X.Y`, `X`, `latest`, and `sha-<commit>`.
5. `actions/attest-build-provenance@v4` attaches SLSA build provenance attestations to every published manifest digest via GitHub OIDC.

The worker tests and both image builds use `--locked` so a mismatch stops the release.
The lockfile rule selects the worker by name because dependency updates can move it.
Release Please v5 stores the TOML package name in `name.value`. The rule also accepts a plain `name` string.

## 4. Docs Site Publishing

`.github/workflows/pages.yml` builds and deploys `https://enmesh.app` and `https://enmesh.app/docs` from `apps/site/`.

- Pushes to `main` touching `apps/site/**` rebuild and deploy right away.
- Every four hours, a scheduled run hashes `enmesh-app/enmesh-studio` documentation and compares it against `https://enmesh.app/suite-docs.json`. If the hashes match, the workflow skips the build.

## 5. Hotfixes and Dependencies

- For urgent fixes, open a `fix(...)` PR with regression tests against `main`, merge after CI passes, and merge the generated Release PR.
- [`.github/dependabot.yml`](../.github/dependabot.yml) groups weekly updates on Mondays for pnpm packages, Cargo crates, Docker base images, and GitHub Actions with Conventional Commit prefixes.
