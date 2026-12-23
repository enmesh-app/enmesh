# Security Policy

## Supported Versions

During pre-1.0 development (`0.x`), we apply security fixes to the latest minor release on `main`. After `1.0.0`, the latest minor release line receives security updates.

| Version | Supported |
| :--- | :---: |
| Latest `0.x` (`main`) | Yes |
| Older `0.x` releases | No |

## Reporting a Vulnerability

Never report security issues in public GitHub issues or discussions.

Use one of these private reporting methods:

1. Open the repository Security tab, choose Advisories, and click Report a vulnerability.
2. Send an email to `contact@enmesh.app` with `[SECURITY]` in the subject line.

Include these details in your report:

- Description and impact, such as RLS bypass, archive traversal, `local_ro` write escape, auth bypass, or XSS.
- Minimal steps to reproduce or a proof-of-concept payload.
- Affected commit SHA, release tag, or container image digest.

## Response Targets

- Initial reply: within 3 business days.
- Triage and severity rating: within 7 calendar days.
- Fix release: target 14 to 30 days by severity, with reporter credit unless anonymity is requested.

Maintainers can follow the [security release guide](docs/security-release.md) to coordinate a fix and notify users.

## Official Release Images

Release images on GitHub Container Registry (`ghcr.io/enmesh-app/enmesh-app` and `ghcr.io/enmesh-app/enmesh-geometry-worker`) include SLSA provenance attestations signed with GitHub OIDC.

Run these commands to inspect provenance before deployment:

```bash
gh attestation verify oci://ghcr.io/enmesh-app/enmesh-app:0.1.2 --repo enmesh-app/enmesh
gh attestation verify oci://ghcr.io/enmesh-app/enmesh-geometry-worker:0.1.2 --repo enmesh-app/enmesh
```
