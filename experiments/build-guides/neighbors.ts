import { basename, dirname, extname } from "node:path/posix";

// Show the differing token. Do not infer whether the files are alternatives,
// complements, revisions or separate parts.
export function neighbors(paths: readonly string[]) {
  const groups = new Map<string, Map<string, string[]>>();
  for (const path of [...new Set(paths)].sort()) {
    const ext = extname(path);
    const words = basename(path, ext).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (words.length < 3) continue;
    for (const [index, word] of words.entries()) {
      const pattern = words.slice();
      pattern[index] = "*";
      const key = JSON.stringify([dirname(path), ext.toLowerCase(), pattern]);
      const group = groups.get(key) ?? new Map<string, string[]>();
      group.set(word, [...(group.get(word) ?? []), path]);
      groups.set(key, group);
    }
  }
  return [...groups.values()].filter(group => group.size > 1);
}
