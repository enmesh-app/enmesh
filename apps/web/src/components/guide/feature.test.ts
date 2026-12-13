import { expect, it } from "vitest";
import * as THREE from "three";
import { drawMeasurement, pickSurface } from "../viewer-measurements.js";

it("measures and marks different openings despite identical bounds and rotated models", () => {
  const canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
  const camera = new THREE.OrthographicCamera(-20, 20, 20, -20, 1, 200);
  camera.position.z = 100;
  camera.updateMatrixWorld();
  for (const diameter of [10, 12]) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(diameter / 2, 18, 64));
    const model = new THREE.Group();
    model.add(ring);
    model.rotation.z = diameter === 10 ? 0 : Math.PI / 2;
    model.updateMatrixWorld();
    const pick = (x: number) => pickSurface(new THREE.Raycaster(), camera, model, canvas,
      { clientX: 200 + 10 * x, clientY: 200 } as PointerEvent);
    expect(pick(0)).toBeUndefined();
    const gap = diameter / 2 + 0.00001;
    const points = [pick(-gap)!, pick(gap)!];
    expect(points[0]!.distanceTo(points[1]!)).toBeCloseTo(diameter, 3);
    const markers = new THREE.Group();
    const size = drawMeasurement(markers, model, { points, showBounds: false }, 0.1);
    expect(size?.x).toBeCloseTo(36);
    expect(markers.children).toHaveLength(3);
    ring.visible = false;
    expect(pick(gap)).toBeUndefined();
  }
});
