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

function selectPassage(choice: string) {
  return { type: "choice", choice, confidence: 0.99, probabilities: { [choice]: 0.99 } };
}

const citedTerms = {
  conflicting_terms: { type: "noul", noul: 0.01 },
  cite_terms: selectPassage("p1"),
  cite_contrary: selectPassage("none"),
  cite_merchant: selectPassage("p1"),
  cite_redistribution: selectPassage("p1"),
  cite_attribution: selectPassage("p1"),
};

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
          ...citedTerms,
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
          ...citedTerms,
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

describe("license evidence", () => {
  const personal = {
    ...citedTerms,
    license_spdx: selectPassage("PROPRIETARY-PERSONAL"),
    has_license_terms: { type: "noul", noul: 0.98 },
    allows_commercial_prints: { type: "noul", noul: 0.02 },
    requires_merchant_tier: { type: "noul", noul: 0.02 },
    forbids_file_redistribution: { type: "noul", noul: 0.02 },
    requires_attribution: { type: "noul", noul: 0.02 },
  };
  it("finds terms beyond 12,000 characters and only cites the original text", async () => {
    const clause = "Personal use only. This license expires Mar 15, 2027.";
    const doc = "Fit tab A into B. ".repeat(1000) + clause;
    const mock = vi.fn(async () => jsonResponse({ answers: { ...personal, expiration: selectPassage("Mar 15, 2027") } }));
    const { triage, requestPayload } = await triageLicenseDocument(ACTIVE_CFG, doc, mock);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(requestPayload.state)).toContain(clause);
    expect(triage.licenseExpiresAt).toBe("2027-03-15");
    expect(triage.usageRights).toBe("personal_only");
    expect(triage.evidence[0]!.excerpt).toContain(clause);
    expect(doc).toContain(triage.evidence[0]!.excerpt);
  });

  it("shows opposing terms, even when the model assigns a high probability to one license", async () => {
    const grant = "You can sell prints of this model.";
    const ban = "Never sell prints of this model.";
    const doc = grant + "\n" + "Tighten the bolts. ".repeat(800) + "\n" + ban;
    const { triage } = await triageLicenseDocument(ACTIVE_CFG, doc, async () => jsonResponse({ answers: {
      ...personal, conflicting_terms: { type: "noul", noul: 0.99 }, cite_contrary: selectPassage("p2"),
    } }));
    expect(triage).toMatchObject({ reason: "conflicting_terms", usageRights: "unverified", licenseSpdx: "UNKNOWN", needsReview: true });
    expect(triage.evidence.map(e => e.excerpt)).toEqual([expect.stringContaining(grant), expect.stringContaining(ban)]);
    for (const item of triage.evidence) expect(doc).toContain(item.excerpt);
  });

  it.each(["p1", "none"])("cites a conditional print grant separately from a digital restriction (merchant selector: %s)", async (selector) => {
    const doc = "Active merchants can sell physical prints. Do not share digital files.";
    const { triage } = await triageLicenseDocument(ACTIVE_CFG, doc, async () => jsonResponse({ answers: {
      ...personal, license_spdx: selectPassage("ENMESH-COMMERCIAL-MERCHANT"), cite_merchant: selectPassage(selector),
      allows_commercial_prints: { type: "noul", noul: 0.95 },
      requires_merchant_tier: { type: "noul", noul: 0.97 },
      forbids_file_redistribution: { type: "noul", noul: 0.98 },
    } }));
    expect(triage).toMatchObject({ needsReview: true, reason: "commercial_requires_confirmation" });
    expect(triage.evidence).toContainEqual({ claim: "Merchant terms", excerpt: doc });
    expect(triage.evidence).toContainEqual({ claim: "No digital file sharing", excerpt: doc });
  });

  it("does not infer membership or credit requirements from the license category alone", async () => {
    const { triage } = await triageLicenseDocument(ACTIVE_CFG, "You may sell prints.", async () => jsonResponse({ answers: {
      ...personal, license_spdx: selectPassage("ENMESH-COMMERCIAL-MERCHANT"), cite_merchant: selectPassage("none"),
      allows_commercial_prints: { type: "noul", noul: 0.95 },
      requires_merchant_tier: { type: "noul", noul: 0.97 },
    } }));
    expect(triage.evidence).toEqual([{ claim: "License terms", excerpt: "You may sell prints." }]);
    expect(triage.needsReview).toBe(true);
  });

  it("rejects invented citations, withholds unsupported suggestions, and respects the server switch", async () => {
    const doc = "Personal use only.";
    const mock = vi.fn(async () => jsonResponse({ answers: { ...personal, cite_terms: selectPassage("p9") } }));
    await expect(triageLicenseDocument({ ...ACTIVE_CFG, licenseTriageEnabled: false }, doc, mock)).rejects.toThrow(TypeSafeApiError);
    expect(mock).not.toHaveBeenCalled();
    await expect(triageLicenseDocument(ACTIVE_CFG, doc, mock)).rejects.toThrow(TypeSafeApiError);
    const { triage } = await triageLicenseDocument(ACTIVE_CFG, doc, async () =>
      jsonResponse({ answers: { ...personal, cite_terms: selectPassage("none") } }));
    expect(triage.usageRights).toBe("unverified");
  });

  it("rejects invalid and ambiguous calendar dates and credential URLs", async () => {
    const { expirationDate } = await import("./license-evidence.js");
    expect(expirationDate("2027-02-29")).toBeNull();
    expect(expirationDate("02/03/2027")).toBeNull();
    expect(expirationDate("12/31/2027")).toBe("2027-12-31");
    expect(extractLicenseCandidates("https://user:pass@example.org/ https://%bad/").urls).toEqual([]);
  });
});
