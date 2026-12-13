import { expect, it } from "vitest";
import * as THREE from "three";
import { eye, measureFrame, up } from "./viewer-stage.js";

it("fits every scaled GLB instance at both desktop and phone aspect ratios", () => {
  const parts = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2);
  parts.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-60, 0, 0));
  parts.setMatrixAt(1, new THREE.Matrix4().makeScale(12, 3, 4).setPosition(55, 2, 8));
  parts.rotation.y = 0.5;
  parts.position.set(0, 10, 20);
  const center = new THREE.Box3().setFromObject(parts).getCenter(new THREE.Vector3());
  const fit = measureFrame(parts, center);
  for (const aspect of [1.5, 0.65]) {
    const camera = new THREE.PerspectiveCamera(16, aspect);
    camera.up.copy(up);
    camera.position.copy(eye).multiplyScalar(fit(aspect, camera.fov)).add(center);
    camera.lookAt(center);
    camera.updateMatrixWorld();
    for (let i = 0; i < parts.count; i++) {
      const matrix = new THREE.Matrix4();
      parts.getMatrixAt(i, matrix);
      const positions = parts.geometry.getAttribute("position");
      for (let j = 0; j < positions.count; j++) {
        const v = new THREE.Vector3().fromBufferAttribute(positions, j)
          .applyMatrix4(matrix).applyMatrix4(parts.matrixWorld).project(camera);
        expect(Math.abs(v.x)).toBeLessThanOrEqual(0.831);
        expect(Math.abs(v.y)).toBeLessThanOrEqual(0.691);
        expect(Math.abs(v.z)).toBeLessThan(1);
      }
    }
  }
});

it("fits GLB vertices at their initial morph weights", () => {
  const geometry = new THREE.BoxGeometry();
  const target = geometry.getAttribute("position").clone();
  for (let i = 0; i < target.count; i++) target.setX(i, 40 * target.getX(i));
  geometry.morphAttributes.position = [target];
  const mesh = new THREE.Mesh(geometry);
  mesh.morphTargetInfluences![0] = 0.5;
  const center = new THREE.Vector3();
  const equivalent = new THREE.Mesh(new THREE.BoxGeometry(20.5, 1, 1));
  expect(measureFrame(mesh, center)(0.65, 16)).toBeCloseTo(measureFrame(equivalent, center)(0.65, 16));
});
