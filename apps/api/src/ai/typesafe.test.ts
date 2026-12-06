import { LICENSE_TAXONOMY } from "@enmesh/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config.js";
import {
  RERANK_SHORTLIST_LIMIT,
  TypeSafeApiError,
  buildFileRerankRequest,
  buildLicenseTriageRequest,
  evaluateLicenseTriage,
  extractLicenseCandidates,
  rerankFileCandidates,
  triageLicenseDocument,
  type TypeSafeConfig,
} from "./typesafe.js";

const ACTIVE_CFG: TypeSafeConfig = {
  apiKey: "ts_test_key",
  baseUrl: "https://api.typesafe.ai",
  model: "jev-latest",
  rerankEnabled: true,
  licenseTriageEnabled: true,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function spdxProbMap(overrides: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of LICENSE_TAXONOMY) {
    out[item.spdx] = overrides[item.spdx] ?? 0;
  }
  return out;
}

describe("TypeSafe config and opt-in defaults", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("keeps rerank and license triage disabled by default", () => {
    delete process.env.TYPESAFE_API_KEY;
    delete process.env.ENMESH_TYPESAFE_RERANK;
    delete process.env.ENMESH_TYPESAFE_LICENSE_TRIAGE;
    const cfg = loadConfig();
    expect(cfg.typesafe.rerankEnabled).toBe(false);
    expect(cfg.typesafe.licenseTriageEnabled).toBe(false);
  });

  it("requires both API key and explicit flag to enable features", () => {
    process.env.TYPESAFE_API_KEY = "ts_test_only";
    delete process.env.ENMESH_TYPESAFE_RERANK;
    delete process.env.ENMESH_TYPESAFE_LICENSE_TRIAGE;
    expect(loadConfig().typesafe.rerankEnabled).toBe(false);
    expect(loadConfig().typesafe.licenseTriageEnabled).toBe(false);

    process.env.ENMESH_TYPESAFE_RERANK = "true";
    process.env.ENMESH_TYPESAFE_LICENSE_TRIAGE = "true";
    const enabled = loadConfig();
    expect(enabled.typesafe.rerankEnabled).toBe(true);
    expect(enabled.typesafe.licenseTriageEnabled).toBe(true);
  });
});

describe("TypeSafe search re-ranking", () => {
  it("caps shortlist at 30 candidates and preserves stable descending order", async () => {
    const candidates = Array.from({ length: 35 }, (_, idx) => ({
      id: `id-${idx}`,
      filename: idx === 2 ? "bracket_v2.stl" : idx === 1 ? "generic_bracket_pack.zip" : `clip_${idx}.stl`,
      relativePath: `workshop/item_${idx}`,
      innerPath: null,
      format: "stl",
      plateCount: 1,
      usageRights: "unverified",
      licenseSpdx: "UNKNOWN",
    }));

    const previewReq = buildFileRerankRequest(["cable", "bracket"], candidates, "jev-latest");
    expect(Object.keys(previewReq.questions)).toHaveLength(RERANK_SHORTLIST_LIMIT);
    expect(previewReq.state).toEqual({ query: "cable bracket" });

    const answers: Record<string, { type: "noul"; noul: number }> = {};
    for (let i = 0; i < RERANK_SHORTLIST_LIMIT; i++) {
      answers[`c_${i}`] = { type: "noul", noul: i === 2 ? 0.96 : i === 1 ? 0.62 : 0.62 };
    }

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.typesafe.ai/v1/systemone");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer ts_test_key");
      return jsonResponse({ model: "jev-1.14.0", answers });
    });

    const result = await rerankFileCandidates(ACTIVE_CFG, ["cable", "bracket"], candidates, mockFetch);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.items).toHaveLength(RERANK_SHORTLIST_LIMIT);
    expect(result.items[0]?.id).toBe("id-2");
    expect(result.items[1]?.id).toBe("id-0");
    expect(result.items[2]?.id).toBe("id-1");
    expect(result.scores[0]).toEqual({ id: "id-2", score: 0.96 });
  });

  it("throws TypeSafeApiError on HTTP 429 or malformed responses", async () => {
    const sample = [
      {
        id: "id-1",
        filename: "clip.stl",
        relativePath: "clip.stl",
        innerPath: null,
        format: "stl",
      },
    ];

    const rateLimited = vi.fn(async () => jsonResponse({ error: "rate limit" }, 429));
    await expect(
      rerankFileCandidates(ACTIVE_CFG, ["clip"], sample, rateLimited),
    ).rejects.toThrowError(TypeSafeApiError);

    const malformed = vi.fn(async () => jsonResponse({ answers: {} }));
    await expect(
      rerankFileCandidates(ACTIVE_CFG, ["clip"], sample, malformed),
    ).rejects.toThrowError(/missed Noul answer 'c_0'/);
  });
});

