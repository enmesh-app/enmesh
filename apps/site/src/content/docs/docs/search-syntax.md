---
title: Search Query Syntax
description: Filter large 3D libraries with structured query tokens and negations.
---

Enmesh includes a structured search parser (`@enmesh/shared`) so you can combine text, quoted phrases, negations, and facet tokens in the catalog search bar.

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
