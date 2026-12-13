import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { addStage, eye, measureFrame, orbitKey, up } from "./viewer-stage.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { ThreeMFLoader } from "three/examples/jsm/loaders/3MFLoader.js";
import { drawMeasurement, disposeMeasurementLayer, emptyMeasurement, pickSurface, threeMfMillimeters, type Measurement } from "./viewer-measurements.js";
import type { AssemblyPart } from "@enmesh/shared";
import { Button } from "@enmesh/ui";
import { Camera, Ruler, ChevronDown, ChevronRight, Eye, EyeOff, Grid3x3, Layers, Pause, Play, RotateCcw } from "lucide-react";

type ShadingMode = "solid" | "wireframe" | "xray";

type CameraPose = { eye: THREE.Vector3; target: THREE.Vector3 };

export class LinkedCameras {
  pose: CameraPose | undefined;
  listeners = new Set<(pose: CameraPose) => void>();

  publish(pose: CameraPose, sender: (pose: CameraPose) => void) {
    this.pose = pose;
    for (const listener of this.listeners) if (listener !== sender) listener(pose);
  }
}

interface Props {
  derivative?: boolean;
  measurementUnit?: "mm" | "in";
  onMeasure?: (distanceMm: number) => void;
  onScreenshot?: (image: Blob) => void;
  screenshotPending?: boolean;
  linkedCameras?: LinkedCameras;
  orgId?: string;
  url: string;
  format: string;
  assemblyParts?: AssemblyPart[];
  defaultShading?: ShadingMode;
  defaultShowGrid?: boolean;
  defaultAutoRotate?: boolean;
  materialColor?: string;
  thumbnailUrl?: string;
  className?: string;
}

