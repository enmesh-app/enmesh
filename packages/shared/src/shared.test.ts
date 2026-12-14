import { describe, expect, it } from "vitest";
import {
  CreateSlicerTokenSchema,
  decisionModelEnabled,
  WorkspaceSettingsSchema,
  UpdateWorkspaceSettingsSchema,
  workspaceSettingsForV1,
  ManyfoldCreateModelSchema,
  PrintbuddyHandoffRequestSchema,
  StudioRevisionIngestJsonSchema,
  buildSlicerUri,
  classifyFileFormat,
  detectFileFormat,
  isCommercialAllowed,
  parseSearchQuery,
  SearchQueryASTSchema,
  slicerPrefers3mf,
} from "./index.js";

describe("@enmesh/shared", () => {
  it("parses catalog search tokens", () => {
    const ast = parseSearchQuery(
      'gridfinity "base plate" format:3mf -format:gcode tag:functional -tag:unsupported creator:"Zack Freedman" license:commercial in:archive is:multiplate',
    );
    expect(SearchQueryASTSchema.parse(JSON.parse(JSON.stringify(ast)))).toEqual(ast);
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
    expect(detectFileFormat("model.sc")).toBe("sc");
    expect(classifyFileFormat("sc")).toBe("cad");
    expect(detectFileFormat("legacy.FCStd")).toBe("fcstd");
    expect(classifyFileFormat("fcstd")).toBe("cad");
    expect(detectFileFormat("part.IGES")).toBe("iges");
    expect(classifyFileFormat("iges")).toBe("cad");
    expect(detectFileFormat("program.json")).toBe("json");
    expect(classifyFileFormat("json")).toBe("document");
    expect(detectFileFormat("program.py")).toBe("py");
    expect(classifyFileFormat("py")).toBe("document");
    expect(classifyFileFormat("zip")).toBe("archive");
  });

  it("validates Studio revision ingest and Manyfold create model payloads", () => {
    const ingest = StudioRevisionIngestJsonSchema.parse({
      projectId: "proj-01",
      projectName: "Gridfinity Cup",
      revisionId: "rev-02",
      parentRevisionId: "rev-01",
      cadEngine: "solidcraft",
      files: [
        { filename: "model.sc", contentBase64: "c2M=", role: "cad_source" },
        { filename: "model.step", contentBase64: "c3RlcA==", role: "cad_interchange" },
        { filename: "model.stl", contentBase64: "c3Rs", role: "preview_mesh" },
      ],
    });
    expect(ingest.cadEngine).toBe("solidcraft");
    expect(ingest.files).toHaveLength(3);

    const manyfold = ManyfoldCreateModelSchema.parse({
      name: "Bracket v3",
      files: [
        { id: "https://hub.example/upload/abc123", name: "model.sc" },
        { id: "https://hub.example/upload/def456", name: "model.stl" },
      ],
    });
    expect(manyfold.files).toHaveLength(2);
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
    expect(slicerPrefers3mf("bambustudio", "stl")).toBe(true);
    expect(slicerPrefers3mf("orcaslicer", "stl")).toBe(true);
    expect(slicerPrefers3mf("cura", "stl")).toBe(false);
    expect(slicerPrefers3mf("bambustudio", "3mf")).toBe(false);

    const tokenInput = CreateSlicerTokenSchema.parse({ slicer: "orcaslicer" });
    expect(tokenInput.ttlSeconds).toBe(300);

    const handoffInput = PrintbuddyHandoffRequestSchema.parse({ addToQueue: true });
    expect(handoffInput.reconcileOnly).toBe(false);
  });
});

describe("workspace decision model permissions", () => {
  it("requires separate consent even when workspace AI is on", () => {
    expect(WorkspaceSettingsSchema.parse({ aiEnabled: true }).aiLicenseTriageEnabled).toBe(false);
    expect(decisionModelEnabled({ jevLicenseTriageEnabled: true }, "aiLicenseTriageEnabled")).toBe(false);
  });

  it("preserves old opt-ins and lets either generation of client revoke them", () => {
    const legacy = { aiEnabled: true, jevLicenseTriageEnabled: true, jevThumbnailMatchingEnabled: false,
      jevPackClassificationEnabled: true, jevCreatorMatchingEnabled: true };
    const settings = WorkspaceSettingsSchema.parse(legacy);
    expect(workspaceSettingsForV1(settings)).toMatchObject(legacy);
    expect(settings).toMatchObject({ aiLicenseTriageEnabled: true, aiPackClassificationEnabled: true,
      aiCreatorMatchingEnabled: true, aiThumbnailMatchingEnabled: false });
    expect(UpdateWorkspaceSettingsSchema.parse({ description: "test" })).toEqual({ description: "test" });
    expect(UpdateWorkspaceSettingsSchema.safeParse({
      ...workspaceSettingsForV1(settings), jevLicenseTriageEnabled: false,
    }).success).toBe(false);
    for (const key of ["jevLicenseTriageEnabled", "aiLicenseTriageEnabled"]) {
      const patch = UpdateWorkspaceSettingsSchema.parse({ [key]: false });
      expect(patch).toEqual({ aiLicenseTriageEnabled: false });
      expect(decisionModelEnabled({ ...legacy, ...patch }, "aiLicenseTriageEnabled")).toBe(false);
      expect(WorkspaceSettingsSchema.parse({ ...legacy, ...patch }).aiLicenseTriageEnabled).toBe(false);
      expect(UpdateWorkspaceSettingsSchema.safeParse({ [key]: "true" }).success).toBe(false);
    }
  });
});
