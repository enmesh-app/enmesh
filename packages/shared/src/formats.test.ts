import { describe, expect, it } from "vitest";
import { FORMAT_FILTER_PRESETS, classifyFileFormat, detectFileFormat, getFormatBadge } from "./formats.js";

describe("CAD format badges and filters (#40)", () => {
  it("registers Rhino .3dm and Fusion .f3d/.f3z badges and filter presets", () => {
    expect(detectFileFormat("chassis.3dm")).toBe("3dm");
    expect(detectFileFormat("gearbox.f3d")).toBe("f3d");
    expect(detectFileFormat("assembly.f3z")).toBe("f3z");
    expect(classifyFileFormat("3dm")).toBe("cad");
    expect(classifyFileFormat("f3d")).toBe("cad");
    expect(classifyFileFormat("f3z")).toBe("cad");

    expect(getFormatBadge("3dm")).toMatchObject({
      label: "Rhino 3DM",
      shortLabel: "3DM",
      category: "cad",
      filterQuery: "format:3dm",
    });
    expect(getFormatBadge("f3d")).toMatchObject({
      label: "Fusion 360",
      shortLabel: "F3D",
      category: "cad",
      filterQuery: "format:f3d",
    });
    expect(getFormatBadge("f3z")).toMatchObject({
      label: "Fusion Archive",
      shortLabel: "F3Z",
      category: "cad",
      filterQuery: "format:f3z",
    });

    const presetFormats = FORMAT_FILTER_PRESETS.map((p) => p.format);
    expect(presetFormats).toContain("3dm");
    expect(presetFormats).toContain("f3d");
    expect(presetFormats).toContain("f3z");
  });
});