export function ThreeViewer({
  url,
  format,
  assemblyParts,
  measurementUnit,
  onMeasure,
  derivative,
  onScreenshot,
  screenshotPending,
  linkedCameras,
  orgId,
  defaultShading = "solid",
  defaultShowGrid = true,
  defaultAutoRotate = false,
  materialColor = "#2dd4bf",
  thumbnailUrl,
  className = "",
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [shading, setShading] = useState<ShadingMode>(defaultShading);
  const [showGrid, setShowGrid] = useState(defaultShowGrid);
  const [autoRotate, setAutoRotate] = useState(() => {
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return false;
    }
    return defaultAutoRotate;
  });
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sceneParts, setSceneParts] = useState<AssemblyPart[]>([]);
  const [hiddenPartIds, setHiddenPartIds] = useState<Record<string, boolean>>({});
  const [partsOpen, setPartsOpen] = useState(true);

  const [measuring, setMeasuring] = useState(false);
  const [history, setHistory] = useState(() => ({ index: 0, values: [emptyMeasurement()] }));
  const [bounds, setBounds] = useState<THREE.Vector3 | null>(null);
  const enableMeasurements = Boolean(measurementUnit);
  const currentMeasurement = history.values[history.index]!;
  const millimetersPerUnit = useRef(1);
  const measuringRef = useRef(false);
  const drawMeasurementRef = useRef<((value: Measurement) => void) | null>(null);
  const captureRef = useRef<((callback: (image: Blob) => void) => void) | null>(null);

  const resetViewRef = useRef<(() => void) | null>(null);
  const modelGroupRef = useRef<THREE.Group | null>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const invalidate = useRef<(() => void) | null>(null);
  const originalMaterials = useRef(new WeakMap<THREE.Material, THREE.Material>());
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const partNodesRef = useRef<Map<string, THREE.Object3D>>(new Map());

  const effectiveParts = useMemo(
    () => (assemblyParts && assemblyParts.length > 0 ? assemblyParts : sceneParts),
    [assemblyParts, sceneParts],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    setSceneParts([]);
    setBounds(null);
    setHistory({ index: 0, values: [emptyMeasurement()] });
    setMeasuring(false);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d0f14);

    const width = container.clientWidth || 640;
    const height = container.clientHeight || 420;

    const camera = new THREE.PerspectiveCamera(16, width / height, 0.1, 5000);
    camera.up.copy(up);
    camera.position.set(120, 95, 120);

    const surface = document.createElement("canvas");
    const context = surface.getContext("webgl2", { antialias: true, preserveDrawingBuffer: true });
    if (!context) {
      setStatus("error");
      setErrorMsg("This device cannot open the interactive view. You can still download the model.");
      return;
    }
    const renderer = new THREE.WebGLRenderer({ canvas: surface, context });
    surface.tabIndex = 0;
    surface.setAttribute("aria-label", "Model. Arrow keys rotate, plus and minus zoom, Home resets.");
    surface.className = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-300";
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.9;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const lost = () => {
      setStatus("error");
      setErrorMsg("The graphics context closed. Reopen the model to try again.");
    };
    surface.addEventListener("webglcontextlost", lost);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !linkedCameras;
    controls.dampingFactor = 0.08;
    controls.autoRotate = autoRotate;
    controls.autoRotateSpeed = 1.4;
    controlsRef.current = controls;

    const stage = addStage(scene, renderer);
    const grid = new THREE.GridHelper(3, 30, 0x384451, 0x23303a);
    grid.material.transparent = true;
    grid.material.opacity = 0.55;
    grid.visible = showGrid;
    scene.add(grid);
    gridRef.current = grid;

    const modelGroup = new THREE.Group();
    scene.add(modelGroup);
    modelGroupRef.current = modelGroup;

    const measurementLayer = new THREE.Group();
    scene.add(measurementLayer);
    const raycaster = new THREE.Raycaster();
    const canvas = renderer.domElement;
    let start: PointerEvent | undefined;
    const pointerDown = (event: PointerEvent) => {
      start = measuringRef.current && event.button === 0 ? event : undefined;
    };
    const pointerUp = (event: PointerEvent) => {
      const press = start;
      start = undefined;
      if (!press || press.pointerId !== event.pointerId || !measuringRef.current ||
          Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) > 5) return;
      const point = pickSurface(raycaster, camera, modelGroup, canvas, event);
      if (point) {
        pushMeasurement(current => ({
          ...current, points: current.points.length === 1 ? [...current.points, point] : [point],
        }));
      }
    };
    canvas.addEventListener("pointerdown", pointerDown);
    canvas.addEventListener("pointerup", pointerUp);
    captureRef.current = callback => {
      renderer.render(scene, camera);
      canvas.toBlob(blob => { if (blob) callback(blob); }, "image/png");
    };

    let modelScale = 0;
    let anchor: THREE.Vector3 | undefined;
    const projected = new THREE.Vector3();
    const placeLabel = () => {
      const label = labelRef.current;
      if (!anchor || !label) return;
      projected.copy(anchor).project(camera);
      label.hidden = Math.abs(projected.z) > 1;
      const x = (projected.x + 1) * surface.clientWidth / 2;
      const y = (1 - projected.y) * surface.clientHeight / 2;
      label.style.left = THREE.MathUtils.clamp(x, label.offsetWidth / 2 + 5, surface.clientWidth - label.offsetWidth / 2 - 5) + "px";
      label.style.top = THREE.MathUtils.clamp(y - 14, 78, surface.clientHeight - 92) + "px";
    };
    let receiving = false;
    drawMeasurementRef.current = (measurement) => {
      setBounds(drawMeasurement(measurementLayer, modelGroup, measurement, modelScale / 110));
      anchor = measurement.points.length === 2
        ? measurement.points[0]!.clone().lerp(measurement.points[1]!, 0.5)
        : measurement.showBounds ? new THREE.Box3().setFromObject(modelGroup).max : undefined;
      invalidate.current?.();
    };
    const centerTarget = new THREE.Vector3();
    const receivePose = (pose: CameraPose) => {
      if (!modelScale) return;
      receiving = true;
      camera.position.copy(pose.eye).multiplyScalar(modelScale).add(centerTarget);
      controls.target.copy(pose.target).multiplyScalar(modelScale).add(centerTarget);
      controls.update();
      receiving = false;
    };
    const publishPose = () => {
      if (!modelScale || receiving || !linkedCameras) return;
      linkedCameras.publish({
        eye: camera.position.clone().sub(centerTarget).divideScalar(modelScale),
        target: controls.target.clone().sub(centerTarget).divideScalar(modelScale),
      }, receivePose);
    };
    linkedCameras?.listeners.add(receivePose);
    controls.addEventListener("change", publishPose);

    let fit: ReturnType<typeof measureFrame> | undefined;
    const frameObject = (object: THREE.Object3D) => {
      const box = new THREE.Box3().setFromObject(object);
      if (box.isEmpty()) throw new Error("This model has no visible geometry.");
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 1e-6);

      object.position.x -= center.x;
      object.position.z -= center.z;
      object.position.y -= box.min.y;

      centerTarget.set(0, size.y / 2, 0);
      fit ??= measureFrame(object, centerTarget);
      camera.position.copy(eye).multiplyScalar(fit(camera.aspect, camera.fov)).add(centerTarget);
      controls.minDistance = maxDim * 0.05;
      controls.maxDistance = maxDim * 60;
      camera.near = maxDim * 0.001;
      camera.far = maxDim * 64;
      camera.updateProjectionMatrix();
      grid.scale.setScalar(maxDim);
      stage.fit(maxDim);
      controls.target.copy(centerTarget);
      const initialPose = !modelScale && linkedCameras?.pose;
      modelScale = maxDim;
      if (initialPose) receivePose(initialPose);
      controls.update();
    };

    resetViewRef.current = () => {
      if (modelScale && modelGroup.children.length > 0) {
        frameObject(modelGroup);
      }
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Home") resetViewRef.current?.();
      else if (!orbitKey(event, camera, controls.target)) return;
      event.preventDefault();
      controls.update();
    };
    surface.addEventListener("keydown", onKey);
    let cancelled = false;
    setStatus("loading");
    setErrorMsg(null);

    const defaultMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(materialColor),
      metalness: 0.27,
      roughness: 0.32,
    });

    const loadModel = async () => {
      try {
        const res = await fetch(url, { credentials: "include", headers: orgId ? { "X-Enmesh-Org-Id": orgId } : undefined });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buffer = await res.arrayBuffer();
        if (cancelled) return;

        const fmt = format.toLowerCase();
        if (enableMeasurements) {
          millimetersPerUnit.current = fmt === "3mf" ? threeMfMillimeters(buffer)
            : !derivative && (fmt === "gltf" || fmt === "glb") ? 1000 : 1;
        }
        let rootObject: THREE.Object3D;

        if (fmt === "stl") {
          const geom = new STLLoader().parse(buffer);
          geom.computeVertexNormals();
          const material = defaultMaterial.clone();
          if (geom.hasAttribute("color")) {
            material.vertexColors = true;
            material.color.set(0xffffff);
          }
          const mesh = new THREE.Mesh(geom, material);
          mesh.rotation.x = -Math.PI / 2;
          rootObject = mesh;
        } else if (fmt === "ply") {
          const geom = new PLYLoader().parse(buffer);
          geom.computeVertexNormals();
          const material = defaultMaterial.clone();
          if (geom.hasAttribute("color")) {
            material.vertexColors = true;
            material.color.set(0xffffff);
          }
          const mesh = new THREE.Mesh(geom, material);
          mesh.rotation.x = -Math.PI / 2;
          rootObject = mesh;
        } else if (fmt === "obj") {
          const text = new TextDecoder().decode(buffer);
          const obj = new OBJLoader().parse(text);
          obj.traverse((child) => {
            if (child instanceof THREE.Mesh && !Array.isArray(child.material) &&
                !child.material.name && !child.geometry.hasAttribute("color")) {
              child.material = defaultMaterial.clone();
            }
          });
          rootObject = obj;
        } else if (fmt === "3mf") {
          const group = new ThreeMFLoader().parse(buffer);
          group.traverse((child) => {
            if (child instanceof THREE.Mesh && (!child.material || child.material.name === THREE.Loader.DEFAULT_MATERIAL_NAME)) {
              child.material = defaultMaterial.clone();
            }
          });
          group.rotation.x = -Math.PI / 2;
          rootObject = group;
        } else if (fmt === "glb" || fmt === "gltf") {
          const gltf = await new GLTFLoader().parseAsync(buffer, "");
          const discovered: AssemblyPart[] = [];
          const nodeMap = new Map<string, THREE.Object3D>();
          const seenNodeIndices = new Set<number>();
          const associations = (
            gltf.parser as unknown as {
              associations?: Map<THREE.Object3D, { nodes?: number; meshes?: number }>;
            }
          )?.associations;

          const registerObject = (obj: THREE.Object3D, keyId: string, fallbackName: string) => {
            const rawName = obj.name || fallbackName;
            let colorHex: string | undefined;
            obj.traverse((sub) => {
              if (sub instanceof THREE.Mesh) {
                if (!sub.material) {
                  sub.material = defaultMaterial.clone();
                }
                if (!colorHex) {
                  const mat = Array.isArray(sub.material) ? sub.material[0] : sub.material;
                  if (mat && "color" in mat && mat.color instanceof THREE.Color) {
                    colorHex = `#${mat.color.getHexString()}`;
                  }
                }
              }
            });
            nodeMap.set(keyId, obj);
            if (!nodeMap.has(rawName)) {
              nodeMap.set(rawName, obj);
            }
            discovered.push({
              id: keyId,
              name: rawName,
              colorHex,
              visibleByDefault: true,
            });
          };

          let fallbackIdx = 0;
          gltf.scene.traverse((child) => {
            const assoc = associations?.get(child);
            if (assoc && typeof assoc.nodes === "number" && !seenNodeIndices.has(assoc.nodes)) {
              const isMeshNode =
                child instanceof THREE.Mesh ||
                typeof assoc.meshes === "number" ||
                (child instanceof THREE.Group &&
                  child.children.length > 0 &&
                  child.children.every(
                    (c) => c instanceof THREE.Mesh && associations?.get(c)?.nodes === undefined,
                  ));
              if (isMeshNode) {
                seenNodeIndices.add(assoc.nodes);
                registerObject(child, `node-${assoc.nodes}`, `Part ${discovered.length + 1}`);
                return;
              }
            }
            if (child instanceof THREE.Mesh) {
              if (!child.material) {
                child.material = defaultMaterial.clone();
              }
              if (seenNodeIndices.size === 0) {
                registerObject(child, `node-${fallbackIdx}`, `Part ${fallbackIdx + 1}`);
                fallbackIdx += 1;
              }
            }
          });

          partNodesRef.current = nodeMap;
          setSceneParts(discovered);
          setHiddenPartIds({});
          rootObject = gltf.scene;
        } else {
          throw new Error(`Interactive preview is not supported for .${fmt} yet`);
        }

        if (cancelled) return;
        modelGroup.clear();
        rootObject.traverse(node => { if (node instanceof THREE.Mesh) node.castShadow = true; });
        modelGroup.add(rootObject);
        frameObject(modelGroup);
        if (!context.isContextLost()) setStatus("ready");
      } catch (err) {
        if (!cancelled) {
          setStatus("error");
          setErrorMsg((err as Error).message);
        }
      }
    };

    void loadModel();

    let animId = 0;
    const schedule = () => {
      if (!animId && !cancelled) animId = requestAnimationFrame(animate);
    };
    const animate = () => {
      animId = 0;
      controls.update();
      renderer.render(scene, camera);
      placeLabel();
      if (controls.autoRotate && !context.isContextLost()) schedule();
    };
    invalidate.current = () => { renderer.shadowMap.needsUpdate = true; schedule(); };
    controls.addEventListener("change", schedule);
    schedule();

    const resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) {
        if (fit && !linkedCameras) {
          const scale = fit(w / h, camera.fov) / fit(camera.aspect, camera.fov);
          camera.position.sub(controls.target).multiplyScalar(scale).add(controls.target);
        }
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        schedule();
      }
    });
    resizeObserver.observe(container);

    return () => {
      cancelled = true;
      cancelAnimationFrame(animId);
      stage.dispose();
      invalidate.current = null;
      controls.removeEventListener("change", schedule);
      surface.removeEventListener("keydown", onKey);
      surface.removeEventListener("webglcontextlost", lost);
      surface.remove();
      resetViewRef.current = null;
      controlsRef.current = null;
      modelGroupRef.current = null;
      partNodesRef.current.clear();
      resizeObserver.disconnect();
      linkedCameras?.listeners.delete(receivePose);
      controls.removeEventListener("change", publishPose);
      canvas.removeEventListener("pointerdown", pointerDown);
      canvas.removeEventListener("pointerup", pointerUp);
      captureRef.current = null;
      drawMeasurementRef.current = null;
      disposeMeasurementLayer(measurementLayer);
      controls.dispose();
      modelGroup.traverse(node => {
        if (node instanceof THREE.Mesh) {
          node.geometry.dispose();
          for (const mat of Array.isArray(node.material) ? node.material : [node.material]) mat.dispose();
        }
      });
      defaultMaterial.dispose();
      grid.dispose();
      renderer.dispose();
    };
  }, [url, format, materialColor, linkedCameras, orgId, derivative, enableMeasurements]);

  useEffect(() => {
    const group = modelGroupRef.current;
    if (!group) return;
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const mat of mats) {
          if (!("wireframe" in mat)) continue;
          const source = originalMaterials.current.get(mat) ?? mat.clone();
          originalMaterials.current.set(mat, source);
          mat.copy(source);
          if (shading === "wireframe") {
            mat.wireframe = true;
            mat.color?.set(0x42dfc7);
            mat.emissive?.set(0x12685e);
          } else if (shading === "xray") {
            mat.transparent = true;
            mat.opacity *= 0.35;
            mat.depthWrite = false;
          }
          mat.needsUpdate = true;
        }
      }
    });
    invalidate.current?.();
  }, [shading, status]);

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = showGrid;
    invalidate.current?.();
  }, [showGrid]);

  useEffect(() => {
    measuringRef.current = measuring;
    if (controlsRef.current) controlsRef.current.autoRotate = autoRotate && !measuring;
    if (containerRef.current) containerRef.current.style.cursor = measuring ? "crosshair" : "";
    invalidate.current?.();
  }, [autoRotate, measuring]);

  useEffect(() => {
    if (status === "ready") drawMeasurementRef.current?.(currentMeasurement);
  }, [currentMeasurement, status]);

  useEffect(() => {
    const nodeMap = partNodesRef.current;
    if (nodeMap.size === 0) return;
    for (const part of effectiveParts) {
      const target = nodeMap.get(part.id) ?? nodeMap.get(part.name);
      if (target) {
        target.visible = !hiddenPartIds[part.id];
      }
    }
    invalidate.current?.();
  }, [hiddenPartIds, effectiveParts, status]);

  function pushMeasurement(edit: (value: Measurement) => Measurement) {
    setHistory(previous => ({
      index: previous.index + 1,
      values: [...previous.values.slice(0, previous.index + 1), edit(previous.values[previous.index]!)],
    }));
  }

  const formatLength = (size: number) =>
    ((size * millimetersPerUnit.current) / (measurementUnit === "in" ? 25.4 : 1)).toLocaleString(undefined, { maximumFractionDigits: 3 });
  // Print formats rotate Z-up geometry into the scene. Display width, depth, height.
  const dimensions = bounds && [bounds.x, bounds.z, bounds.y].map(formatLength).join(" × ");
  const distance = currentMeasurement.points.length === 2
    ? currentMeasurement.points[0]!.distanceTo(currentMeasurement.points[1]!) : null;

  const hiddenCount = effectiveParts.filter((p) => hiddenPartIds[p.id]).length;
  const togglePartVisibility = (partId: string) => {
    setHiddenPartIds((prev) => ({ ...prev, [partId]: !prev[partId] }));
  };

  return (
    <div
      className={`relative shrink-0 rounded-xl overflow-hidden border border-border bg-[#0d0f14] ${className}`}
    >
      <div ref={containerRef} className="w-full h-full min-h-[340px]" />

      <div ref={labelRef} data-testid="model-label" aria-hidden="true"
        className="pointer-events-none absolute -translate-x-1/2 -translate-y-full rounded border border-amber-300/60 bg-[#11161e]/95 px-2 py-1 font-mono text-[11px] tabular-nums text-amber-200 whitespace-nowrap empty:hidden">
        {distance !== null ? formatLength(distance) + " " + measurementUnit :
          currentMeasurement.showBounds && bounds ? dimensions + " " + measurementUnit : null}
      </div>
      {/* Viewport Control Bar */}
      <div className="absolute top-3 left-3 right-3 w-fit flex flex-wrap items-center gap-0.5 [&_button]:px-2 bg-card/90 backdrop-blur border border-border rounded-lg p-1 shadow-md">
        <Button
          size="sm"
          variant={shading === "solid" ? "primary" : "ghost"}
          onClick={() => setShading("solid")}
        >
          <Layers className="size-3.5" aria-hidden="true" />
          Solid
        </Button>
        <Button
          size="sm"
          variant={shading === "wireframe" ? "primary" : "ghost"}
          onClick={() => setShading("wireframe")}
        >
          Wire
        </Button>
        <Button
          size="sm"
          variant={shading === "xray" ? "primary" : "ghost"}
          onClick={() => setShading("xray")}
        >
          <Eye className="size-3.5" aria-hidden="true" />
          X-Ray
        </Button>
        <div className="w-px h-4 bg-border mx-0.5" />
        <Button
          size="icon"
          variant={showGrid ? "secondary" : "ghost"}
          onClick={() => setShowGrid((v) => !v)}
          aria-label="Toggle build plate grid"
          title="Toggle build plate grid"
        >
          <Grid3x3 className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          size="icon"
          variant={autoRotate ? "secondary" : "ghost"}
          disabled={Boolean(linkedCameras)}
          onClick={() => setAutoRotate((v) => !v)}
          aria-label={autoRotate ? "Pause turntable rotation" : "Start turntable rotation"}
          title={autoRotate ? "Pause turntable" : "Turntable rotate"}
        >
          {autoRotate ? (
            <Pause className="size-3.5" aria-hidden="true" />
          ) : (
            <Play className="size-3.5" aria-hidden="true" />
          )}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          onClick={() => resetViewRef.current?.()}
          aria-label="Reset camera"
          title="Reset camera"
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      {(measurementUnit || onScreenshot) && status === "ready" && (
        <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center gap-1 rounded-lg p-1 w-fit max-w-[calc(100%-1.5rem)] bg-card/95 border border-border">
          {measurementUnit && <>
            <Button size="sm" variant={measuring ? "primary" : "ghost"} aria-pressed={measuring}
              onClick={() => setMeasuring(value => !value)}><Ruler className="size-3.5" aria-hidden="true" />Measure</Button>
            <Button size="sm" variant={currentMeasurement.showBounds ? "primary" : "ghost"} aria-pressed={currentMeasurement.showBounds}
              onClick={() => pushMeasurement(value => ({ ...value, showBounds: !value.showBounds }))}>Bounds</Button>
            <Button size="sm" variant="ghost" disabled={history.index === 0}
              onClick={() => setHistory(value => ({ ...value, index: value.index - 1 }))}>Undo</Button>
            <Button size="sm" variant="ghost" disabled={history.index >= history.values.length - 1}
              onClick={() => setHistory(value => ({ ...value, index: value.index + 1 }))}>Redo</Button>
          </>}
          {onMeasure && distance !== null && distance > 0 && <Button size="sm" variant="outline"
            onClick={() => onMeasure(distance * millimetersPerUnit.current)}>Use distance</Button>}
          {onScreenshot && <Button size="icon" variant="ghost" aria-label="Save screenshot" title="Save screenshot"
            disabled={screenshotPending} onClick={() => captureRef.current?.(onScreenshot)}><Camera className="size-4" aria-hidden="true" /></Button>}
          {(measuring || distance !== null || currentMeasurement.showBounds) && (
            <div role="status" className="w-full px-2 py-1 text-xs font-mono text-foreground">
              {distance !== null ? <div>Distance {formatLength(distance)} {measurementUnit}</div> :
                measuring && <div>{currentMeasurement.points.length ? "Pick a second point" : "Pick a point on the model"}</div>}
              {currentMeasurement.showBounds && bounds && <div>Bounds {dimensions} {measurementUnit}</div>}
            </div>
          )}
        </div>
      )}

      {/* Assembly Parts Tree Overlay (STEP / IGES / FBX / multi-part GLB) */}
      {effectiveParts.length > 1 && (
        <div
          data-testid="assembly-parts-panel"
          className="absolute top-16 right-3 w-48 max-h-[45%] flex flex-col bg-card/90 backdrop-blur border border-border rounded-lg shadow-md overflow-hidden"
        >
          <div className="flex items-center justify-between gap-1 px-2.5 py-1.5 border-b border-border/70">
            <button
              type="button"
              onClick={() => setPartsOpen((v) => !v)}
              className="flex items-center gap-1.5 text-[11px] font-medium text-foreground hover:text-primary transition-colors min-w-0"
              aria-expanded={partsOpen}
            >
              {partsOpen ? (
                <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">
                Parts ({effectiveParts.length - hiddenCount}/{effectiveParts.length})
              </span>
            </button>
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setHiddenPartIds({})}
                className="text-[10px] font-medium text-primary hover:underline shrink-0"
              >
                Show all
              </button>
            )}
          </div>
          {partsOpen && (
            <div className="min-h-0 overflow-y-auto p-1 flex flex-col gap-0.5">
              {effectiveParts.map((part) => {
                const isHidden = Boolean(hiddenPartIds[part.id]);
                return (
                  <button
                    key={part.id}
                    type="button"
                    onClick={() => togglePartVisibility(part.id)}
                    aria-label={`${isHidden ? "Show" : "Hide"} ${part.name}`}
                    aria-pressed={!isHidden}
                    className={`flex items-center justify-between gap-2 px-2 py-1 rounded text-left text-[11px] transition-colors ${
                      isHidden
                        ? "text-muted-foreground/60 hover:bg-muted/40 line-through"
                        : "text-foreground hover:bg-muted/60"
                    }`}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="size-2.5 rounded-full shrink-0 border border-white/20"
                        style={{ backgroundColor: part.colorHex ?? materialColor }}
                      />
                      <span className="truncate">{part.name}</span>
                    </span>
                    {isHidden ? (
                      <EyeOff className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                    ) : (
                      <Eye className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {status === "loading" && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#0d0f14]/75 backdrop-blur-xs text-xs text-muted-foreground">
          Loading 3D geometry…
        </div>
      )}

      {status === "error" && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#0d0f14]/90 p-6 text-center">
          <div className="flex flex-col items-center gap-1">
            {thumbnailUrl && <img className="max-h-48 rounded-lg" src={thumbnailUrl} alt="Saved model preview" />}
            <p className="text-sm font-medium text-foreground">3D Preview Unavailable</p>
            <p className="text-xs text-muted-foreground">{errorMsg}</p>
          </div>
        </div>
      )}
    </div>
  );
}
