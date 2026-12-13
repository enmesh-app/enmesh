---
title: The Enmesh suite
description: How Hub, Capture, and Studio share models, revisions, and print jobs.
---

## Collect models in Hub

[Enmesh Hub](/docs/getting-started/) indexes models in local folders, network shares, and object storage.
Group files from different folders in a Model Set.
Keep the source model, photos, and [slice revisions](/docs/storage-and-archives/#save-a-slice-revision) together.

[Enmesh Capture](/docs/capture/) saves a model or archive from your browser to Hub.
Review the creator, source, and license before you save.
For a members-only page, use your signed-in browser to download the file.

## Design and slice in Studio

[Enmesh Studio](/docs/studio/) lets you [sketch a part](/docs/studio/design-workspace/) or open a SolidCraft or STEP file without a Hub connection.
Inspect each body and send one body or the whole plate to [your slicer](/docs/print-queue/#slicer-compatibility).
You can [save a revision to Hub](/docs/studio/integrations/) for later use.

## Plan a batch

Use [Print Queue](/docs/print-queue/) without a printer connection.
Add quantities, choose a batch, and export a checklist.
[Printer status, direct printing, and spool imports](/docs/integrations/) each have separate controls.

## Choose optional AI features

Hub uses text search by default.
You can add [thumbnail captions and semantic search](/docs/search-syntax/) in your workspace.
Caption providers include Ollama and OpenAI-compatible endpoints.
Jev can suggest metadata, compare thumbnails, or help review license text.
Review suggestions before you change rights.
You can still edit records by hand.

In Studio, [configure an assistant](/docs/studio/configuration/) to describe a part in words.
You can create, revise, inspect and slice parts without an assistant.

## Connect an MCP client

The Model Context Protocol (MCP) lets a client call tools on a server.
[Hub tools](/docs/integrations/#5-enmesh-hub-mcp-tools) provide read access to a single workspace.
Use them to search the catalog or read queue status.

[Studio tools](/docs/studio/cad-worker/#use-an-external-mcp-client) can build and inspect CAD documents.
Studio uses a separate HTTPS service with a bearer token and an audit log.
Keep that token separate from your Hub key.
