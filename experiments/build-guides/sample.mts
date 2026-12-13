import { execFileSync } from "node:child_process";
import { basename, extname } from "node:path/posix";
import { suggestPackRole } from "../../apps/api/src/ai/pack-roles.js";
import { neighbors } from "./neighbors.js";

const projects = [
  ["VoronDesign/Voron-Stealthburner", "1572a42e6df5d2f0ddf04a2145be4dc9c3693723"],
  ["Annex-Engineering/Quickdraw_Probe", "90ffc6ad86e9b21b09139dd89395dd152c9ed2ea"],
  ["josefadamcik/SofleKeyboard", "fb294f7c58d0f91c379a9ef339159d4d056643e9"],
  ["OpenAstroTech/OpenAstroTracker", "26ceb8111af01b75145f5f2c3d69e5deddb37b50"],
  ["TheRobotStudio/SO-ARM100", "141aea7bcac2744d92998e30268c413202a56f96"],
] as const;

function read(...args: string[]) {
  return execFileSync("gh", ["api", ...args], { encoding: "utf8" });
}

// Only inspect text and paths. Do not fetch models or follow links in a README.
const rows = projects.map(([project, revision]) => {
  const tree = JSON.parse(read(`repos/${project}/git/trees/${revision}?recursive=1`)) as {
    tree: { type: string; path: string }[]; truncated: boolean;
  };
  if (tree.truncated) throw Error(`Partial tree for ${project}`);
  const files = tree.tree.filter(item => item.type === "blob" && /\.(stl|3mf|obj|step|stp)$/i.test(item.path))
    .map(item => item.path);
  const readme = read(`repos/${project}/readme?ref=${revision}`, "-H", "Accept: application/vnd.github.raw+json");
  const names = new Map<string, number>();
  for (const file of files) names.set(basename(file), (names.get(basename(file)) ?? 0) + 1);
  const collisions = [...names.values()].filter(n => n > 1).length;
  const hints = files.filter(file => {
    const format = extname(file).slice(1).toLowerCase();
    return suggestPackRole(format, ["step", "stp"].includes(format) ? "cad" : "mesh", file, null);
  }).length;
  const linked = files.filter(file => readme.includes(`(${file})`) || readme.includes(`(/${file})`)).length;
  const named = files.filter(file => names.get(basename(file)) === 1 && readme.includes(basename(file))).length;
  const groups = neighbors(files);
  const related = new Set(groups.flatMap(group => [...group.values()].flat())).size;
  return { project, files: files.length, collisions, hints, linked, named, groups: groups.length, related };
});
console.table(rows);
