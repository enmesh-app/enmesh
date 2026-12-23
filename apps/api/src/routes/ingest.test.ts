import { describe, expect, it } from "vitest";
import { hasRequiredScopes, type AuthPrincipal } from "../auth/middleware.js";
import {
  computeRevisionRequestHash,
  encodeStoragePathSegment,
  inferArtifactRole,
  sanitizeBundleFilename,
  shouldEnqueueGeometryJob,
  validateRevisionIdempotencyKey,
} from "./ingest-helpers.js";

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    userId: "user-1",
    email: "maker@enmesh.app",
    name: "Maker",
    isInstanceAdmin: false,
    authMethod: "api_key",
    orgId: "11111111-1111-1111-1111-111111111111",
    orgRole: "admin",
    apiKeyScopes: ["read", "write"],
    ...overrides,
  };
}

describe("Studio revision ingest helpers", () => {
  it("sanitizes valid bundle filenames and rejects traversal or unsupported extensions", () => {
    expect(sanitizeBundleFilename("model.sc")).toBe("model.sc");
    expect(sanitizeBundleFilename("Bracket v2.STEP")).toBe("Bracket v2.STEP");
    expect(sanitizeBundleFilename("plate.gcode.3mf")).toBe("plate.gcode.3mf");
    expect(sanitizeBundleFilename("program.json")).toBe("program.json");

    expect(sanitizeBundleFilename("../secret.stl")).toBeNull();
    expect(sanitizeBundleFilename("sub/dir/model.sc")).toBeNull();
    expect(sanitizeBundleFilename("sub\\model.sc")).toBeNull();
    expect(sanitizeBundleFilename(".hidden.stl")).toBeNull();
    expect(sanitizeBundleFilename("payload.exe")).toBeNull();
    expect(sanitizeBundleFilename("script.sh")).toBeNull();
    expect(sanitizeBundleFilename("")).toBeNull();
  });

  it("infers artifact roles and geometry job eligibility", () => {
    expect(inferArtifactRole("model.sc")).toBe("cad_source");
    expect(inferArtifactRole("legacy.FCStd")).toBe("cad_source");
    expect(inferArtifactRole("model.step")).toBe("cad_interchange");
    expect(inferArtifactRole("part.IGES")).toBe("cad_interchange");
    expect(inferArtifactRole("preview.stl")).toBe("preview_mesh");
    expect(inferArtifactRole("program.json")).toBe("program");
    expect(inferArtifactRole("plate.gcode.3mf")).toBe("gcode");
    expect(inferArtifactRole("notes.md")).toBe("attachment");

    expect(shouldEnqueueGeometryJob("stl", "mesh")).toBe(true);
    expect(shouldEnqueueGeometryJob("sc", "cad")).toBe(true);
    expect(shouldEnqueueGeometryJob("step", "cad")).toBe(true);
    expect(shouldEnqueueGeometryJob("fcstd", "cad")).toBe(false);
    expect(shouldEnqueueGeometryJob("zip", "archive")).toBe(true);
    expect(shouldEnqueueGeometryJob("json", "document")).toBe(false);
    expect(shouldEnqueueGeometryJob("gcode", "gcode")).toBe(true);
  });

  it("validates Idempotency-Key against projectId and revisionId", () => {
    expect(
      validateRevisionIdempotencyKey("enmesh-rev:proj-1:rev-002", "proj-1", "rev-002"),
    ).toEqual({ ok: true, key: "enmesh-rev:proj-1:rev-002" });

    expect(validateRevisionIdempotencyKey(undefined, "proj-1", "rev-002").ok).toBe(false);
    expect(
      validateRevisionIdempotencyKey("enmesh-rev:proj-1:rev-999", "proj-1", "rev-002").ok,
    ).toBe(false);
    expect(
      validateRevisionIdempotencyKey("enmesh-rev:proj/1:rev-002", "proj/1", "rev-002").ok,
    ).toBe(false);
    expect(validateRevisionIdempotencyKey("enmesh-rev:.:rev-1", ".", "rev-1").ok).toBe(false);
    expect(validateRevisionIdempotencyKey("enmesh-rev:..:rev-1", "..", "rev-1").ok).toBe(false);
    expect(validateRevisionIdempotencyKey("enmesh-rev:a..b:rev-1", "a..b", "rev-1").ok).toBe(false);
  });

  it("encodes project and revision segments without collisions", () => {
    expect(encodeStoragePathSegment("part")).not.toBe(encodeStoragePathSegment("-part"));
    expect(encodeStoragePathSegment("Part")).not.toBe(encodeStoragePathSegment("part"));
    expect(encodeStoragePathSegment("part")).toMatch(/^part-[0-9a-f]{16}$/);
  });

  it("computes deterministic revision request hashes regardless of file order", () => {
    const hashA = computeRevisionRequestHash("proj-1", "rev-1", [
      { filename: "model.sc", sha256: "aaa", sizeBytes: 10 },
      { filename: "model.stl", sha256: "bbb", sizeBytes: 20 },
    ]);
    const hashB = computeRevisionRequestHash("proj-1", "rev-1", [
      { filename: "model.stl", sha256: "bbb", sizeBytes: 20 },
      { filename: "model.sc", sha256: "aaa", sizeBytes: 10 },
    ]);
    const hashC = computeRevisionRequestHash("proj-1", "rev-1", [
      { filename: "model.stl", sha256: "ccc", sizeBytes: 20 },
      { filename: "model.sc", sha256: "aaa", sizeBytes: 10 },
    ]);
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashC);
  });

  it("enforces required API key and session scopes", () => {
    expect(hasRequiredScopes(makePrincipal({ apiKeyScopes: ["read"] }), ["write", "ingest"], "any")).toBe(
      false,
    );
    expect(hasRequiredScopes(makePrincipal({ apiKeyScopes: ["ingest"] }), ["write", "ingest"], "any")).toBe(
      true,
    );
    expect(hasRequiredScopes(makePrincipal({ apiKeyScopes: ["write"] }), ["write", "ingest"], "any")).toBe(
      true,
    );
    expect(hasRequiredScopes(makePrincipal({ authMethod: "session", orgRole: "viewer" }), ["write"], "any")).toBe(
      false,
    );
    expect(hasRequiredScopes(makePrincipal({ authMethod: "session", orgRole: "member" }), ["write"], "any")).toBe(
      true,
    );
  });
});
