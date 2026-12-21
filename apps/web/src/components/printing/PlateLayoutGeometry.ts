import * as THREE from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { ThreeMFLoader } from "three/examples/jsm/loaders/3MFLoader.js";
import { STLExporter } from "three/examples/jsm/exporters/STLExporter.js";
import { PlateLayoutSchema, type PlateLayout } from "@enmesh/shared";
import type { FileEntryDto } from "../../lib/api.js";
import { api } from "../../lib/api.js";
import { threeMfMillimeters } from "../viewer-measurements.js";

export type LayoutSource = { id: string; name: string; geometry: THREE.BufferGeometry;
  dimensions: { x: number; y: number; z: number } };

const MAX_BROWSER_BYTES = 64 * 1024 * 1024;

export function selectedPlateId(file: FileEntryDto, plateIndex: number, choices: [number, string, number][]): number {
  const metadata = file.extractedMetaJson.plates ?? [];
  if (metadata.length) {
    const selected = metadata.find(plate => plate.index === plateIndex);
    if (!selected) throw new Error("The selected plate is missing from the source metadata.");
    if (metadata.length === choices.length && metadata.every((plate, index) => plate.index === index)) {
      return choices[plateIndex]![0];
    }
    const exact = choices.find(choice => choice[0] === selected.index);
    if (exact) return exact[0];
    const byName = choices.filter(choice => selected.name && choice[1] === selected.name);
    if (byName.length === 1) return byName[0]![0];
    throw new Error("Hub cannot verify the selected plate against the 3MF project.");
  }
  if (plateIndex >= 0 && plateIndex < choices.length) return choices[plateIndex]![0];
  throw new Error("Hub cannot map this plate to its 3MF geometry. Open the original in a slicer.");
}

// The worker verifies complete plate membership before producing a selected
// plate copy. Fail closed if the returned report does not prove isolation.
export async function loadLayoutGeometry(file: FileEntryDto, plateIndex: number): Promise<LayoutSource[]> {
  const format = file.format.toLowerCase();
  if (format !== "stl" && format !== "3mf") throw new Error("Only STL and 3MF geometry can be arranged here.");
  const multiPlate = format === "3mf" && Math.max(file.plateCount ?? 0, file.extractedMetaJson.plates?.length ?? 0) > 1;
  if (!multiPlate && file.sizeBytes > MAX_BROWSER_BYTES) {
    throw new Error("This geometry is too large for browser layout. Open it in your slicer.");
  }
  let path = api.fileDownloadUrl(file.id);
  let expectedCount: number | null = null;
  if (multiPlate) {
    const inventory = await api.prepareProject(file.id, "bambustudio");
    const choices = inventory.report.layout?.choices;
    if (!choices?.length) throw new Error("Hub cannot verify separate plate membership. Open the original in a slicer.");
    const plateId = selectedPlateId(file, plateIndex, choices);
    expectedCount = choices.find(choice => choice[0] === plateId)?.[2] ?? null;
    const isolated = await api.prepareProject(file.id, "bambustudio", plateId);
    const after = isolated.report.layout?.after;
    if (isolated.report.original || isolated.report.plates !== 1 ||
      isolated.report.instances !== expectedCount || !after || after.length !== expectedCount ||
      after.some(item => item.plate !== plateId)) {
      throw new Error("Hub could not verify that the geometry copy contains only the selected plate.");
    }
    if (isolated.sizeBytes > MAX_BROWSER_BYTES) throw new Error("The selected plate is too large for browser layout.");
    path = isolated.downloadPath;
  }
  const response = await fetch(path, { credentials: "include",
    headers: { "X-Enmesh-Org-Id": file.orgId }, cache: "no-store" });
  if (!response.ok) throw new Error("Hub could not read the selected geometry. The original is still available.");
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_BROWSER_BYTES) throw new Error("This geometry is too large for browser layout.");
  const root = format === "stl"
    ? new THREE.Mesh(new STLLoader().parse(bytes))
    : new ThreeMFLoader().parse(bytes);
  root.updateMatrixWorld(true);
  const factor = format === "3mf" ? threeMfMillimeters(bytes) : 1;
  const sources: LayoutSource[] = [];
  root.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    const geometry = object.geometry.clone().applyMatrix4(object.matrixWorld);
    if (factor !== 1) geometry.scale(factor, factor, factor);
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box || box.isEmpty()) { geometry.dispose(); return; }
    const size = new THREE.Vector3();
    box.getSize(size);
    if (![size.x, size.y, size.z].every(Number.isFinite) || size.x <= 0 || size.y <= 0 || size.z <= 0) {
      geometry.dispose(); return;
    }
    geometry.translate(-(box.min.x + box.max.x) / 2, -(box.min.y + box.max.y) / 2, -box.min.z);
    sources.push({ id: String(sources.length), name: object.name || file.filename, geometry,
      dimensions: { x: size.x, y: size.y, z: size.z } });
  });
  if (!sources.length || sources.length > 200) {
    for (const source of sources) source.geometry.dispose();
    throw new Error("The source needs between 1 and 200 solid parts for browser layout.");
  }
  // The selected 3MF can have more mesh children than build instances (for
  // example a body split into components), so its report proves membership;
  // the browser treats each exported mesh as a separate adjustable body.
  return sources;
}

export function exportLayoutStl(layout: PlateLayout, sources: LayoutSource[]): Blob {
  const valid = PlateLayoutSchema.parse(layout);
  const scene = new THREE.Scene();
  for (const item of valid.items) {
    const source = sources[item.sourceIndex];
    if (!source) throw new Error("The source parts changed. Reload before exporting.");
    const mesh = new THREE.Mesh(source.geometry);
    mesh.position.set(item.x, item.y, 0);
    mesh.rotation.z = item.rotationDegrees * Math.PI / 180;
    mesh.scale.setScalar(item.scale);
    scene.add(mesh);
  }
  scene.updateMatrixWorld(true);
  const bytes = new STLExporter().parse(scene, { binary: true }) as DataView<ArrayBuffer>;
  return new Blob([bytes.buffer], { type: "model/stl" });
}
