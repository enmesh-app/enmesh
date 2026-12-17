import { ImportPathSchema, type ImportMatch, type ImportPath as Path } from "@enmesh/shared";
import type { Model } from "./reader.js";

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
  const prefix = root.replaceAll("\\", "/").replace(/\/+$/, "");
  return models.map(model => {
    if (model.removed) return;
    const file = model.record.sourceFile;
    if (!file) return relativePath(model.filePath, root);
    if (file.format === "printstash" || (root && !prefix)) return;
    const path = prefix ? prefix + "/" + file.path : file.path;
    return ImportPathSchema.safeParse({ path, member: null }).data;
  });
}

function key(path: Path) {
  return JSON.stringify([path.path, path.member]);
}
export function review(models: Model[], paths: (Path | undefined)[], matches: ImportMatch[]) {
  // A PrintStash export has filenames, not library paths. Never match by basename.
  const byHash = models[0]?.record.sourceFile?.format === "printstash";
  const byKey = new Map<string, ImportMatch | null>();
  for (const match of matches) {
    const id = byHash ? match.sha256 : key(match);
    if (!id) continue;
    byKey.set(id, byKey.has(id) ? null : match);
  }
  const ids = models.map((model, i) => byHash ? model.record.sourceFile?.sha256 : paths[i] && key(paths[i]));
  const seen = new Set<string>();
  for (const id of ids) {
    if (!id) continue;
    if (seen.has(id)) byKey.set(id, null);
    seen.add(id);
  }
  return models.map((model, i) => {
    const id = ids[i];
    const match = id ? byKey.get(id) : undefined;
    const digest = model.record.sourceFile?.sha256;
    const reason = model.removed ? "Removed in Printventory" : !id ? "Outside folder or invalid path"
      : match === null ? (byHash ? "Ambiguous hash" : "Ambiguous path") : !match ? "No match" : match.imported ? "Already imported"
      : digest && digest !== match.sha256 ? "Hash mismatch"
      : model.size != null && model.size !== match.size ? "Size changed" : null;
    return { model, reason, match: reason ? null : match };
  });
}
