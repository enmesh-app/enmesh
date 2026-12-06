## Summary

<!-- Briefly describe what this PR changes and why. -->

## Related Issues

<!-- e.g., Closes #123 -->

## Checklist

- [ ] PR title follows [Conventional Commits](CONTRIBUTING.md#conventional-commits) (e.g., `feat(web): ...`, `fix(worker): ...`)
- [ ] Changes follow [docs/style-guide.md](docs/style-guide.md) and [AGENTS.md](AGENTS.md)
- [ ] Verified locally:
  - [ ] `pnpm typecheck`
  - [ ] `pnpm test`
  - [ ] `pnpm build` / `pnpm build:site` (as applicable)
  - [ ] `pnpm test:worker` (if Rust worker changed)
- [ ] No secrets, `.env` files, or unintended build artifacts are included

## AI-Assisted Contribution Disclosure

<!-- See CONTRIBUTING.md#ai-assisted-contributions-policy -->
- [ ] No significant AI assistance used
- [ ] AI-assisted (please list tools used and confirm you reviewed and locally verified all generated code):
  - Tools: <!-- e.g., Claude Code, Antigravity, Codex, Copilot -->
  - Verification notes: <!-- What you personally reviewed and tested -->
