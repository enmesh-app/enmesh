import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import type { FileEntryDto } from "../../lib/api.js";
import { exportLayoutStl, selectedPlateId } from "./PlateLayoutGeometry.js";

const file = (plates: { index: number; name?: string }[]) => ({
  extractedMetaJson: { plates },
} as FileEntryDto);

describe("selected 3MF plate mapping", () => {
  const choices: [number, string, number][] = [[1, "First", 1], [2, "Second", 2]];

  it("maps actual 3MF metadata IDs", () => {
    expect(selectedPlateId(file([{ index: 1 }, { index: 2 }]), 2, choices)).toBe(2);
  });

  it("maps zero-based metadata by ordinal without confusing index 1 with plate ID 1", () => {
    expect(selectedPlateId(file([{ index: 0 }, { index: 1 }]), 1, choices)).toBe(2);
  });

  it("refuses an unknown selected plate", () => {
    expect(() => selectedPlateId(file([{ index: 4 }]), 4, choices)).toThrow(/verify/);
  });
});

it("exports adjusted geometry as a separate binary STL", async () => {
  const source = new THREE.BoxGeometry(10, 4, 2);
  source.translate(0, 0, 1);
  const blob = exportLayoutStl({ items: [{
    id: crypto.randomUUID(), sourceIndex: 0, name: "Block", dimensions: { x: 10, y: 4, z: 2 },
    x: 20, y: 30, rotationDegrees: 90, scale: 2,
  }] }, [{ id: "0", name: "Block", geometry: source, dimensions: { x: 10, y: 4, z: 2 } }]);
  const parsed = new STLLoader().parse(await blob.arrayBuffer());
  parsed.computeBoundingBox();
  const box = parsed.boundingBox!;
  expect(box.min.toArray()).toEqual([16, 20, 0]);
  expect(box.max.toArray()).toEqual([24, 40, 4]);
  source.computeBoundingBox();
  expect(source.boundingBox!.min.toArray()).toEqual([-5, -2, 0]);
});
