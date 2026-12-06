---
title: Dual Storage & In-Place Archives
description: Strictly read-only NAS scanning, writable Managed Inbox, S3/R2 object storage, and in-place ZIP archive browsing.
---

Enmesh separates **where your existing files live** from **where uploads and generated derivatives are stored** through a unified `StorageDriver` abstraction.

## Storage adapter kinds

| Kind | Write Policy | Best For |
| :--- | :--- | :--- |
| `local_ro` | **Strictly read-only** (`ReadOnlyStorageError` on any write/delete) | Existing NAS shares (Synology, TrueNAS, Unraid) and local model folders |
| `local_rw` | Writable (path-confined) | Self-hosted **Managed Inbox** for drag-and-drop uploads and browser captures |
| `s3` | Writable S3 / Cloudflare R2 / MinIO | Cloud/SaaS deployments, remote object libraries, or off-NAS backups |

### Path confinement & zero sidecar clutter

- Local library paths are validated against `ENMESH_LIBRARY_ROOTS` and resolved with strict root-confinement checks to block `..` traversal.
- Thumbnails and web derivatives always write to `ENMESH_DERIVATIVES_DIR`, never into your library folders.

## In-place ZIP archive VFS

When the Rust worker scans a `.zip` archive, it reads the ZIP central directory without extracting files to disk and inserts virtual `file_entries` rows pointing to `(parent_archive_id, inner_path, compressed_size, byte_offset)`.

- **2×2 Contact Sheet cards:** Archive cards automatically render a multi-panel preview of up to four 3D meshes found inside the ZIP.
- **On-demand member streaming:** Opening a mesh inside a ZIP streams only that single entry directly to the Three.js viewer or slicer download endpoint without unpacking the archive.
- **Milestone 2 expansion:** Archive VFS will extend to `RAR`, `7Z`, and `TAR/TGZ`.
