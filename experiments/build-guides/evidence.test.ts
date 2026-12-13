import { expect, it } from "vitest";
import { suggestPackRole } from "../../apps/api/src/ai/pack-roles.js";
import { neighbors } from "./neighbors.js";

it("groups differences without deciding whether a pair is required or optional", () => {
  const files = ["arm/base_left_v1.stl", "arm/base_right_v1.stl", "arm/base_left_v2.stl"];
  const groups = neighbors([...files, "arm/base_left_v1.step", "other/base_left_v1.stl", ...files]);
  expect(neighbors([...files].reverse())).toEqual(groups);
  expect(groups).toEqual([
    new Map([["left", [files[0]]], ["right", [files[1]]]]),
    new Map([["v1", [files[0]]], ["v2", [files[2]]]]),
  ]);
});

// A mention only links back to the text. A warning can name a file too.
function mentions(quote: string, paths: readonly string[]) {
  const index = new Map<string, string[]>();
  for (const path of paths) {
    const basename = path.split("/").at(-1)!;
    index.set(basename, [...(index.get(basename) ?? []), path]);
  }
  const links: string[] = [];
  const unresolved: string[] = [];
  for (const [name] of quote.matchAll(/(?<![\p{L}\p{N}_.\/-])[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.(?:stl|3mf|step)(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])/giu)) {
    const matches = index.get(name);
    if (matches?.length === 1) links.push(matches[0]!);
    else unresolved.push(name);
  }
  return { quote, links, unresolved };
}

const files = [
  "rev1/cover-v1.stl", "rev2/cover-v2.stl", "long/pin.stl", "short/pin.stl",
  "rack.step", "handle.3mf", "support.stl", "左.stl",
  ...Array.from({ length: 60 }, (_, i) => `insert-${i + 1}.stl`),
];

it("links literal references without choosing which file to print", () => {
  const cases: [string, string[], string[]][] = [
    ["Print cover-v1.stl twice.", ["rev1/cover-v1.stl"], []],
    ["Do not print cover-v1.stl.", ["rev1/cover-v1.stl"], []],
    ["Replace cover-v1.stl with cover-v2.stl.", ["rev1/cover-v1.stl", "rev2/cover-v2.stl"], []],
    ["See rack.step and handle.3mf.", ["rack.step", "handle.3mf"], []],
    ["Use insert-60.stl.", ["insert-60.stl"], []],
    ["左.stl", ["左.stl"], []],
    ["Use pin.stl here.", [], ["pin.stl"]],
    ["Fixed in cover-v3.stl.", [], ["cover-v3.stl"]],
    ["Print COVER-V2.STL.", [], ["COVER-V2.STL"]],
    ["The new one fits.", [], []],
    ["Use the 10 mm insert.", [], []],
    ["Yes.", [], []],
  ];
  for (const [quote, links, unresolved] of cases) {
    const expected = { quote, links, unresolved };
    expect(mentions(quote, files)).toEqual(expected);
    expect(mentions(quote, [...files].reverse())).toEqual(expected);
  }
  const limited = files.slice(0, 12);
  expect(mentions("Use insert-60.stl.", limited).links).toEqual([]);
  // One page can hide a collision, even when the visible name matches.
  expect(mentions("Use pin.stl.", files.filter(file => file !== "long/pin.stl")).links).toEqual(["short/pin.stl"]);
});

it("measures Hub's existing role hints on ambiguous names", () => {
  const cases = [
    ["readme.pdf", "license_or_docs"],
    ["render.png", "render_photo"],
    ["print.gcode.3mf", "slicer_project"],
    ["components/foot.stl", "assembly_component"],
    ["frame-presupported.stl", "presupported_variant"],
    ["figure-no-supports.stl", "unsupported_variant"],
    ["main/part.stl", null], // A folder name, role unknown.
    ["supported/platform.stl", null], // Could refer to printer compatibility.
    ["frame.stl", null],
    ["axle-v2.stl", null],
    ["left.3mf", null],
    ["supported/unsupported/arm.stl", null],
  ] as const;
  const counts = { supportedByLabel: 0, ambiguousHint: 0, noHint: 0 };
  for (const [path, label] of cases) {
    const role = suggestPackRole(path.split(".").at(-1)!, "mesh", path, null);
    if (!role) counts.noHint++;
    else if (role === label) counts.supportedByLabel++;
    else counts.ambiguousHint++;
  }
  expect(counts).toEqual({ supportedByLabel: 6, ambiguousHint: 2, noHint: 4 });
});
