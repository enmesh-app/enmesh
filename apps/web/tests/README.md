# Model preview tests

The [reference gear](../../../docs/assets/enmesh-gear.stl) uses Z up. The camera looks toward its center from the direction (8, -12, 11) with a roll of -0.44 radians. Hub and Studio use a dark grid, a teal surface, and amber labels for width, depth, and height. Hub preserves source colors.

Use the repository root with Rust, the workspace dependencies, and Playwright with Chromium. If Playwright lives outside the workspace, set `PLAYWRIGHT_MODULE` to its absolute module path.

1. Create an empty temporary directory and set `ENMESH_VISUAL_FIXTURES` to its absolute path.
2. Slice the reference gear locally in OrcaSlicer.
3. Save the output as `plate_1.gcode` in that directory.
4. Run the worker test to produce the thumbnail and numeric extrusion paths.

```sh
export ENMESH_VISUAL_FIXTURES
cargo test --manifest-path workers/geometry-rs/Cargo.toml gear_preview_reference
pnpm --filter @enmesh/web exec vite --port 15423 --strictPort --host 127.0.0.1
```

In another terminal with the same environment, run `node apps/web/tests/preview.mjs`. The script records screenshots and timings at two widths. It tests color coverage within a range, keyboard controls, label movement, resizing, and the fallback without WebGL. It uses a synthetic two-color 3MF and six copies of the gear triangles for the large mesh.
