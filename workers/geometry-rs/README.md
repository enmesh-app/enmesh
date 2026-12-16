# Convert a 3MF project

The geometry worker converts a local 3MF file for Bambu Studio, OrcaSlicer, or PrusaSlicer.
The command runs offline. It needs no database or Hub credentials.

Install Rust and Cargo.
From the repository root, replace the paths in this example with your own paths.
Choose a new file in a writable folder outside any read-only library.

```sh
cargo run --locked -p enmesh-geometry-worker -- convert-3mf --to orca /library/part.3mf /exports/part-orca.3mf
```

Use `--to bambu`, `--to orca`, or `--to prusa`.
The worker reads the source and creates only the file you name.
It refuses to overwrite an existing file.

## What the conversion keeps

The worker reads millimeter meshes from `3D/3dmodel.model` and its component files.
It applies component transforms to the vertices.
It keeps the position, rotation, scale, and printable flag of each build item.
The worker copies color paint for each triangle and filament slots for objects and parts.
If the source includes filament colors and types, the worker keeps them.

Bambu Studio and OrcaSlicer use a plate list with names, object copies, and filament maps.
For PrusaSlicer, the worker writes volume ranges and paint in the PrusaSlicer 2 format.
It stores the plate list in `Metadata/Enmesh_plates.json` inside the output file.
Enmesh can read that list on the return trip.
When other tools save the file, they can discard the list.

## Before you slice

Review the plate boundaries, colors, and filament slots in the target slicer.
Slicers can center the objects or merge parts on import.
During import, PrusaSlicer 3 alpha can drop volume assignments.
For input from PrusaSlicer 3, Enmesh uses the first palette and the original build positions.

Select printer and material presets in the target slicer.
The worker omits toolpaths, machine commands, presets, thumbnails, support paint, and unknown extensions.
It rejects unsupported modifiers, broken references, and unsafe archive paths.
It limits the input and the expanded archive to 256 MiB each.
Each member can contain up to 128 MiB of data.
Each configuration file can contain up to 8 MiB of data.

# Sync a read-only NAS library

NAS sync is optional. The scanner runs in a container that mounts the library read-only.
Hub needs no direct access to the share.
The command sends relative paths, file sizes, modification times, SHA-256 hashes, and available mesh dimensions and thumbnails.
It skips hidden entries, symbolic links, and files that the worker does not recognize.
The scanner opens the library for reading only. It keeps no local cache.

## Pair a library

1. On the container host, mount the library read-only.
2. In Hub, open `Settings & Profile` and select API Keys as a workspace administrator.
3. Enter a unique library name as the key label.
4. Select NAS sync only.
5. Select Create API Key.
6. Save the key in a secret manager.
7. Store the key in a file outside the source library. Mount that file read-only in the scanner container.

Use one key per folder. Only the `nas:sync` scope permits requests to `POST /api/v1/nas-sync`.
The key cannot browse the workspace or upload original files.
To replace a key, revoke it and issue a NAS key with the same label in that workspace.

## Run the scan

Use [the remote scanner guide](https://enmesh.app/docs/storage-and-archives/#sync-a-remote-nas-catalog) for the release bundle.
Use the same version of the Enmesh geometry worker image as Hub.
Mount the source as `/library:ro` and the key file as `/run/secrets/nas-key:ro`.
Set `ENMESH_NAS_HUB_ORIGIN` to your Hub address.
Set `ENMESH_NAS_INTERVAL` to `once`, `hourly`, or `daily`.
The scanner needs no database connection or open port.
It starts one scan at a time.

The container runs this command:

```sh
/usr/local/bin/enmesh-nas-service
```

For a direct invocation on a host with the worker installed, set `ENMESH_NAS_KEY_FILE`.
Use `ENMESH_NAS_KEY` only for an existing manual integration.

```sh
enmesh-geometry-worker sync-nas --hub https://hub.example.org /mnt/models
```

The client refuses redirects. It permits HTTP only for local tests on the same host.
For recurring scans, the service waits for one scan to finish before the next interval.
Each new run replaces the previous scan for that library.

Hub stores the catalog under the key label.
The worker generates 256-pixel previews for STL, OBJ, and 3MF meshes up to 16 MiB.
The same limit applies to expanded 3MF data.
Other files and meshes without previews still get a hash and a catalog entry.
Each run reads the files again and skips thumbnails that Hub already has.

Hub updates each file as it arrives.
Only a complete scan can hide missing entries. Hub keeps the records. If the files return, Hub restores them.
An empty scan cannot clear an existing library.
If a scan fails, inspect the mount and run the command again.
Open original files from the NAS. Hub cannot download or dispatch them.

## Test the scanner with Hub

Build the worker first. Use a disposable PostgreSQL database with pgvector.
From the repository root, set `DATABASE_URL` to that database.
Run the integration tests on Linux or macOS.

```sh
ENMESH_REQUIRE_DB_TESTS=1 ENMESH_NAS_TEST_BIN="$PWD/target/debug/enmesh-geometry-worker" \
  pnpm --filter @enmesh/api test core-rls.integration.test.ts -t 'NAS '
```
