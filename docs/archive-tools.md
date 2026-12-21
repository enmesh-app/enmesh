# Optional archive tools

Use the standard images for ZIP, 3MF, TAR and TGZ.
Keep the original archives.
The geometry worker reads 7z and uncompressed RAR entries on its own.
To open 7z or RAR entries in Hub or read compressed RAR entries in the worker, build both images with the extra tools.

## Build from a reviewed release

From the root of the same release you use for Hub, run these commands.

```sh
docker build --build-arg ENMESH_EXTERNAL_ARCHIVE_HELPERS=1 -f deploy/Dockerfile.app -t local/enmesh-hub:archives .
docker build --build-arg ENMESH_EXTERNAL_ARCHIVE_HELPERS=1 -f deploy/Dockerfile.worker -t local/enmesh-worker:archives .
```

1. In Compose, select the local images for Hub and the geometry worker.
2. Set `ENMESH_EXTERNAL_ARCHIVES=1` on each service that needs the tools.
3. Recreate those services. Keep the same data volumes and library mounts.

The build option installs the tools. The setting lets each service use them.
The setting alone cannot install tools in a standard image.
Each helper has a 30 second time limit and a 128 MiB output limit.
Hub accepts up to 256 MiB of input for an external archive.
Only enable this option for archives you trust.
To turn it off, remove the setting and return to the standard images.

## Check an image offline

The checks need no database, network, library or printer.
Run the Hub command from its image working directory.

| Image | Command | Expected result |
| --- | --- | --- |
| Hub | `node apps/api/scripts/verify-runtime.mjs` | PDF text, ZIP, 3MF and the default archive policy pass. |
| Hub with tools and the setting on | `node apps/api/scripts/verify-runtime.mjs --external` | The same checks read a real 7z entry and reject a ZIP with a 7z extension. |
| Geometry worker | `enmesh-geometry-worker self-test` | A triangle produces a WebP image with visible pixels. |
| Geometry worker | `enmesh-geometry-worker self-test --cad` | A 20 × 10 × 3 mm STEP block keeps its dimensions and produces a WebP preview. |

The compressed RAR tests use the [test archives](../tests/fixtures/README.md).
They check the extracted bytes. The separate STEP check tests the geometry.
