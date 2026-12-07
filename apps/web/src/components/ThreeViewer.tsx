import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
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
  className?: string;
}

export function ThreeViewer({
  url,
  format,
  assemblyParts,
  measurementUnit,
  derivative,
  onScreenshot,
  screenshotPending,
  linkedCameras,
  orgId,
  defaultShading = "solid",
  defaultShowGrid = true,
  defaultAutoRotate = false,
  materialColor = "#2dd4bf",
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

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d0f14);

    const width = container.clientWidth || 640;
    const height = container.clientHeight || 420;

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 5000);
    camera.position.set(120, 95, 120);

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !linkedCameras;
    controls.dampingFactor = 0.08;
    controls.autoRotate = autoRotate;
    controls.autoRotateSpeed = 1.4;
    controlsRef.current = controls;

    // Studio 3-point lighting
    scene.add(new THREE.AmbientLight(0xdbeafe, 0.7));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
    keyLight.position.set(140, 210, 120);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x5eead4, 0.55);
    rimLight.position.set(-140, 80, -140);
    scene.add(rimLight);

    const grid = new THREE.GridHelper(256, 24, 0x363d4d, 0x202530);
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
    let receiving = false;
    drawMeasurementRef.current = (measurement) => {
      setBounds(drawMeasurement(measurementLayer, modelGroup, measurement, modelScale / 110));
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

    const frameObject = (object: THREE.Object3D) => {
      const box = new THREE.Box3().setFromObject(object);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 1);

      object.position.x -= center.x;
      object.position.z -= center.z;
      object.position.y -= box.min.y;

      const dist = maxDim * 1.75;
      camera.position.set(dist * 0.85, dist * 0.72, dist * 0.85);
      centerTarget.set(0, size.y * 0.45, 0);
      controls.target.copy(centerTarget);
      const initialPose = !modelScale && linkedCameras?.pose;
      modelScale = maxDim;
      if (initialPose) receivePose(initialPose);
      controls.update();
    };

    resetViewRef.current = () => {
      if (modelGroup.children.length > 0) {
        frameObject(modelGroup);
      }
    };

    let cancelled = false;
    setHistory({ index: 0, values: [emptyMeasurement()] });
    setMeasuring(false);
    setStatus("loading");
    setErrorMsg(null);

    const defaultMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(materialColor),
      metalness: 0.14,
      roughness: 0.4,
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
          const mesh = new THREE.Mesh(geom, defaultMaterial.clone());
          mesh.rotation.x = -Math.PI / 2;
          rootObject = mesh;
        } else if (fmt === "ply") {
          const geom = new PLYLoader().parse(buffer);
          geom.computeVertexNormals();
          const mesh = new THREE.Mesh(geom, defaultMaterial.clone());
          mesh.rotation.x = -Math.PI / 2;
          rootObject = mesh;
        } else if (fmt === "obj") {
          const text = new TextDecoder().decode(buffer);
          const obj = new OBJLoader().parse(text);
          obj.traverse((child) => {
            if (child instanceof THREE.Mesh) {
              child.material = defaultMaterial.clone();
            }
          });
          rootObject = obj;
        } else if (fmt === "3mf") {
          const group = new ThreeMFLoader().parse(buffer);
          group.traverse((child) => {
            if (child instanceof THREE.Mesh && !child.material) {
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
        modelGroup.add(rootObject);
        frameObject(modelGroup);
        setStatus("ready");
      } catch (err) {
        if (!cancelled) {
          setStatus("error");
          setErrorMsg((err as Error).message);
        }
      }
    };

    void loadModel();

    let animId = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);

    return () => {
      cancelled = true;
      cancelAnimationFrame(animId);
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
          if (mat instanceof THREE.MeshStandardMaterial || mat instanceof THREE.MeshPhongMaterial) {
            mat.wireframe = shading === "wireframe";
            mat.transparent = shading === "xray";
            mat.opacity = shading === "xray" ? 0.35 : 1.0;
            mat.depthWrite = shading !== "xray";
            mat.needsUpdate = true;
          }
        }
      }
    });
  }, [shading, status]);

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = showGrid;
  }, [showGrid]);

  useEffect(() => {
    measuringRef.current = measuring;
    if (controlsRef.current) controlsRef.current.autoRotate = autoRotate && !measuring;
    if (containerRef.current) containerRef.current.style.cursor = measuring ? "crosshair" : "";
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
  }, [hiddenPartIds, effectiveParts, status]);

  function pushMeasurement(edit: (value: Measurement) => Measurement) {
    setHistory(previous => ({
      index: previous.index + 1,
      values: [...previous.values.slice(0, previous.index + 1), edit(previous.values[previous.index]!)],
    }));
  }

  const formatLength = (size: number) =>
    ((size * millimetersPerUnit.current) / (measurementUnit === "in" ? 25.4 : 1)).toLocaleString(undefined, { maximumFractionDigits: 3 });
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

      {/* Viewport Control Bar */}
      <div className="absolute top-3 left-3 right-3 w-fit flex flex-wrap items-center gap-1 bg-card/90 backdrop-blur border border-border rounded-lg p-1 shadow-md">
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
          {onScreenshot && <Button size="icon" variant="ghost" aria-label="Save screenshot" title="Save screenshot"
            disabled={screenshotPending} onClick={() => captureRef.current?.(onScreenshot)}><Camera className="size-4" aria-hidden="true" /></Button>}
          {(measuring || distance !== null || currentMeasurement.showBounds) && (
            <div role="status" className="w-full px-2 py-1 text-xs font-mono text-foreground">
              {distance !== null ? <div>Distance {formatLength(distance)} {measurementUnit}</div> :
                measuring && <div>{currentMeasurement.points.length ? "Pick a second point" : "Pick a point on the model"}</div>}
              {currentMeasurement.showBounds && bounds && <div>Bounds {bounds.toArray().map(formatLength).join(" × ")} {measurementUnit}</div>}
            </div>
          )}
        </div>
      )}

      {/* Assembly Parts Tree Overlay (STEP / IGES / FBX / multi-part GLB) */}
      {effectiveParts.length > 1 && (
        <div
          data-testid="assembly-parts-panel"
          className="absolute top-3 right-3 w-56 max-h-[280px] flex flex-col bg-card/90 backdrop-blur border border-border rounded-lg shadow-md overflow-hidden"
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
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium text-foreground">3D Preview Unavailable</p>
            <p className="text-xs text-muted-foreground">{errorMsg}</p>
          </div>
        </div>
      )}
    </div>
  );
}
