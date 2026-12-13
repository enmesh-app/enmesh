import * as THREE from "three";

// The reference uses Z up. Three.js uses Y up after importing print files.
export const eye = new THREE.Vector3(8, 11, 12).normalize();
export const up = new THREE.Vector3(0, 1, 0).applyAxisAngle(eye, -0.44);

export function addStage(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
  scene.add(new THREE.HemisphereLight(0xe0faff, 0x367187, 0.48));
  const key = new THREE.DirectionalLight(0xf2ffff, 1.6);
  const rim = new THREE.DirectionalLight(0xadffff, 1.15);
  const fill = new THREE.DirectionalLight(0x60b6dd, 0.56);
  rim.position.set(3, 4, -5);
  fill.position.set(6, 0, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(512, 512);
  key.shadow.bias = -0.0003;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.ShadowMaterial({ opacity: 0.68 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  const edge = new THREE.PointLight(0xc0fff7, 1);
  scene.add(key, rim, fill, edge, floor);
  return {
    fit(size: number) {
      edge.position.set(0.32, 0.65, -0.52).multiplyScalar(size);
      edge.intensity = size * size * 0.95;
      key.position.set(-4, 9, 5).multiplyScalar(size / 4);
      Object.assign(key.shadow.camera, {
        left: -size,
        right: size,
        top: size,
        bottom: -size,
        near: size * 0.1,
        far: size * 5,
      });
      key.shadow.camera.updateProjectionMatrix();
      floor.scale.setScalar(size * 3);
      floor.position.y = -size * 0.002;
      renderer.shadowMap.needsUpdate = true;
    },
    dispose() {
      key.shadow.dispose();
      floor.geometry.dispose();
      floor.material.dispose();
    },
  };
}

// Fit the actual silhouette, not the corners of an enclosing cube. Compute once on load.
export function measureFrame(model: THREE.Object3D, center: THREE.Vector3) {
  const right = new THREE.Vector3().crossVectors(up, eye).normalize();
  const vertical = new THREE.Vector3().crossVectors(eye, right);
  const p = new THREE.Vector3();
  let x = 0,
    y = 0,
    depth = 0;
  model.updateMatrixWorld(true);
  model.traverse((node) => {
    if (!(node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points)) return;
    const include = () => {
      p.applyMatrix4(node.matrixWorld).sub(center);
      x = Math.max(x, Math.abs(p.dot(right)));
      y = Math.max(y, Math.abs(p.dot(vertical)));
      depth = Math.max(depth, p.dot(eye));
    };
    if (node instanceof THREE.InstancedMesh) {
      // Project the aggregate box to bound the cost even for thousands of copies.
      if (!node.boundingBox) node.computeBoundingBox();
      const box = node.boundingBox;
      if (!box || box.isEmpty()) return;
      for (let i = 0; i < 8; i++) {
        p.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
        include();
      }
      return;
    }
    const positions = node.geometry.getAttribute("position");
    if (!positions) return;
    for (let i = 0; i < positions.count; i++) {
      if (node instanceof THREE.Mesh) node.getVertexPosition(i, p);
      else p.fromBufferAttribute(positions, i);
      include();
    }
  });
  return (aspect: number, fov: number) =>
    depth + Math.max(x / (0.83 * aspect), y / 0.69, 1e-6) / Math.tan(THREE.MathUtils.degToRad(fov / 2));
}

export function orbitKey(event: KeyboardEvent, camera: THREE.PerspectiveCamera, target: THREE.Vector3) {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const offset = camera.position.clone().sub(target);
  const step = Math.PI / 18;
  switch (event.key) {
    case "ArrowLeft":
    case "ArrowRight":
      offset.applyAxisAngle(camera.up, event.key === "ArrowLeft" ? -step : step);
      break;
    case "ArrowUp":
    case "ArrowDown": {
      const right = new THREE.Vector3().crossVectors(camera.up, offset).normalize();
      const angle = offset.angleTo(camera.up);
      const next = THREE.MathUtils.clamp(
        angle + (event.key === "ArrowUp" ? -step : step),
        0.02,
        Math.PI - 0.02,
      );
      offset.applyAxisAngle(right, next - angle);
      break;
    }
    case "+":
    case "=":
      offset.multiplyScalar(0.85);
      break;
    case "-":
      offset.divideScalar(0.85);
      break;
    default:
      return false;
  }
  camera.position.copy(target).add(offset);
  return true;
}