describe("TypeSafe confidence-aware license triage", () => {
  it("extracts verbatim URLs, SPDX hints, and dates without inventing values", () => {
    const doc = `
      These STL files are for personal prints only under CC BY-NC 4.0.
      Active PATREON Merchant Tier terms are managed at https://patreon.com/examplemaker/terms through 2027-01-31.
      See https://patreon.com/examplemaker/terms and Mar 15, 2027 for updates.
    `;
    const candidates = extractLicenseCandidates(doc);
    expect(candidates.urls).toEqual(["https://patreon.com/examplemaker/terms"]);
    expect(candidates.spdxMentions).toContain("CC BY-NC 4.0");
    expect(candidates.spdxMentions).toContain("PATREON");
    expect(candidates.dateSpans).toEqual(["2027-01-31", "Mar 15, 2027"]);

    const req = buildLicenseTriageRequest(doc, candidates, "jev-latest");
    expect(Object.keys(req.questions)).toContain("license_spdx");
    expect(Object.keys(req.questions)).toContain("has_grant_url");
    expect(Object.keys(req.questions)).not.toContain("grant_url");
  });

  it("auto-flags clear CC-BY-NC-4.0 personal restrictions and preserves verbatim single grant URL", () => {
    const candidates = extractLicenseCandidates(
      "Personal use only: https://creativecommons.org/licenses/by-nc/4.0/",
    );
    const decision = evaluateLicenseTriage(
      {
        has_license_terms: { type: "noul", noul: 0.97 },
        license_spdx: {
          type: "choice",
          choice: "CC-BY-NC-4.0",
          confidence: 0.95,
          probabilities: spdxProbMap({ "CC-BY-NC-4.0": 0.95, "CC-BY-NC-SA-4.0": 0.05 }),
        },
        allows_commercial_prints: { type: "noul", noul: 0.04 },
        requires_merchant_tier: { type: "noul", noul: 0.08 },
        forbids_file_redistribution: { type: "noul", noul: 0.88 },
        requires_attribution: { type: "noul", noul: 0.92 },
        has_grant_url: { type: "noul", noul: 0.93 },
      },
      candidates,
    );

    expect(decision.usageRights).toBe("personal_only");
    expect(decision.licenseSpdx).toBe("CC-BY-NC-4.0");
    expect(decision.attributionRequired).toBe(true);
    expect(decision.forbidsFileRedistribution).toBe(true);
    expect(decision.licenseGrantUrl).toBe("https://creativecommons.org/licenses/by-nc/4.0/");
    expect(decision.needsReview).toBe(false);
    expect(decision.reason).toBe("exact_restriction");
  });

  it("includes grant_url Choice when two or more candidate URLs appear", async () => {
    const doc =
      "Slice in OrcaSlicer (https://github.com/OrcaSlicer/OrcaSlicer). Commercial terms at https://patreon.com/examplemaker/terms.";
    const candidates = extractLicenseCandidates(doc);
    expect(candidates.urls).toHaveLength(2);
    const req = buildLicenseTriageRequest(doc, candidates, "jev-latest");
    expect(Object.keys(req.questions)).toContain("has_grant_url");
    expect(Object.keys(req.questions)).toContain("grant_url");

    const mockFetch = vi.fn(async () =>
      jsonResponse({
        model: "jev-1.14.0",
        answers: {
          has_license_terms: { type: "noul", noul: 0.95 },
          license_spdx: {
            type: "choice",
            choice: "ENMESH-COMMERCIAL-MERCHANT",
            confidence: 0.93,
            probabilities: spdxProbMap({ "ENMESH-COMMERCIAL-MERCHANT": 0.93 }),
          },
          allows_commercial_prints: { type: "noul", noul: 0.9 },
          requires_merchant_tier: { type: "noul", noul: 0.95 },
          forbids_file_redistribution: { type: "noul", noul: 0.85 },
          requires_attribution: { type: "noul", noul: 0.8 },
          has_grant_url: { type: "noul", noul: 0.94 },
          grant_url: {
            type: "choice",
            choice: "https://patreon.com/examplemaker/terms",
            confidence: 0.96,
            probabilities: {
              "https://github.com/OrcaSlicer/OrcaSlicer": 0.02,
              "https://patreon.com/examplemaker/terms": 0.98,
            },
          },
        },
      }),
    );

    const { triage } = await triageLicenseDocument(ACTIVE_CFG, doc, mockFetch);
    expect(triage.licenseGrantUrl).toBe("https://patreon.com/examplemaker/terms");
    expect(triage.needsReview).toBe(true);
  });

  it("rolls up split non-commercial probability mass to personal_only with UNKNOWN SPDX", () => {
    const decision = evaluateLicenseTriage(
      {
        has_license_terms: { type: "noul", noul: 0.94 },
        license_spdx: {
          type: "choice",
          choice: "CC-BY-NC-4.0",
          confidence: 0.48,
          probabilities: spdxProbMap({
            "CC-BY-NC-4.0": 0.48,
            "CC-BY-NC-SA-4.0": 0.31,
            "CC-BY-NC-ND-4.0": 0.14,
            "CC-BY-4.0": 0.07,
          }),
        },
        allows_commercial_prints: { type: "noul", noul: 0.05 },
        requires_merchant_tier: { type: "noul", noul: 0.10 },
        forbids_file_redistribution: { type: "noul", noul: 0.60 },
        requires_attribution: { type: "noul", noul: 0.85 },
      },
      { urls: [], spdxMentions: [], dateSpans: [] },
    );

    expect(decision.usageRights).toBe("personal_only");
    expect(decision.licenseSpdx).toBe("UNKNOWN");
    expect(decision.needsReview).toBe(false);
    expect(decision.reason).toBe("rolled_up_personal_only");
  });

  it("gates high-confidence commercial merchant grants behind manual confirmation", async () => {
    const mockFetch = vi.fn(async () =>
      jsonResponse({
        model: "jev-1.14.0",
        answers: {
          has_license_terms: { type: "noul", noul: 0.96 },
          license_spdx: {
            type: "choice",
            choice: "ENMESH-COMMERCIAL-MERCHANT",
            confidence: 0.94,
            probabilities: spdxProbMap({ "ENMESH-COMMERCIAL-MERCHANT": 0.94 }),
          },
          allows_commercial_prints: { type: "noul", noul: 0.92 },
          requires_merchant_tier: { type: "noul", noul: 0.95 },
          forbids_file_redistribution: { type: "noul", noul: 0.91 },
          requires_attribution: { type: "noul", noul: 0.89 },
          has_grant_url: { type: "noul", noul: 0.91 },
        },
      }),
    );

    const { triage } = await triageLicenseDocument(
      ACTIVE_CFG,
      "Sell prints while subscribed to Merchant Tier at https://patreon.com/makerclub",
      mockFetch,
    );

    expect(triage.usageRights).toBe("licensed");
    expect(triage.licenseSpdx).toBe("ENMESH-COMMERCIAL-MERCHANT");
    expect(triage.requiresMerchantTier).toBe(true);
    expect(triage.licenseGrantUrl).toBe("https://patreon.com/makerclub");
    expect(triage.needsReview).toBe(true);
    expect(triage.reason).toBe("commercial_requires_confirmation");
  });

  it("keeps non-license documents unverified and propagates API failures cleanly", async () => {
    const nonLicense = evaluateLicenseTriage(
      {
        has_license_terms: { type: "noul", noul: 0.12 },
        license_spdx: {
          type: "choice",
          choice: "UNKNOWN",
          confidence: 0.9,
          probabilities: spdxProbMap({ UNKNOWN: 0.9 }),
        },
        allows_commercial_prints: { type: "noul", noul: 0.5 },
        requires_merchant_tier: { type: "noul", noul: 0.1 },
        forbids_file_redistribution: { type: "noul", noul: 0.1 },
        requires_attribution: { type: "noul", noul: 0.1 },
      },
      { urls: [], spdxMentions: [], dateSpans: [] },
    );
    expect(nonLicense.usageRights).toBe("unverified");
    expect(nonLicense.needsReview).toBe(true);
    expect(nonLicense.reason).toBe("no_license_terms");

    const failingFetch = vi.fn(async () => jsonResponse({ error: "unavailable" }, 503));
    await expect(
      triageLicenseDocument(ACTIVE_CFG, "MIT License applies.", failingFetch),
    ).rejects.toThrowError(TypeSafeApiError);
  });
});
