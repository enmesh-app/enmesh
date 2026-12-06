export type FileCategory = "mesh" | "cad" | "archive" | "gcode" | "media" | "document" | "other";

export type SupportedFormat =
  | "stl"
  | "3mf"
  | "obj"
  | "glb"
  | "gltf"
  | "ply"
  | "step"
  | "stp"
  | "iges"
  | "igs"
  | "sc"
  | "fcstd"
  | "fbx"
  | "3dm"
  | "f3d"
  | "f3z"
  | "zip"
  | "rar"
  | "7z"
  | "tar"
  | "tgz"
  | "gcode"
  | "bgcode"
  | "png"
  | "jpg"
  | "jpeg"
  | "webp"
  | "pdf"
  | "md"
  | "txt"
  | "json"
  | "py"
  | "mp4"
  | "unknown";

const FORMAT_CATEGORIES: Record<SupportedFormat, FileCategory> = {
  stl: "mesh",
  "3mf": "mesh",
  obj: "mesh",
  glb: "mesh",
  gltf: "mesh",
  ply: "mesh",
  fbx: "mesh",
  step: "cad",
  stp: "cad",
  iges: "cad",
  igs: "cad",
  sc: "cad",
  fcstd: "cad",
  "3dm": "cad",
  f3d: "cad",
  f3z: "cad",
  zip: "archive",
  rar: "archive",
  "7z": "archive",
  tar: "archive",
  tgz: "archive",
  gcode: "gcode",
  bgcode: "gcode",
  png: "media",
  jpg: "media",
  jpeg: "media",
  webp: "media",
  mp4: "media",
  pdf: "document",
  md: "document",
  txt: "document",
  json: "document",
  py: "document",
  unknown: "other",
};

export function detectFileFormat(filename: string): SupportedFormat {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".tar.gz")) return "tgz";
  if (lower.endsWith(".gcode.3mf")) return "3mf";
  const lastDot = lower.lastIndexOf(".");
  if (lastDot === -1 || lastDot === lower.length - 1) return "unknown";
  const ext = lower.slice(lastDot + 1) as SupportedFormat;
  return ext in FORMAT_CATEGORIES ? ext : "unknown";
}

export function classifyFileFormat(format: string): FileCategory {
  const normalized = format.toLowerCase() as SupportedFormat;
  return FORMAT_CATEGORIES[normalized] ?? "other";
}

export function is3DViewableFormat(format: string): boolean {
  const normalized = format.toLowerCase();
  return ["stl", "3mf", "obj", "glb", "gltf", "ply"].includes(normalized);
}
