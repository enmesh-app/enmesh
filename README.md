# Enmesh

Open-source (Apache-2.0), self-hosted SaaS 3D parts library, archive browser, geometry-aware deduplicator, and print workshop hub — **[enmesh.app](https://enmesh.app)** · **[github.com/enmesh-app](https://github.com/enmesh-app)**.

## Suite Architecture

- **Enmesh Hub / Vault** *(this repository)* — Self-hosted SaaS 3D Parts Library, in-place archive VFS (`ZIP`/`RAR`/`7Z`/`TAR`), Rust + F3D/OpenCASCADE geometry & 7-stage dedup engine, interactive Three.js 3D viewer, commercial license filtering, print queue, and BYOK/Ollama AI search.
- **Enmesh Capture** (`apps/extension`) — Manifest V3 browser extension for capturing models and creator metadata directly into your workspace.
- **Enmesh Studio** — Companion conversational FreeCAD + OrcaSlicer design workbench (integrates in v1 via native idempotent ingest API + Manyfold v0 compatibility shim; converges as a native module in v2).
- **Printbuddy** — Bidirectional v1 printer-fleet integration (byte-verified push + queue/viewer deep-links, plus browse/pull and print-history callbacks).

## Documentation

- [Architecture & Technical Specification](docs/architecture.md)
- [OSS Landscape Evaluation & Scope](docs/oss-evaluation.md)

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
