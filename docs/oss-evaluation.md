# OSS Landscape Evaluation (Pre-Build Archive)

This pre-build review compared self-hosted 3D print managers against desktop Meshory and guided the decision to build Enmesh greenfield under MIT. See [architecture.md](architecture.md) for current architecture decisions.

## 1. Evaluation Summary

- No open-source web application matches all Meshory capabilities yet.
- PrintStash covers many catalog and printer features in Python and TypeScript. It uses AGPL-3.0 and lacks multi-tenant isolation, in-place archive browsing, and geometry deduplication.
- Manyfold uses AGPL-3.0, Rails SSR, ActivityPub, disk-path coupling, and global visibility, which conflicts with multi-tenant workspaces, virtual Model Sets, and read-only NAS scanning.
- Decision: build Enmesh greenfield under MIT with dual storage adapters, PostgreSQL RLS, in-place archive VFS, and Rust geometry indexing.

## 2. Feature Comparison

| Capability | Meshory | Manyfold | PrintStash | GyroidVault | Printventory |
| :--- | :---: | :---: | :---: | :---: | :---: |
| License | Proprietary | AGPL-3.0 | AGPL-3.0 | AGPL-3.0 | MIT |
| Stack | Native Desktop | Rails + PG + Sidekiq | Python + TS + PG | Node.js + SQLite | Electron + SQLite |
| Web Hosting | No | Yes | Yes | Yes | Server mode |
| Multi-Tenant SaaS | No | No | Single-org RBAC | Single-org RBAC | Single-user |
| S3 Object Storage | No | Yes | Yes | No | No |
| Archive Browsing | ZIP, RAR, 7Z, TAR | Unpacks first | Indexes extracted | ZIP only | ZIP only |
| CAD Formats | STL, 3MF, STEP, 3DM, F3D | STL, 3MF, OBJ, STEP | STL, 3MF, STEP, 3DM, FBX | STL, 3MF, STEP, OBJ | STL, 3MF |
| Geometry Dedup | Seven stages | File size and hash | Mesh SHA-256 | File SHA-256 | File SHA-256 |
| Virtual Model Sets | Cross-folder sets | Folder is model | Multi-part assemblies | Folder is model | Basic grouping |
| Browser Capture | Nine+ platforms | None | Printables, MakerWorld, Thingiverse | None | URL paste |
| AI Search | BYOK + semantic | None | Local semantic search | MCP server only | AI tagging + MCP |
| Print Queue | Queue and filament | None | G-code, cost, fleet | Print log, Klipper | Queue, Spoolman |
| License Filter | Dedicated filter | Basic field | Basic metadata | Basic | Basic |
| Slicer Handoff | 16+ local slicers | Download, OctoPrint | Slicer, Moonraker | URI + STL-to-3MF | Local launch |
