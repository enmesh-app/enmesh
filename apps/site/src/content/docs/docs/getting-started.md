---
title: Quick Start (Docker Compose)
description: Deploy the 3-container Enmesh self-hosted stack with zero Redis in under two minutes.
---

Enmesh ships as a **3-container Docker Compose stack** (`app`, `geometry-worker`, and `postgres` with `pgvector/pgvector:pg17`). In self-hosted mode, the `app` container serves both the Hono API and the compiled React SPA from a single port.

## 1. Clone & configure

```bash
git clone https://github.com/enmesh-app/enmesh.git
cd enmesh
cp .env.example .env
```

Edit `.env` to set:

- `BETTER_AUTH_SECRET` — generate a random 32-byte hex secret (`openssl rand -hex 32`).
- `ENMESH_HOST_LIBRARY_DIR` — optional path on your host or NAS containing existing 3D models (mounted read-only at `/library:ro`).

## 2. Start the stack

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

Verify the stack is healthy:

```bash
curl -s http://localhost:3000/api/v1/health
```

Expected response:

```json
{"status":"ok","service":"enmesh-api","version":"0.1.0","database":"connected"}
```

## 3. Complete the First-Run Setup Wizard

Open **http://localhost:3000** in your browser:

1. Create your **Instance Admin** account and initial workshop workspace.
2. Enmesh automatically provisions a writable **Managed Inbox** for web uploads and browser captures.
3. Optionally toggle **Attach a Read-Only Local / NAS Library** and enter `/library` to kick off your first non-destructive scan via the Rust geometry worker.

## Reverse-Proxy SSO (Authentik, Authelia, Cloudflare Access)

To delegate login to an identity-aware reverse proxy, set these variables in `.env`:

```bash
TRUSTED_PROXY_HEADERS=true
TRUSTED_PROXY_USER_HEADER=Remote-Email
TRUSTED_PROXY_NAME_HEADER=Remote-Name
TRUSTED_PROXY_SECRET=your-shared-proxy-secret
```

Pass `X-Enmesh-Proxy-Secret` from your reverse proxy so direct requests cannot spoof user headers.
