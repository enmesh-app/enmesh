---
title: Search Query Syntax
description: Filter large 3D libraries with structured query tokens and negations.
---

In the catalog search bar, you can combine text, quoted phrases, and filters.

## Supported Tokens

| Token | Example | Behavior |
| :--- | :--- | :--- |
| Text and phrases | `gridfinity "base plate"` | Matches filenames, relative paths, and archive inner paths |
| Format filters | `format:3mf -format:gcode` | Filters by detected file format (`ext:` alias supported) |
| Tag filters | `tag:functional -tag:unsupported` | Filters by attached tags |
| Creator filter | `creator:"Zack Freedman"` | Filters by attributed creator (`author:` alias supported) |
| Usage rights | `rights:owned`, `rights:licensed`, `rights:commercial`, `rights:personal`, `rights:third-party`, `rights:restricted`, `rights:unverified` | Filters by workspace usage rights |
| License shorthand | `license:commercial`, `license:personal`, `license:unknown` | Maps shorthand terms to commercial, personal, or unverified rights |
| Archive membership | `in:archive`, `-in:archive` | Shows files inside archives or loose files |
| Multi-plate 3MF | `is:multiplate` | Shows 3MF projects containing more than one build plate |

## Sort by relevance

Choose **Relevance** to use PostgreSQL full-text ranking alongside filename and path matches. Your filters still apply.

To find files by meaning, choose Ollama, Gemini, or OpenRouter in **Settings → AI & Semantic Search**.
For Ollama, set `ENMESH_OLLAMA_BASE_URL` on the Hub server. Enter the same origin and a model name in the Hub.
For Gemini or OpenRouter, save your key in **Workspace provider keys** and choose an embedding model.
Enable workspace AI and save. Select **Update search index**.
If you add or rename files, update the index again. If you change the provider or model, update the index for that choice.

The Hub sends file names and paths to the selected service during indexing. It sends search terms during Relevance search and stores the index in PostgreSQL.
If AI is off or the provider is unavailable, **Relevance** uses text search. If the server enables reranking, a decision model can reorder the first 30 matches.
This feature requires workspace AI. Hub sends TypeSafe the search terms, file names, paths, formats, plate counts, usage rights, and license identifiers.

## Search by thumbnail caption

Thumbnail captions add searchable descriptions and suggested tags to rendered previews. Enmesh stores the results separately from tags you add.

- Set `ENMESH_OLLAMA_BASE_URL` on the geometry worker to use Ollama.
- To use another server, set `ENMESH_OPENAI_COMPATIBLE_BASE_URL` on the geometry worker. Include the API path, for example `https://vision.example/v1`.
- If that server requires an API key, set `ENMESH_OPENAI_COMPATIBLE_API_KEY` on the geometry worker.

In **Settings → AI & Semantic Search**, enable workspace AI and thumbnail captions. Select the caption provider, enter a model that accepts images, and save. Enmesh sends new previews to the selected endpoint. Select **Queue captions for existing thumbnails** to queue up to 100 previews at a time. Use **Jobs** to see the results.

For Anthropic, Gemini, OpenAI or OpenRouter, save a key in **Workspace provider keys**.
Select that provider for captions and enter a vision model.
For example, choose **OpenAI** and enter `gpt-4.1-mini`.
Hub sends the rendered preview to that provider. API charges can apply.

For **OpenAI-compatible endpoint**, the worker uses the address and credentials from the server operator.
Hub never sends your saved OpenAI key to that endpoint.

If the endpoint is unavailable, file processing and catalog search continue. If the same caption provider and model are enabled, search still uses saved captions. If you turn captions off, search uses regular catalog data.

## Search by linked creator names

In **Creators & Licensors**, select two creator records and link them for search. The `creator:` filter includes files attributed to either directly linked record. Unlink the pair to search by each name separately. Creator links preserve file attribution and license terms.

If the Hub server has a TypeSafe API key, enable workspace AI and **Creator matching** in **Settings → AI & Semantic Search**. Select the save button. In the creator panel, select **Compare creators**. Hub sends the selected names and supported platform profiles to TypeSafe. If the decision model recommends a match and both records use the same platform profile, Enmesh links the pair. If the model is unavailable, you can still link the records manually.

## Save and test provider keys

Set a private `BETTER_AUTH_SECRET` on the Hub server. In **Settings → AI & Semantic Search**, open **Workspace provider keys**. Workspace owners and administrators can save separate Anthropic, Gemini, OpenAI, and OpenRouter keys.

Select **Test saved key** to check access with the provider. The test sends the key to its provider. The Hub stores the keys encrypted. If you change `BETTER_AUTH_SECRET`, enter the keys again.

A successful key check means the provider accepted the key. The selected model can still require separate access or quota.

| Workspace key | Semantic search | Thumbnail captions |
| --- | --- | --- |
| Gemini or OpenRouter | Yes | Yes |
| OpenAI or Anthropic | No | Yes |

For captions without semantic search, choose **Full-text search only** under **Search provider**.
Enable each decision model feature separately.

## Example Queries

```text
gridfinity format:3mf rights:commercial
```

```text
bracket in:archive format:stl
```

```text
is:multiplate -rights:third-party
```
