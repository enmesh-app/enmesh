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

export interface FormatBadgeMeta {
  format: SupportedFormat;
  label: string;
  shortLabel: string;
  category: FileCategory;
  filterQuery: string;
}

export const FORMAT_BADGES: Partial<Record<SupportedFormat, FormatBadgeMeta>> = {
  stl: { format: "stl", label: "STL Mesh", shortLabel: "STL", category: "mesh", filterQuery: "format:stl" },
  "3mf": { format: "3mf", label: "3MF Project", shortLabel: "3MF", category: "mesh", filterQuery: "format:3mf" },
  obj: { format: "obj", label: "Wavefront OBJ", shortLabel: "OBJ", category: "mesh", filterQuery: "format:obj" },
  glb: { format: "glb", label: "glTF Binary", shortLabel: "GLB", category: "mesh", filterQuery: "format:glb" },
  ply: { format: "ply", label: "PLY Mesh", shortLabel: "PLY", category: "mesh", filterQuery: "format:ply" },
  fbx: { format: "fbx", label: "Autodesk FBX", shortLabel: "FBX", category: "mesh", filterQuery: "format:fbx" },
  step: { format: "step", label: "STEP CAD", shortLabel: "STEP", category: "cad", filterQuery: "format:step" },
  stp: { format: "stp", label: "STEP CAD", shortLabel: "STP", category: "cad", filterQuery: "format:stp" },
  iges: { format: "iges", label: "IGES CAD", shortLabel: "IGES", category: "cad", filterQuery: "format:iges" },
  igs: { format: "igs", label: "IGES CAD", shortLabel: "IGS", category: "cad", filterQuery: "format:igs" },
  "3dm": { format: "3dm", label: "Rhino 3DM", shortLabel: "3DM", category: "cad", filterQuery: "format:3dm" },
  f3d: { format: "f3d", label: "Fusion 360", shortLabel: "F3D", category: "cad", filterQuery: "format:f3d" },
  f3z: { format: "f3z", label: "Fusion Archive", shortLabel: "F3Z", category: "cad", filterQuery: "format:f3z" },
  sc: { format: "sc", label: "SolidCraft", shortLabel: "SC", category: "cad", filterQuery: "format:sc" },
  fcstd: { format: "fcstd", label: "FreeCAD", shortLabel: "FCSTD", category: "cad", filterQuery: "format:fcstd" },
};

export const FORMAT_FILTER_PRESETS: readonly FormatBadgeMeta[] = [
  FORMAT_BADGES.stl!,
  FORMAT_BADGES["3mf"]!,
  FORMAT_BADGES.obj!,
  FORMAT_BADGES.glb!,
  FORMAT_BADGES.fbx!,
  FORMAT_BADGES.step!,
  FORMAT_BADGES.iges!,
  FORMAT_BADGES["3dm"]!,
  FORMAT_BADGES.f3d!,
  FORMAT_BADGES.f3z!,
];

export function getFormatBadge(format: string): FormatBadgeMeta {
  const normalized = format.toLowerCase() as SupportedFormat;
  const known = FORMAT_BADGES[normalized];
  if (known) return known;
  return {
    format: normalized in FORMAT_CATEGORIES ? normalized : "unknown",
    label: format.toUpperCase(),
    shortLabel: format.toUpperCase(),
    category: classifyFileFormat(format),
    filterQuery: `format:${normalized}`,
  };
}

export function isGcodeFile(file: { format: string; filename: string }): boolean {
  return file.format === "gcode" || file.format === "bgcode" || file.filename.toLowerCase().endsWith(".gcode.3mf");
}

export function isSliceSource(file: { format: string; filename: string; category: string }): boolean {
  return (file.category === "mesh" || file.category === "cad") && !isGcodeFile(file);
}
