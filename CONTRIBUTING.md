# Contributing to Enmesh

Thank you for your interest in contributing to **Enmesh**. Whether you are fixing a bug, adding a 3D parser, refining the UI, or improving documentation, this guide explains how to work productively with the project.

---

## Ways to Contribute

- **Bug reports & feature requests:** Open a GitHub issue with clear reproduction steps, expected vs. actual behavior, and environment details (OS, Docker/Node/Rust versions, file format involved).
- **Code & parsers:** Improvements to `@enmesh/web`, `@enmesh/api`, `@enmesh/ui`, `@enmesh/shared`, `apps/extension`, or `workers/geometry-rs`.
- **Documentation & site:** Guides, architecture clarifications, and fixes in `apps/site/src/content/docs/` and `docs/`.

For larger architectural changes or new third-party integrations, open an issue or discussion first so we can align on scope and API boundaries before you invest significant time.

---

## Development Setup

See [README.md](README.md#local-development) or the [Local Development docs](https://enmesh.app/docs/local-development/) for prerequisites and startup commands.

Before opening a pull request, run the full verification suite locally:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm build:site
pnpm test:worker
```

---

## Conventional Commits

Enmesh uses **[Conventional Commits 1.0.0](https://www.conventionalcommits.org/)** for all commit messages and pull request titles (enforced automatically in CI on PR titles).

### Format

```text
<type>(<optional-scope>): <short imperative summary>

[optional body explaining why]

[optional footer(s), e.g., BREAKING CHANGE: ... or Closes #123]
```

### Allowed Types

| Type | When to use |
| :--- | :--- |
| `feat` | A new user-facing feature or capability |
| `fix` | A bug fix |
| `docs` | Documentation, README, site docs, or comments only |
| `style` | Visual/CSS polish or code formatting that does not change behavior |
| `refactor` | Code restructuring with neither a bug fix nor a new feature |
| `perf` | Performance improvements (e.g., query, rendering, or worker speedups) |
| `test` | Adding or updating unit/integration tests |
| `build` | Build system, dependencies, Cargo, or Docker changes |
| `ci` | GitHub Actions workflows and automation |
| `chore` | Maintenance tasks, repo metadata, tooling |
| `revert` | Reverting a previous commit |

### Common Scopes

`web`, `api`, `worker`, `ui`, `shared`, `site`, `extension`, `db`, `deploy`, `docs`, `ci`

### Examples

- `feat(worker): add 7z archive directory listing and streaming`
- `fix(web): prevent Three.js canvas collapse inside detail drawer`
- `docs(site): clarify third-party integration boundaries`
- `ci(pages): restrict write permissions to deploy job`
- `feat(api)!: require workspace slug in v2 upload URLs`

Keep the subject line under ~72 characters, lowercase after the colon, imperative mood, and with no trailing period.

---

## AI-Assisted Contributions Policy

We welcome thoughtful use of AI coding tools and agents (such as Claude Code, Codex, Antigravity, Cursor, Copilot, etc.) to accelerate development—provided contributors remain firmly in the driver's seat.

### 1. Human Accountability
You are responsible for every line of code, documentation, and test in your pull request—regardless of whether a human or an AI wrote the first draft. Before submitting:
- Read and understand every changed file in your diff.
- Verify the behavior yourself (run the app/tests, do not rely solely on an agent's claim that something works).
- Be prepared to explain design tradeoffs and respond to review feedback directly.

### 2. Transparent Disclosure
Disclose meaningful AI assistance in the pull request template (which tool(s) were used and which parts were AI-assisted vs. manually authored/verified). Small inline autocomplete suggestions do not require disclosure.

### 3. No Unreviewed "Drive-By" AI Pull Requests
Pull requests that appear bulk-generated without local verification, touch unrelated files, invent nonexistent APIs, or dump boilerplate comments/tests without solving the real issue will be closed without review. Quality and signal matter far more than volume.

### 4. Repository Guidelines for Agents
If you use a coding agent on this repository, point it at **[AGENTS.md](AGENTS.md)** and **[docs/style-guide.md](docs/style-guide.md)** first so it respects our architecture invariants (in-place read-only storage, PostgreSQL RLS, Radix UI primitives, Conventional Commits, and brand copy rules).

### 5. Licensing, Privacy & Intellectual Property
- Never paste proprietary, third-party copyrighted, or license-incompatible code into AI prompts or commits.
- Never commit secrets, API keys, `.env` files, or private user models.
- All contributions are licensed under the repository's [Apache License 2.0](LICENSE).

---

## Style & Architecture Standards

Please follow [docs/style-guide.md](docs/style-guide.md) and [AGENTS.md](AGENTS.md). Key highlights:
- **Never mutate `local_ro` libraries:** Read-only storage sources must never be written to, renamed, or littered with sidecar files.
- **Tenant isolation:** Every workspace-scoped database table must enforce PostgreSQL Row-Level Security (`org_id`).
- **UI consistency:** Use `@enmesh/ui` Radix primitives rather than raw native `<select>` or unstyled browser dialogs.
- **Focused PRs:** Keep each PR scoped to one logical change with tests covering new behavior or bug fixes.

---

## Reporting Security Issues

Please **do not** report security vulnerabilities in public GitHub issues. Use GitHub's private Security Advisory flow on the repository (**Security → Advisories → Report a vulnerability**) or contact `contact@enmesh.app` with reproduction details.
