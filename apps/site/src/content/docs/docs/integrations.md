---
title: Printer, Inventory, Printbuddy, and Studio Integrations
description: Connect Hub to Studio and Printbuddy. Read printer status and import Spoolman inventory.
---

Configure external connections under `Settings` -> `Integrations` and issue scoped `enm_...` API keys under `Settings` -> `API Keys`. Every outbound probe sets `redirect: "manual"` so API keys never forward to another host.

## 1. Enmesh Studio to Enmesh Hub

Hub accepts [CAD bundles](https://github.com/enmesh-app/enmesh/issues/33) at `POST /api/v1/ingest/revisions`.
A revision can include `model.sc`, `model.step`, `model.stl`, `program.json`, measurements, inspection results, and G-code.
Use `Idempotency-Key: enmesh-rev:{project_id}:{revision_id}` to prevent duplicate uploads.

Hub also supports the [Manyfold v0 API](https://github.com/enmesh-app/enmesh/issues/34).
Studio uses the `/upload` and `/models` routes with a key that includes the `upload` and `write` scopes.

## 2. Desktop Slicer Handoffs

In Hub, choose Default desktop slicer in Settings.
To switch for one file, use the arrow beside the slicer name.
For [3MF projects](/docs/print-queue/#move-a-3mf-project-between-slicers), review the copy before you open it.
Your system needs an application that accepts the link.
If the application does not open, select Download and import the file manually.

[Compare desktop links, local slicing and file exchange](/docs/print-queue/#slicer-compatibility).

Desktop slicers fetch files outside your browser session. Enmesh Hub mints single-use 5-minute download tokens (`POST /api/v1/files/:id/slicer-token`, [issue #35](https://github.com/enmesh-app/enmesh/issues/35)) and serves `GET /api/v1/files/:id/dl/:token/:filename`. Bambu Studio and OrcaSlicer handoffs can request `?format=3mf` to wrap `.stl` meshes into `.3mf` on the fly without touching disk.

## 3. Enmesh Hub to Printbuddy (Push Handoff)

The Hub push handoff (`POST /api/v1/files/:id/handoff/printbuddy`, [issue #36](https://github.com/enmesh-app/enmesh/issues/36)) uses the safety state machine from Enmesh Studio (`workbench/printbuddy.py`):

- Origin and redirect safety: Accepts only `https://` origins (or `127.0.0.1` and `localhost` loopback) with HTTP redirects disabled.
- Timeout reconciliation: Before re-uploading after 5xx or network timeout, retries query `/api/v1/library/files?folder_id=...` and compare bytes.
- Readback match: Downloads `GET /api/v1/library/files/{id}/download` and checks exact byte length and SHA-256 before reporting success.
- Queue and viewer links: Optionally calls `POST /api/v1/library/files/add-to-queue` for `.gcode`, `.gcode.3mf`, or `.bgcode` files and links to `{public_origin}/gcode-viewer?library_file={id}`.

## 4. Printbuddy to Enmesh Hub (Browse and Print History)

For authenticated requests, send a workspace key in the `X-API-Key` or `Authorization: Bearer` header.

| Endpoint | Purpose |
| :--- | :--- |
| `GET /api/v1/health` | Service and database health probe |
| `GET /api/v1/auth/me` | Return API key identity and workspace |
| `GET /api/v1/model-sets` | Browse and search Model Sets |
| `GET /api/v1/model-sets/:id` | Inspect Model Set files, tags, and rights |
| `GET /api/v1/files/:id/download` | Stream model bytes or single archive members |
| `POST /api/v1/model-sets/:id/prints` | Report completed, failed, or canceled print runs |

To report print runs, use a workspace key with the `prints:write` or `write` scope. Hub includes these runs in the file and Model Set print history.

Use [Print Queue](/docs/print-queue/) to plan batches and export checklists. To save a PDF, open the checklist in the browser print dialog and select Save as PDF.

## 5. Enmesh Hub MCP tools

Model Context Protocol (MCP) lets an external tool read your catalog. Set the MCP client to use Streamable HTTP at `/api/v1/mcp` on the Hub address. Use the hostname from `APP_ORIGIN` or a loopback address.

Create a workspace key with the `read` scope under `Settings` → `API Keys`. Send it in the `Authorization: Bearer` or `X-API-Key` header. The key limits requests to its workspace.

- Use `search_models` to find visible files or Model Sets. File searches accept catalog filters.
- Use `get_model_details` with an ID and kind from search. It returns geometry, plate, and rights metadata for a file. For a Model Set, it returns rights and a page of visible members.
- Use `list_creators` to find creator names and website links. Use `query` to search by name.
- Use `list_collections` to find manual and smart collections. Use `query` to search by name.
- Use `get_print_queue_status` to read queue items, quantities, and counts by status. The `status` filter limits the items. The counts cover the workspace queue.

Pass `nextOffset` as `offset` to read the next page. A `null` value marks the last page.

The tools work while workspace AI is off.

## 6. Read Moonraker status in Print Queue

A workspace owner or administrator can connect a Klipper printer through Moonraker.
Hub keeps printer connections off by default.
Everyone in the workspace can see the printer status, active filename, and progress.
Hub reads status every 15 seconds while the Print Queue tab is visible.
Status reads do not send print commands or change queue items. See section 9 for optional direct printing.
You can still use the manual queue and Printbuddy without a connection.

### Approve a printer on the Hub server

1. Open Print Queue and select Connect printer.
2. Copy the workspace ID from the dialog.
3. Set `ENMESH_PRINTER_ORIGINS` on the Hub API server.
4. Replace the example ID and address with your own values.

```dotenv
ENMESH_PRINTER_ORIGINS=ba759108-e102-4d17-9732-805ab765f9c0=https://printer.lan
```

For each additional printer, append a comma and another `workspace-id=address` pair.
Use only the scheme, host, and optional port.
Hub accepts private IPv4 addresses in the 10.0.0.0/8, 172.16.0.0/12, and 192.168.0.0/16 ranges.
For HTTPS, Hub also accepts a hostname that resolves to a private IPv4 address.
The server must trust the TLS certificate.
Hub rejects redirects.

Use HTTPS to protect the key in transit.
On a trusted private network, you can use an address such as `http://192.168.1.42:7125`.
HTTP sends the key in plain text.

If Moonraker requires a key, set a private `BETTER_AUTH_SECRET` of at least 32 bytes before you save the key.
Hub uses this secret to encrypt credentials.
Keep the same secret across restarts.

Restart the Hub API with the new environment.
For Docker Compose, recreate the `app` service.

### Connect the printer

1. Reload Print Queue and select Connect printer.
2. Enter a name and select an approved address.
3. If Moonraker requires an API key, enter it.
4. Select Connect printer.

To replace a key, disconnect the printer and connect it again.
Disconnect removes the saved key from Hub.
It leaves the printer and queue unchanged.

### Test coverage

Automated tests use a simulated Moonraker server.
The browser test covers the status refresh, rejected keys, and manual batches.
These tests do not establish compatibility with a physical printer.

## 7. Read PrusaLink and Bambu LAN status

Both adapters follow the same workspace rules as Moonraker.
Set a private `BETTER_AUTH_SECRET` on the Hub server before you save credentials.
Only workspace owners and administrators can manage connections.

### PrusaLink

1. Add the printer address to `ENMESH_PRINTER_ORIGINS` as described in section 6.
2. Restart the Hub API.
3. In Print Queue, select Connect printer.
4. Select PrusaLink and enter a printer name.
5. Select the approved address.
6. For HTTP Digest authentication, enter the PrusaLink username and password.
7. For API key authentication, leave the username blank and enter the key instead.
8. Select Connect printer.

Hub reads the printer state and job progress from `/api/v1/status`.
If the active filename is absent, Hub requests `/api/v1/job`.

### Bambu LAN

Hub uses MQTT over TLS on port 8883.
Hub trusts only the public certificate for the selected printer.
Get that certificate from a trusted source. Never use a private key.

1. Save the printer certificate as `printer.pem` on a computer with OpenSSL.
2. Convert the certificate to one line of Base64 text.

```sh
openssl x509 -in printer.pem -outform DER | openssl base64 -A
```

3. On the Hub server, set `ENMESH_BAMBU_ORIGINS`.
4. Replace the example workspace ID and private IPv4 address.
5. Replace `CERTIFICATE` with the complete output from step 2.

```dotenv
ENMESH_BAMBU_ORIGINS=ba759108-e102-4d17-9732-805ab765f9c0=mqtts://192.168.1.43:8883#CERTIFICATE
```

6. Restart the Hub API.
7. In Print Queue, select Connect printer.
8. Select Bambu LAN and enter a printer name.
9. Select the approved address.
10. Enter the printer serial number and LAN access code.
11. Select Connect printer.

If the certificate changes, Hub blocks the connection before it sends the access code.
Make sure that the new certificate belongs to the printer before you replace the saved certificate.
Hub requests a status report with `pushall`. It sends no print commands.

## 8. Import active spools from Spoolman

Only a workspace owner or administrator can start a sync. Hub does not import spools automatically.
Hub never writes to Spoolman.
The Filament Library also works without Spoolman.

1. On the Hub server, set `ENMESH_SPOOLMAN_ORIGINS` with the workspace ID and Spoolman address.
2. Use the same network rules as in section 6.

```dotenv
ENMESH_SPOOLMAN_ORIGINS=ba759108-e102-4d17-9732-805ab765f9c0=http://192.168.1.44:7912
```

3. Restart the Hub API.
4. In the Filament Library, select Connect Spoolman.
5. Enter a connection name and select the approved address.
6. If the server requires an API key, enter it.
7. Select Connect Spoolman.
8. Select Sync now.

Hub updates imported spools by server address and spool ID.
It keeps manual entries and existing assignments.
If a spool disappears, Hub marks it as missing and clears its last weight.
If a page fails or the inventory exceeds 5,000 spools, Hub keeps the previous inventory.
To change imported data, edit it in Spoolman and sync again.
Disconnect removes the saved credentials and leaves the imported spools in Hub.

### Test coverage

Tests use simulated PrusaLink, Bambu LAN, and Spoolman services.
They cover authentication, job progress, certificate mismatches, and incomplete imports.
These tests do not establish compatibility with physical printers or a live Spoolman installation.

## 9. Start a print from Print Queue

Direct printing starts off. It supports Moonraker and PrusaLink.
Bambu LAN only reports status.
Manual queue changes and Printbuddy handoffs never start a direct print.

### Allow a printer

1. On the Hub server, open the environment file.
2. Find the printer in `ENMESH_PRINTER_ORIGINS`.
3. Copy its workspace ID and address into `ENMESH_DISPATCH_ORIGINS`.

```dotenv
ENMESH_PRINTER_ORIGINS=ba759108-e102-4d17-9732-805ab765f9c0=https://printer.lan
ENMESH_DISPATCH_ORIGINS=ba759108-e102-4d17-9732-805ab765f9c0=https://printer.lan
```

4. Restart the Hub API. For Docker Compose, recreate the `app` service.
5. In Print Queue, make sure that the printer shows Direct printing enabled.

Both lists must contain the same workspace and address.
To disable direct printing, remove the pair from `ENMESH_DISPATCH_ORIGINS` and restart the API.
This change does not stop a running print.

Only a signed-in workspace owner or administrator can start a print or resolve a request.
Hub API keys cannot perform either action.
Use HTTPS or a trusted private network. HTTP exposes the file and credentials in transit.

### Start one job

Use a standalone text `.gcode` file of up to 64 MiB with a SHA-256 digest in the catalog.
Hub does not slice models or select a file from a Model Set.
PrusaLink needs one writable USB or local volume.

1. Inspect the G-code and make sure that it matches the printer and material.
2. Clear the build plate.
3. Add the file to Print Queue with a quantity of one.
4. Select Print now.
5. Select the printer and review the address and file.
6. To start the physical print, select Start print.

Hub compares the file contents with the catalog digest.
It uploads the file under a unique name and requests a start only after another printer status read.
The printer can heat up and move immediately.
Hub moves the item to Printing after the printer accepts the start.
Mark printing and drag operations only change the queue.
To release the printer in Hub after the job ends, mark the item done or failed.

### Resolve a lost response

If the printer does not acknowledge a start, Hub keeps the request open.
Hub never retries the start automatically.
After a Hub interruption, recovery can take two minutes.

1. Inspect the printer and its job history.
2. Select Resolve request.
3. If the printer started the job, select Print started.
4. If the printer did not start the job, select Did not start.

Neither answer sends a printer command.
If you cannot determine the outcome, leave the request open.

### Test coverage

Tests use simulated Moonraker and PrusaLink servers.
They cover duplicate requests, unavailable printers, file changes, and lost responses.
No physical printer participated.
