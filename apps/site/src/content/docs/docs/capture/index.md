---
title: Enmesh Capture
description: Install the browser extension and save a model or archive to Enmesh Hub.
---

Capture saves a model or archive to the Managed Inbox in a Hub workspace.
It creates a Model Set with the source and the details you supply.

## Install the extension

Start with a [Hub workspace](/docs/getting-started/) and a local copy of the [Enmesh repository](https://github.com/enmesh-app/enmesh).
Install Node.js 22 or later and pnpm 12.
From the repository root, run these commands.

```sh
pnpm install --frozen-lockfile
pnpm build
```

For Chrome, Edge, or Brave, open the extensions page and enable developer mode.
Choose Load unpacked.
Select `apps/extension/dist/chromium`.

For Firefox, open `about:debugging#/runtime/this-firefox`.
Select Load Temporary Add-on.
Choose `apps/extension/dist/firefox/manifest.json`.
When you restart Firefox, it removes temporary add-ons.

## Connect to Hub

1. In Hub, open Settings and select API Keys.
2. Create an Enmesh Capture key for your workspace.
3. Open a model page in your browser.
4. Select the Capture toolbar icon.
5. Enter the Hub address and key.
6. Grant the extension access to Hub.

Each key connects to one workspace.
Repeat these steps for each workspace you use.

## Save a model

1. Choose a download link or a local file.
2. If the browser requests access to the source site, review the request.
3. Under Source and rights, review the title, creator, cover, and license.
4. Select Capture model.
5. Keep the tab open until Hub reports success.

The model or archive limit is 64 MiB.
The cover limit is 8 MiB.
For a members-only download, sign in to the source site in the same browser.
If the page hides its file link, download the model yourself and select the local file in Capture.

A membership label alone does not establish commercial rights.
Review the [license terms](/docs/rights-and-licensing/) before you record commercial use.

## Optional metadata suggestions

Capture can read page details without AI.
Follow the [server setup guide](https://github.com/enmesh-app/enmesh/tree/main/apps/extension#enable-jev-suggestions) to enable Jev suggestions.
When you request suggestions, Hub sends candidate titles, creator names, and their locations on the page to TypeSafe.
