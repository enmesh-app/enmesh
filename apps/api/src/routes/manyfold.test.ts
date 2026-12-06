import { describe, expect, it } from "vitest";
import { hasRequiredScopes, type AuthPrincipal } from "../auth/middleware.js";
import { extractUploadIdFromRef, parseTusUploadMetadata } from "./ingest-helpers.js";

function makeApiKeyPrincipal(scopes: string[]): AuthPrincipal {
  return {
    userId: "user-1",
    email: "maker@enmesh.app",
    name: "Maker",
    isInstanceAdmin: false,
    authMethod: "api_key",
    orgId: "11111111-1111-1111-1111-111111111111",
    orgRole: "admin",
    apiKeyScopes: scopes,
  };
}

describe("Manyfold v0 compatibility helpers", () => {
  it("decodes base64 Tus Upload-Metadata header pairs", () => {
    const encoded = Buffer.from("model.sc").toString("base64");
    const parsed = parseTusUploadMetadata(`filename ${encoded}, emptykey`);
    expect(parsed.filename).toBe("model.sc");
    expect(parsed.emptykey).toBe("");
  });

  it("extracts valid upload IDs from Manyfold file references", () => {
    expect(extractUploadIdFromRef("https://hub.example/upload/abc_123-XYZ")).toBe("abc_123-XYZ");
    expect(extractUploadIdFromRef("/upload/up_456")).toBe("up_456");
    expect(extractUploadIdFromRef("up_456")).toBe("up_456");

    expect(extractUploadIdFromRef("https://hub.example/upload/../escape")).toBeNull();
    expect(extractUploadIdFromRef("/models/123")).toBeNull();
    expect(extractUploadIdFromRef("")).toBeNull();
  });

  it("requires both upload and write scopes for Manyfold uploads", () => {
    expect(hasRequiredScopes(makeApiKeyPrincipal(["read"]), ["upload", "write"], "all")).toBe(false);
    expect(hasRequiredScopes(makeApiKeyPrincipal(["write"]), ["upload", "write"], "all")).toBe(false);
    expect(hasRequiredScopes(makeApiKeyPrincipal(["upload"]), ["upload", "write"], "all")).toBe(false);
    expect(hasRequiredScopes(makeApiKeyPrincipal(["upload", "write"]), ["upload", "write"], "all")).toBe(
      true,
    );
  });
});
