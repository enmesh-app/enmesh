# Security Policy

## Supported Versions

During the pre-1.0 milestone phase (`0.x`), security fixes are applied to the latest minor release on `main`. Once `1.0.0` is released, the latest minor release line receives active security updates.

| Version | Supported |
| :--- | :---: |
| Latest `0.x` (`main`) | Yes |
| Older `0.x` releases | No |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues or discussions.**

Use one of the following private channels:

1. **GitHub Private Security Advisory (preferred):** Navigate to the repository **Security → Advisories → Report a vulnerability** to submit a confidential report.
2. **Email:** Send details to `contact@enmesh.app` with `[SECURITY]` in the subject line.

Please include:
- A clear description of the vulnerability and potential impact (e.g., RLS bypass, path traversal in archive VFS, `local_ro` write escape, auth bypass, XSS/CSRF).
- Minimal reproduction steps or proof-of-concept payload.
- Affected commit SHA, release tag, or Docker image digest.

## Response Targets

- **Initial acknowledgment:** Within 3 business days.
- **Triage & severity assessment:** Within 7 calendar days.
- **Remediation & coordinated disclosure:** Target fix release within 14–30 days depending on severity, crediting the reporter unless anonymity is requested.

## Verifying Official Release Images

Official container images published to GitHub Container Registry (`ghcr.io/enmesh-app/enmesh-app` and `ghcr.io/enmesh-app/enmesh-geometry-worker`) include SLSA build provenance attestations signed via GitHub OIDC. Verify any release image before deploying:

```bash
gh attestation verify oci://ghcr.io/enmesh-app/enmesh-app:v0.2.0 --repo enmesh-app/enmesh
gh attestation verify oci://ghcr.io/enmesh-app/enmesh-geometry-worker:v0.2.0 --repo enmesh-app/enmesh
```
