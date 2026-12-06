---
title: Search Query Syntax
description: Filter massive 3D libraries instantly with structured query tokens and negations.
---

Enmesh includes a structured search query parser (`@enmesh/shared`) inspired by Meshory so you can combine free-text terms, quoted phrases, negations, and facet filters directly in the catalog search bar.

## Supported tokens

| Token | Example | Behavior |
| :--- | :--- | :--- |
| Free text & phrases | `gridfinity "base plate"` | Matches filenames, relative paths, and archive inner paths |
| Format include / exclude | `format:3mf -format:gcode` | Filters by detected file format (`ext:` alias supported) |
| Tag include / exclude | `tag:functional -tag:unsupported` | Filters by attached tags |
| Creator | `creator:"Zack Freedman"` | Filters by attributed creator (`author:` alias supported) |
| Workspace usage rights | `rights:owned`, `rights:licensed`, `rights:commercial`, `rights:personal`, `rights:third-party`, `rights:restricted`, `rights:unverified` | Filters by workspace-level usage rights |
| Legacy license shorthand | `license:commercial`, `license:personal`, `license:unknown` | Maps directly to commercial-ready, restricted, or unverified rights |
| Archive membership | `in:archive`, `-in:archive` | Restricts to files inside archives or loose top-level files |
| Multi-plate 3MF | `is:multiplate` | Shows 3MF projects containing more than one build plate |

## Example queries

```text
gridfinity format:3mf rights:commercial
```

```text
bracket in:archive format:stl
```

```text
is:multiplate -rights:third-party
```
