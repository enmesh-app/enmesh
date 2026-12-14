---
title: Quick Start (Docker Compose)
description: Run Enmesh Hub with Docker Compose and connect your first model library.
---

Install Git and Docker with the Compose plugin on the computer that will run Hub.
You can connect an existing folder or start with an empty library and upload models later.

## 1. Clone and Set Up Environment

```bash
git clone https://github.com/enmesh-app/enmesh.git
cd enmesh
cp .env.example .env
```

Edit `.env` to set these variables:

- `BETTER_AUTH_SECRET`: Generate a random value with `openssl rand -hex 32`.
- `POSTGRES_PASSWORD`: Run the same command again for a separate database password.
- `ENMESH_HOST_LIBRARY_DIR`: Set an optional path on your host or NAS containing 3D models (mounted read-only at `/library:ro`).

## 2. Start the Containers

```bash
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
```

Compose starts Hub (`app`), the geometry worker (`geometry-worker`), and PostgreSQL 17 with pgvector (`postgres`).
Hub serves the web interface and API on port 3000.

Run this command to make sure that Hub can reach the database.

```bash
curl -s http://localhost:3000/api/v1/health
```

Look for `"status":"ok"` and `"database":"connected"` in the response.

## 3. Finish the Setup Wizard

Open `http://localhost:3000` in your browser:

1. Create your Instance Admin account and initial workshop workspace.
2. Enmesh creates a writable Managed Inbox for web uploads and browser captures.
3. To scan an existing folder, turn on Attach a Read-Only Local or NAS Library and enter `/library`.

If you use Printventory, [import your catalog](/docs/storage-and-archives/#import-from-printventory) after the first scan.

## Reverse-Proxy SSO (Authentik, Authelia, Cloudflare Access)

When an identity-aware proxy sits in front of Enmesh Hub, set these variables in `.env`:

```bash
TRUSTED_PROXY_HEADERS=true
TRUSTED_PROXY_USER_HEADER=Remote-Email
TRUSTED_PROXY_NAME_HEADER=Remote-Name
TRUSTED_PROXY_SECRET=your-shared-proxy-secret
```

Send `X-Enmesh-Proxy-Secret` from your reverse proxy so direct requests cannot spoof user headers.
