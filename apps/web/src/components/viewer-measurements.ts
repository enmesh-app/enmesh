import * as THREE from "three";
import { unzipSync } from "three/examples/jsm/libs/fflate.module.js";

export interface Measurement {
  points: THREE.Vector3[];
  showBounds: boolean;
}

export function emptyMeasurement(): Measurement {
  return { points: [], showBounds: false };
}

export function disposeMeasurementLayer(layer: THREE.Group) {
  for (const item of layer.children) {
    if (item instanceof THREE.Mesh || item instanceof THREE.Line) {
      item.geometry.dispose();
      const materials = Array.isArray(item.material) ? item.material : [item.material];
      for (const material of materials) material.dispose();
    }
  }
  layer.clear();
}

export function drawMeasurement(
  layer: THREE.Group,
  model: THREE.Group,
  value: Measurement,
  markerSize: number,
) {
  disposeMeasurementLayer(layer);
  const box = new THREE.Box3().setFromObject(model, true);
  if (value.showBounds && !box.isEmpty()) layer.add(new THREE.Box3Helper(box, 0xfbbf24));
  for (const point of value.points) {
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(markerSize, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0xfbbf24, depthTest: false }),
    );
    dot.position.copy(point);
    dot.renderOrder = 2;
    layer.add(dot);
  }
  if (value.points.length === 2) {
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(value.points),
      new THREE.LineBasicMaterial({ color: 0xfbbf24, depthTest: false }),
    );
    line.renderOrder = 1;
    layer.add(line);
  }
  return box.isEmpty() ? null : box.getSize(new THREE.Vector3());
}

export function pickSurface(
  raycaster: THREE.Raycaster,
  camera: THREE.Camera,
  model: THREE.Group,
  canvas: HTMLCanvasElement,
  event: PointerEvent,
) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  raycaster.setFromCamera(
    new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      1 - ((event.clientY - rect.top) / rect.height) * 2,
    ),
    camera,
  );
  const meshes: THREE.Mesh[] = [];
  model.traverseVisible((object) => {
    if (object instanceof THREE.Mesh) meshes.push(object);
  });
  return raycaster.intersectObjects(meshes, false)[0]?.point;
}

const threeMfUnits = new Map([
  ["micron", 0.001],
  ["millimeter", 1],
  ["centimeter", 10],
  ["inch", 25.4],
  ["foot", 304.8],
  ["meter", 1000],
]);

export function threeMfMillimeters(buffer: ArrayBuffer): number {
  const archive = new Uint8Array(buffer);
  const decoder = new TextDecoder();
  const rootRelations = unzipSync(archive, { filter: (file) => file.name === "_rels/.rels" })[
    "_rels/.rels"
  ];
  if (!rootRelations) return 1;
  const xml = new DOMParser();
  const relations = xml.parseFromString(decoder.decode(rootRelations), "application/xml");
  const relation = Array.from(relations.getElementsByTagNameNS("*", "Relationship")).find((node) =>
    node.getAttribute("Type")?.endsWith("/3dmodel"),
  );
  const target = relation?.getAttribute("Target")?.replace(/^\/+/, "");
  if (!target) return 1;
  const model = unzipSync(archive, { filter: (file) => file.name === target })[target];
  if (!model) return 1;
  // The unit is on the root element. Avoid constructing a second DOM for large geometry files.
  const header = decoder.decode(model.subarray(0, 8192));
  const root = /<(?:[\w.-]+:)?model\b[^>]*>/i.exec(header)?.[0];
  const unit = /\bunit\s*=\s*["']([^"']+)["']/i.exec(root ?? "")?.[1]?.toLowerCase() ?? "millimeter";
  return threeMfUnits.get(unit) ?? 1;
}
