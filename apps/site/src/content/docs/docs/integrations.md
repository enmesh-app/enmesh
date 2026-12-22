---
title: Connect printers, inventory, and applications
description: Connect Hub to Studio and Printbuddy. Read printer status and import spools from FilaMan or Spoolman.
---

In Settings, open Integrations to connect a service.
To give an application access to Hub, open API Keys and select the permissions it needs.
Hub does not follow redirects during connection tests, so credentials stay on the host you choose.

## Workshop event feeds and webhooks

Open **Workshop → Connections** as an owner or admin.
Choose an event type, name the connection, and choose **Create read key**.
Hub shows the key once. Save it in your home automation system's secret store.
Each key reads only bed cooled reminders or only low stock tasks from its workspace.
The key cannot read printer controls or change a queue card.
Use **Revoke** beside the connection to stop it.

A home dashboard, Home Assistant script, or other local service can request the feed with its key.
For example, set the key in your local environment and make this request from the service.
Replace the Hub address with your own.

```sh
curl -fsS -H "Authorization: Bearer $ENMESH_WORKSHOP_EVENT_KEY" \
  "https://your-hub.example/api/v1/workshop-events?after=0"
```

The response contains up to 100 events and an `after` value.
Store that value after your service handles the page, then use it on the next request.
If your service stops, use its saved `after` value when it starts again.
Event IDs are decimal strings. Keep them as strings.
Polling the same value returns the same events. Revoke the key in Hub to stop access.
The feed contains the event kind, target ID, target name and time.
It does not start a printer.

For outgoing webhooks, the Hub operator must first set up the HTTPS alert relay.
Then an owner or admin can turn on **Bed cooled** or **Low stock** under **Send a webhook**.
Hub sends each new open result to the operator's relay.
The JSON keeps the relay's `channel`, `recipient`, `title`, `body`, and `url` fields.
It also adds `topic: "workshop"`, the workspace ID, and an `event` with its ID, kind, target ID, target name and time.
The recipient is the account email of the person who enabled the webhook.
The relay chooses where to forward it. Hub does not accept a destination URL from a rule.
Hub claims a result before sending so a timeout does not trigger a second physical action.
A failed or uncertain send can be lost. Use the event feed to recover missed notices.
Turning off the webhook or all rules blocks later claims.
A network request that has already started can finish after you turn it off.

The desktop slicer handoffs below remain available.
Assistant integrations use their existing Hub permissions.
Neither a subscription nor a rule grants printer access.

## Printer and inventory compatibility

Hub starts each printer in read-only mode.
Open **Print Queue → Controls and history** on a printer to see the controls for your role.

| Connection | Monitor | Upload only | Upload and start | Pause | Resume | Cancel |
| --- | --- | --- | --- | --- | --- | --- |
| Moonraker | Yes | Optional | Optional | No | No | No |
| PrusaLink | Yes | Optional | Optional | By job ID | By job ID | By job ID |
| Bambu LAN | Yes | No | No | No | No | No |
| OctoPrint | Yes | No | No | No | No | No |

Use the printer controls for object exclusion, filament changes, and bed checks.
Hub cannot set temperatures, fans, lights, or power. It cannot move axes, extrude, level the bed, or run macros.
A queue change or an alert never sends a command.

Automated tests use simulated Moonraker, PrusaLink, Bambu LAN, OctoPrint, and Spoolman services.
These tests do not establish compatibility with a specific printer or a live Spoolman installation.
After you connect a printer, compare its status in Hub with the display on the printer.

## 1. Enmesh Studio to Enmesh Hub

### Switch apps

