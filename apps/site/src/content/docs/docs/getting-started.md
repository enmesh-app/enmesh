---
title: Quick Start (Docker Compose)
description: Run Enmesh Hub with Docker Compose and connect your first model library.
---

Run Hub on a Linux server with Docker Compose v2, OpenSSL and unzip.
Use a browser on Windows, macOS or Linux to manage your library.
You can run [Studio](/docs/studio/) separately. [Capture](/docs/capture/) runs in your browser.

## 1. Choose a release

Find a [Hub release](https://github.com/enmesh-app/enmesh/releases) with `Enmesh-Compose.zip` and `Enmesh-Compose.sha256`.
Download both files to a new folder on the server.
If your release has no bundle, [build Hub from source](#build-hub-from-source).

```sh
sha256sum -c Enmesh-Compose.sha256
unzip Enmesh-Compose.zip
sh setup.sh
```

Setup creates a private `.env` file with separate secrets for PostgreSQL and sign-in.
Setup preserves existing settings.
For a local or NAS folder, set `ENMESH_HOST_LIBRARY_DIR` in `.env` to its absolute path.
Hub and its worker mount that folder for reading only.
If the folder lives on another server, you can [sync its catalog](/docs/storage-and-archives/#sync-a-remote-nas-catalog).

## 2. Start Hub

```sh
docker compose up -d --wait
curl -fsS http://localhost:3000/api/v1/health
```

Look for `"status":"ok"` and `"database":"connected"`.
Hub listens on the server's loopback address. PostgreSQL stays on the private Compose network.
For a remote server, run this command on your computer. Replace `maker@server` with your SSH login.

```sh
ssh -N -L 3000:127.0.0.1:3000 maker@server
```

Keep the tunnel open. For a permanent HTTPS proxy, set `APP_ORIGIN` to the public Hub address in `.env`.
Finish the first account setup before you allow other users to connect.

## 3. Create your workspace

Open [Hub](http://localhost:3000/) in your browser.
Create the first admin account and workspace.
Hub sets up a Managed Inbox for uploads and browser captures.
If you mounted a folder, select **Attach a Read-Only Local or NAS Library** and enter `/library`.
You can [import a Printventory catalog](/docs/storage-and-archives/#import-from-printventory) after the first scan.

To add Studio, [set up the CAD tools](/docs/studio/) and run `docker compose --profile studio up -d --wait`.
Studio uses a separate volume. Capture only needs Hub.

## Upgrade or recover an installation

Keep your release files and a private copy of `.env`.
Follow the [backup and restore steps](https://github.com/enmesh-app/enmesh/blob/main/deploy/bundle/README.md) in the bundle before each upgrade.
Keep the same folder and Compose project name so Docker reuses your volumes.
For a rollback, restore into fresh volumes.

For an existing source install, run `docker compose ls` and record its project name.
Back up the database and both data folders. Keep your database credentials and sign-in secret.
Stop the old stack without deleting its volumes.
Copy your settings to the bundle and set `COMPOSE_PROJECT_NAME` in `.env` to the old project name.
Check the paths, proxy settings and `APP_ORIGIN` before you start the new stack.
Check that your original workspace, files and previews appear.

## Build Hub from source

Install Git, clone the repository and create a local settings file.

```sh
git clone https://github.com/enmesh-app/enmesh.git
cd enmesh
cp .env.example .env
```

Run `openssl rand -hex 32` twice. Use separate results for `BETTER_AUTH_SECRET` and `POSTGRES_PASSWORD`.
Set `ENMESH_HOST_LIBRARY_DIR` to an existing folder.
Use this development stack on a private host. It also publishes the database port.

```sh
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
```

## Reverse-Proxy SSO (Authentik, Authelia, Cloudflare Access)

When an identity-aware proxy sits in front of Enmesh Hub, set these variables in `.env`:

```bash
TRUSTED_PROXY_HEADERS=true
TRUSTED_PROXY_USER_HEADER=Remote-Email
TRUSTED_PROXY_NAME_HEADER=Remote-Name
TRUSTED_PROXY_SECRET=your-shared-proxy-secret
```

Send `X-Enmesh-Proxy-Secret` from your reverse proxy so direct requests cannot spoof user headers.
