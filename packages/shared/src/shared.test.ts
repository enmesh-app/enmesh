import { describe, expect, it } from "vitest";
import {
  buildSlicerUri,
  classifyFileFormat,
  detectFileFormat,
  isCommercialAllowed,
  parseSearchQuery,
} from "./index.js";

describe("@enmesh/shared", () => {
  it("parses Meshory-style search query AST tokens", () => {
    const ast = parseSearchQuery(
      'gridfinity "base plate" format:3mf -format:gcode tag:functional -tag:unsupported creator:"Zack Freedman" license:commercial in:archive is:multiplate',
    );
    expect(ast.terms).toEqual(["gridfinity", "base plate"]);
    expect(ast.formats).toEqual(["3mf"]);
    expect(ast.excludedFormats).toEqual(["gcode"]);
    expect(ast.tags).toEqual(["functional"]);
    expect(ast.excludedTags).toEqual(["unsupported"]);
    expect(ast.creators).toEqual(["Zack Freedman"]);
    expect(ast.licenseFilter).toBe("commercial");
    expect(ast.inArchive).toBe(true);
    expect(ast.hasMultiPlate).toBe(true);
  });

  it("classifies 3D, CAD, archive, and companion media formats", () => {
    expect(detectFileFormat("Benchy.STL")).toBe("stl");
    expect(detectFileFormat("plate.gcode.3mf")).toBe("3mf");
    expect(detectFileFormat("pack.tar.gz")).toBe("tgz");
    expect(classifyFileFormat("stl")).toBe("mesh");
    expect(classifyFileFormat("step")).toBe("cad");
    expect(classifyFileFormat("zip")).toBe("archive");
  });

  it("evaluates commercial license permissions from explicit flag or SPDX", () => {
    expect(isCommercialAllowed(undefined, "CC-BY-4.0")).toBe(true);
    expect(isCommercialAllowed(undefined, "CC-BY-NC-4.0")).toBe(false);
    expect(isCommercialAllowed(true, "CC-BY-NC-4.0")).toBe(true);
    expect(isCommercialAllowed(undefined, "UNKNOWN")).toBeNull();
  });

  it("builds valid desktop slicer URI handoffs", () => {
    const uri = buildSlicerUri("orcaslicer", "https://enmesh.app/api/v1/files/123/download?token=abc");
    expect(uri).toBe(
      "orcaslicer://open?file=https%3A%2F%2Fenmesh.app%2Fapi%2Fv1%2Ffiles%2F123%2Fdownload%3Ftoken%3Dabc",
    );
  });
});
