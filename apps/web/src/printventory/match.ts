import { ImportPathSchema, type ImportMatch, type ImportPreview } from "@enmesh/shared";
import type { Model } from "./reader.js";

type Path = ImportPreview["paths"][number];
export function suggestRoot(models: Model[]) {
  const parts = models.filter(m => !m.filePath.includes("://")).map(m => m.filePath.split("::")[0]!)
    .map(p => p.split("/").slice(0, -1));
  const root = parts[0] ?? [];
  for (const path of parts) {
    let n = 0;
    while (n < root.length && root[n] === path[n]) n++;
    root.length = n;
  }
  return root.join("/") || (root.length ? "/" : "");
}

function relativePath(file: string, root: string): Path | undefined {
  const prefix = root.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
  if (!root || file.includes("://") || !file.startsWith(prefix) || /(^|\/)\.{1,2}(\/|$)/.test(file)) return;
  const parts = file.slice(prefix.length).split("::");
  if (parts.length > 2) return;
  const parsed = ImportPathSchema.safeParse({ path: parts[0], member: parts[1] ?? null });
  if (parsed.success) return parsed.data;
}

export function mappedPaths(models: Model[], root: string) {
  return models.map(model => model.removed ? undefined : relativePath(model.filePath, root));
}

function key(path: Path) {
  return JSON.stringify([path.path, path.member]);
}
export function review(models: Model[], paths: (Path | undefined)[], matches: ImportMatch[]) {
  const byKey = new Map<string, ImportMatch | null>();
  for (const match of matches) {
    const id = key(match);
    byKey.set(id, byKey.has(id) ? null : match);
  }
  const seen = new Set<string>();
  for (const path of paths) {
    if (!path) continue;
    const id = key(path);
    if (seen.has(id)) byKey.set(id, null);
    seen.add(id);
  }
  return models.map((model, i) => {
    const path = paths[i];
    const match = path && byKey.get(key(path));
    const reason = model.removed ? "Removed in Printventory" : !path ? "Outside folder or invalid path"
      : match === null ? "Ambiguous path" : !match ? "No match" : match.imported ? "Already imported"
      : model.size != null && model.size !== match.size ? "Size changed" : null;
    return { model, reason, match: reason ? null : match };
  });
}
