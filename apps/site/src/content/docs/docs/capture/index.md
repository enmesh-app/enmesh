---
title: Enmesh Capture
description: Manifest V3 browser extension for capturing 3D models, creator attributions, and Patreon or Tribes packs into Enmesh Hub.
---

Enmesh Capture is the browser extension in the Enmesh Suite. The scaffold lives at [apps/extension](https://github.com/enmesh-app/enmesh/tree/main/apps/extension), and full release ships in Milestone 3.

## Planned Features

- One-click model capture: Upload `STL`, `3MF`, `OBJ`, `ZIP` packs, cover photos, descriptions, and source links directly into your Enmesh Hub Managed Inbox.
- Attribution and rights preservation: Save the creator profile, source URL, and initial usage rights (`usageRights`, `rightsHolder`, `licenseSpdx`) during download.
- Browser-session downloads: Fetch Patreon, Tribes, MyMiniFactory, Printables, MakerWorld, Thingiverse, Cults3D, Thangs, and GitHub Releases inside your browser so logins stay off the Hub server.
- Scoped API tokens: Connect to any self-hosted Enmesh Hub workspace using revocable `enm_...` API keys with upload-only permissions.

## Status

See the [Public Roadmap](/docs/roadmap/) for Milestone 3 progress and the [Hub Integrations](/docs/integrations/) page for the API token model.
