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

If you want to find files by meaning, configure an Ollama embedding model on a host that Enmesh Hub can reach.
Set `ENMESH_OLLAMA_BASE_URL` on the Hub server to that Ollama origin. The default is `http://localhost:11434`.
In **Settings → AI & Semantic Search**, enable workspace AI, choose Ollama, and enter the same origin and model name.
Save the settings and choose **Update search index**. Run this again after you add or rename files.

The index sends filenames and paths to Ollama. It stores the resulting vectors in PostgreSQL.
If Ollama is disabled or unavailable, **Relevance** uses text search. If the server also enables Jev, it can reorder the first 30 matches in an AI-enabled workspace.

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
