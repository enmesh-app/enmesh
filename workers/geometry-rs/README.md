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
