# Contributing to Enmesh

We welcome bug reports, code improvements, and documentation updates for Enmesh.

## Ways to Contribute

- Open a GitHub issue for bugs or new features. Include clear reproduction steps, expected results, actual results, and OS, Docker, Node, and Rust versions.
- Submit code and parser updates for `@enmesh/web`, `@enmesh/api`, `@enmesh/ui`, `@enmesh/shared`, `apps/extension`, and `workers/geometry-rs`.
- Improve guides and architecture documents under `apps/site/src/content/docs/` and `docs/`.

If you plan a large architecture change or a new external integration, open an issue first so we can agree on scope and API boundaries.

## Development Setup

See [README.md](README.md#local-development) or the [Local Development docs](https://enmesh.app/docs/local-development/) for setup commands.

Before opening a pull request, run all suite tests locally:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm build:site
pnpm test:worker
```

### Optional live provider checks

CI uses fixtures. For a live test, build Hub and set `TEST_DATABASE_URL` to a local PostgreSQL test server with pgvector.
The database role needs permission to create a temporary database. At the end of the run, the test removes it.

Load only the selected provider key from your secret manager. Run one command at a time.
These calls can incur API charges.

```sh
# OPENAI_API_KEY
node apps/api/scripts/check-provider.mjs openai --live

# GEMINI_API_KEY
node apps/api/scripts/check-provider.mjs gemini --live
```

Each test checks a saved key with workspace AI off.
It then enables thumbnail captions and checks that Hub saves a caption for a synthetic block.
Gemini also indexes two sample files and runs one semantic query.
The limit is two provider requests for OpenAI and four for Gemini.
Keep credentials and private model data out of test reports.

## Conventional Commits

Enmesh requires [Conventional Commits 1.0.0](https://www.conventionalcommits.org/) on all commit messages and pull request titles. CI rejects non-conforming PR titles.

```text
<type>(<optional-scope>): <short imperative summary>

[optional body explaining why]

[optional footer(s), such as BREAKING CHANGE: ... or Closes #123]
```

### Allowed Types

| Type | When to use |
| :--- | :--- |
| `feat` | A new user feature |
| `fix` | A bug fix |
| `docs` | Documentation, README, or comment updates |
| `style` | CSS or formatting updates that keep behavior identical |
| `refactor` | Code changes with no bug fix or new feature |
| `perf` | Query, rendering, or worker speed improvements |
| `test` | Unit or integration test updates |
| `build` | Build system, dependency, Cargo, or Docker updates |
| `ci` | GitHub Actions workflows and automation |
| `chore` | Maintenance tasks and repository tooling |
| `revert` | Reverts to a prior commit |

Allowed scopes: `web`, `api`, `worker`, `ui`, `shared`, `site`, `extension`, `db`, `deploy`, `docs`, `ci`.

Examples:

- `feat(worker): add 7z archive directory listing and streaming`
- `fix(web): prevent Three.js canvas collapse inside detail drawer`
- `docs(site): clarify external integration boundaries`
- `ci(pages): restrict write permissions to deploy job`
- `feat(api)!: require workspace slug in v2 upload URLs`

Keep the subject line under 72 characters, lowercase after the colon, imperative mood, with no trailing period.

## AI-Assisted Contributions Policy

You can use AI coding tools (Claude Code, Codex, Antigravity, Cursor, Copilot) while staying accountable for every line.

1. Read and understand every changed file in your diff before opening a pull request.
2. Run the application and tests yourself instead of trusting an agent claim alone.
3. Disclose major AI assistance in the pull request template, naming the tools used and what you tested.
4. Keep pull requests focused on real problems. Unreviewed, noisy, or broken AI pull requests will be closed without review.
5. When using an AI agent in this repository, point it at [AGENTS.md](AGENTS.md) and [docs/style-guide.md](docs/style-guide.md) first.
6. Never paste proprietary code, external copyrighted material, secrets, API keys, `.env` files, or private user models into prompts or commits.
7. All contributions fall under the repository [MIT License](LICENSE).

## Style, Release, and Security Rules

Follow [docs/style-guide.md](docs/style-guide.md), [docs/release-process.md](docs/release-process.md), and [AGENTS.md](AGENTS.md):

- Never write to, rename, or add sidecar files inside `local_ro` mounts.
- Run every tenant-scoped query inside `withOrgTx` so PostgreSQL Row-Level Security (`org_id`) isolates workspaces.
- Use `@enmesh/ui` Radix components instead of raw `<select>` elements or unstyled dialogs.
- Keep each pull request scoped to one clear change with matching tests.
- Report security issues privately under [SECURITY.md](SECURITY.md).