In [versions with the suite switcher](https://github.com/enmesh-app/enmesh/issues/220), select **Studio** in the Hub header or **Hub** in the Studio header.
The other app opens in a new tab. If prompted, sign in there.
Your first tab stays open with your draft. Switching apps does not save a revision or transfer a file.

If you run both apps, set `ENMESH_STUDIO_URL` in Hub and `STUDIO_ENMESH_HUB_PUBLIC_ORIGIN` in Studio.
Use each app’s browser address, such as `https://studio.example.org` and `https://hub.example.org`.
Include any custom port. Omit paths, trailing slashes, query strings and credentials.
On the same computer, you can use HTTP on localhost. Restart both apps.
Navigation needs no API key.

### Receive a slice review

To link a review, you need write access to a named build with a printed part.
In Studio, open a slice of a saved revision. Read the findings and choose an outcome.
Select **Send review to Hub** and keep Studio open.

1. In the new Hub tab, sign in and choose the workspace, project, named build and part.
2. Select **Compare review** within five minutes. Hub receives review details, including the source and slice hashes.
   The model and G-code stay in Studio.
3. Compare the current and incoming reviews. Use **Open this revision in Studio** to inspect the source.
   For an external slice, a maker linked the file by hand. Check the part, material and printer.
4. Select **Accept review** to open the build or **Decline** to leave it unchanged.
   Under **Studio reviews**, open **Review history** to see earlier reviews.

If the design or build changed, review the latest version and send it again.
If two parts share a name, give them distinct names first.
If the save result is unclear, select **Retry**. Hub keeps one copy of the review.
Linking a review leaves stock and progress unchanged. It never approves, queues or starts a print.

The review uses the same [browser addresses](#switch-apps).
The review uses your Hub sign-in and needs no API key or AI service.
If the sites cannot connect, [export and import the review file](/docs/studio/design-workspace/#record-a-slice-review-in-hub).

### Upload a design revision

Hub accepts [revisions from Studio](/docs/studio/integrations/) at `POST /api/v1/ingest/revisions`.
A revision can include `model.sc`, `model.step`, `model.stl`, `program.json`, measurements, inspection results, and G-code.
Use `Idempotency-Key: enmesh-rev:{project_id}:{revision_id}` to prevent duplicate uploads.

Hub also supports the Manyfold v0 API.
For the `/upload` and `/models` routes, select **Write & Upload**. This grants the `write` and `upload` scopes.

## 2. Desktop Slicer Handoffs

In Hub, choose Default desktop slicer in Settings.
To switch for one file, use the arrow beside the slicer name.
For [3MF projects](/docs/print-queue/#move-a-3mf-project-between-slicers), review the copy before you open it.
Your system needs an application that accepts the link.
If the application does not open, select Download and import the file manually.

[Compare desktop links, local slicing and file exchange](/docs/print-queue/#slicer-compatibility).

Desktop slicers download files outside your browser session.
Hub creates a single-use link that expires after five minutes.
For a custom integration, request a token with `POST /api/v1/files/:id/slicer-token`.
Download the file with `GET /api/v1/files/:id/dl/:token/:filename`.
For Bambu Studio or OrcaSlicer, append `?format=3mf` to wrap an STL mesh in a 3MF file.

## 3. Send a file to Printbuddy

Send a file to the Printbuddy library with `POST /api/v1/files/:id/handoff/printbuddy`.
You can also add a G-code file to the queue or open it in the viewer.
Neither action starts a print.

Use HTTPS unless Printbuddy runs on `127.0.0.1` or `localhost`.
Hub rejects redirects.
After a timeout or server error, Hub looks for the file in the destination folder to avoid a duplicate upload.
Hub downloads the stored file and compares its size and SHA-256 hash with the original before it reports success.

| Action | Printbuddy endpoint or link |
| --- | --- |
| Find an upload | `GET /api/v1/library/files?folder_id=...` |
| Compare the stored copy | `GET /api/v1/library/files/{id}/download` |
| Queue a `.gcode`, `.gcode.3mf`, or `.bgcode` file | `POST /api/v1/library/files/add-to-queue` |
| Review the file | `{public_origin}/gcode-viewer?library_file={id}` |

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

In **Settings → API Keys**, select **Read Only** for the `read` scope. Send it in the `Authorization: Bearer` or `X-API-Key` header. The key limits requests to its workspace.

- Use `search_models` to find visible files or Model Sets. File searches accept catalog filters.
- Use `get_model_details` with an ID and kind from search. It returns geometry, plate, and rights metadata for a file. For a Model Set, it returns rights and a page of visible members.
- Use `list_creators` to find creator names and website links. Use `query` to search by name.
- Use `list_collections` to find manual and smart collections. Use `query` to search by name.
- Use `get_print_queue_status` to read queue items, quantities, and counts by status. The `status` filter limits the items. The counts cover the workspace queue.

Pass `nextOffset` as `offset` to read the next page. A `null` value marks the last page.

The tools work while workspace AI is off.
To check which files changed, [compare two revisions with Codex CLI or Antigravity CLI](/docs/compare-revisions/).

## 6. Read Moonraker status in Print Queue

A workspace owner or administrator can connect a Klipper printer through Moonraker.
Hub keeps printer connections off by default.
Everyone in the workspace can see the printer status, active filename, and progress.
Print Queue checks status every 15 seconds while the tab is visible.
Hub also checks connected printers in the background, even after you close the browser.
Open [Workshop](/docs/print-queue/#find-your-place-in-the-workshop) to review readings and jobs.
Status reads do not send print commands or change queue items. See section 9 for optional direct printing.
You can still use the manual queue and Printbuddy without a connection.

### Set up workshop alerts and cameras

Hub records print events with no extra services.
After you close the browser during a print, you can still [review an alert in Workshop](/docs/print-queue/#check-an-alert).

- For runout alerts, set `ENMESH_FILAMENT_SENSORS` on the server. Use the exact sensor name from Klipper. A pause alone does not indicate runout.
- For a private camera, set `ENMESH_CAMERA_SOURCES` on the server. Use a snapshot address on your private network. Keep that address out of shared links.
- For browser push, configure Web Push keys. For email, messaging or webhooks, connect your own HTTPS relay. Each user chooses whether to receive alerts.

See the [server setup guide](https://github.com/enmesh-app/enmesh/blob/main/docs/workshop-alerts.md) for examples and limits.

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

Select **Test printer connection** to read the status without saving a key.
If the device rejects access, check its key or account. If Hub blocks the address, check the workspace list on the server.
If the device is offline, check power and the network from the Hub server.

### Keep a printer through a rebuild

Use **Edit connection** for a new address, key, name, or controller.
Enter the new details and identify the physical printer before you save.
Two printers of the same model need separate records.
A new connection turns off controls and camera access. Set them up again after you check the device.
**Disconnect** removes the saved credentials. Select **Reconnect** on the same card to keep the printer setup and jobs.
Hub leaves any interrupted job open for review.
For a temporary shutdown, mark the printer **Off** in Workshop.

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

### OctoPrint

1. Add the OctoPrint address to `ENMESH_PRINTER_ORIGINS` as described in section 6.
2. Open Print Queue and select **Connect printer**.
3. Select **OctoPrint**, enter a name, and choose the approved address.
4. Enter a key with permission to read the job. Select **Test printer connection**.
5. Compare the state with the printer. Select **Connect printer**.

Hub reads the current job through [OctoPrint's job API](https://docs.octoprint.org/en/main/api/job.html).
Hub does not use a filename as a job ID.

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

## Import active spools from FilaMan

Use the Filament Library to check how much filament you have before you plan a print.
Hub reads FilaMan through its [Spoolman API plugin](https://docu.filaman.app/Docs/En/16-Plugin-Spoolmanapi).

You do not need a separate Spoolman server or an API key.
The import works without AI, a printer or a scale.
We tested FilaMan 3.12.2 with plugin 1.2.12 and sample spools.

### Allow the Hub server

1. In FilaMan, open **Admin → Plugins → Browse Plugins**. Install and enable **Spoolman API**.
2. If you use the plugin's IP filter, allow the address that FilaMan sees for the Hub server.
3. In Hub, open **Filament Library → Connect FilaMan**. If the list has no addresses, copy the workspace ID.
4. Add the workspace ID and the private FilaMan address to `ENMESH_SPOOLMAN_ORIGINS` on the Hub server.
   Use the network rules in section 6. Omit the path and trailing slash.
   If you already have an entry, append a comma and the new `workspace-id=address` pair.

```dotenv
ENMESH_SPOOLMAN_ORIGINS=ba759108-e102-4d17-9732-805ab765f9c0=http://192.168.1.45:8000
```

5. Restart the Hub API with the new setting. For Docker Compose, recreate the `app` service.

### Test and sync

1. As a workspace owner or administrator, reload the Filament Library and select **Connect FilaMan**.
2. Enter a name and select the approved address.
3. Select **Test connection**. Hub reads `/spoolman/api/v1/spool` and shows the active spool count without saving anything.
4. Select **Connect FilaMan**, then **Sync now**. Check the last sync time and compare a spool number and weight with FilaMan.

Hub never writes to FilaMan. Edit spools in FilaMan and select **Sync now** to refresh Hub.
An unknown weight stays separate from zero grams.
Hub keeps manual entries and assignments. FilaMan and Spoolman can use the same spool number.

After a complete sync, Hub marks absent or archived spools as missing and clears their weight.
If a page fails, the total changes or the count exceeds 5,000, Hub keeps the previous inventory and sync time.
For access errors, check the plugin's IP filter. If Hub cannot read inventory, check the address and enable the plugin.

Disconnect leaves the spools and print history in Hub. You can still add spools by hand.
Reconnect to the same address to refresh the original records.

## 9. Start a print from Print Queue

Direct printing starts off. It supports Moonraker and PrusaLink.
Bambu LAN and OctoPrint only report status.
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
5. As the workspace owner, open **Controls and history** on the printer.
6. Open **Allow controls by role**. Choose each action for owners and administrators separately.
7. Select **Save controls**. Members and viewers can only read the status.

After an upgrade, previous connections also need these permissions.
Start requires permission to upload. Upload alone cannot start a print.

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
4. Select **Send to printer**. Check the printer address and file.
5. To transfer the file without starting, select **Upload file only** and then **Upload file**. The job stays in the queue.
6. To start the physical print, select **Upload and start print**. Check the bed again and select **Start print**.

Hub compares the file contents with the catalog digest.
It uploads the file under a unique name and requests a start only after another printer status read.
The printer can heat up and move immediately.
Hub moves the item to Printing after the printer accepts the start.
Mark printing and drag operations only change the queue.
To release the printer in Hub after the job ends, mark the item done or failed.

### Check a running job

On a PrusaLink printer, open **Controls and history** and select **Check current job**.
Check the printer name, file, state, and job ID before you select **Pause**, **Resume**, or **Cancel**.
Hub reads the job again before sending the command. If the job changes or the check expires, check again.
The [PrusaLink API](https://github.com/prusa3d/Prusa-Link-Web/blob/master/spec/openapi.yaml) accepts a job ID for each command.
[Moonraker](https://moonraker.readthedocs.io/en/stable/external_api/printer/) uses the current job for these commands. Use its own controls.

### Resolve a lost response

For an upload or job command, inspect the printer and select **Check current job**.
Compare the current job with the request. Only clear the request after you know what happened.
If a different job is active, wait until the printer is idle before you clear the earlier request.
Hub reads the printer again before it allows another command. It never repeats a command automatically.

If the printer does not acknowledge a start, Hub keeps the request open.
Hub never retries the start automatically.
After a Hub interruption, recovery can take two minutes.

1. Inspect the printer and its job history.
2. Select **Resolve request**, then **Check current job**.
3. Compare the job name and ID with the printer. If the job is running or paused, select **Print started**.
4. If you cancelled the job or the printer did not start it, select **Stopped or did not start**.

Neither answer sends a printer command.
Hub checks the unique upload name for new requests. For older requests, Hub checks that the job still matches the one you inspected.
If you cannot determine the outcome, leave the request open.
