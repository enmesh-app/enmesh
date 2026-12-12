import { LICENSE_TAXONOMY, type UsageRightsStatus } from "@enmesh/shared";
import { addEvidenceQuestions, citations, expirationDate, licensePassages } from "./license-evidence.js";
import { z } from "zod";

export const RERANK_SHORTLIST_LIMIT = 30;
export const LICENSE_SPDX_CONFIDENCE_MIN = 0.9;
export const LICENSE_GROUP_MASS_MIN = 0.85;
export const LICENSE_PRESENT_MIN = 0.7;
export const COMMERCIAL_BLOCK_MAX = 0.15;
export const GRANT_URL_MIN = 0.7;

const MAX_URL_CANDIDATES = 10;

export class TypeSafeApiError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "TypeSafeApiError";
    this.statusCode = statusCode;
  }
}

export interface TypeSafeConfig {
  apiKey?: string;
  baseUrl: string;
  model: string;
  rerankEnabled: boolean;
  licenseTriageEnabled: boolean;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

type SystemOneQuestion = {
  type: "noul" | "choice";
  instructions: unknown;
  criteria?: Record<string, string>;
} | {
  type: "score";
  instructions: string;
  criteria: string[];
};

export interface SystemOneRequestBody {
  model: string;
  state: Record<string, unknown>;
  questions: Record<string, SystemOneQuestion>;
  assets?: Record<string, { type: "image"; format: "jpg"; data_base64: string }>;
}

interface RawNoulAnswer {
  type: "noul";
  noul: number;
}

interface RawChoiceAnswer {
  type: "choice";
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
}

interface RawScoreAnswer {
  type: "score";
  score: number;
  confidence: number;
}

export type RawAnswer = RawNoulAnswer | RawChoiceAnswer | RawScoreAnswer;

const threeLevelScoreSchema = z.object({
  type: z.literal("score"),
  score: z.number().min(0).max(2),
  confidence: z.number().min(0).max(1),
});

export function readThreeLevelScore(answers: Record<string, unknown>, key: string) {
  const result = threeLevelScoreSchema.safeParse(answers[key]);
  if (!result.success) throw new TypeSafeApiError("TypeSafe returned an invalid score.");
  return result.data;
}

export interface SystemOneResponseBody {
  model?: string;
  answers: Record<string, RawAnswer>;
}

function validateBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new TypeSafeApiError("TYPESAFE_BASE_URL is not a valid URL.");
  }
  const isLoopback =
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  if (
    (parsed.protocol !== "https:" && !isLoopback) ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    (parsed.pathname !== "/" && parsed.pathname !== "") ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new TypeSafeApiError("TYPESAFE_BASE_URL must be an HTTPS or loopback origin.");
  }
  return trimmed;
}

export function readNoul(answers: Record<string, unknown>, key: string): number {
  const entry = answers[key];
  if (!entry || typeof entry !== "object") {
    throw new TypeSafeApiError(`TypeSafe response missed Noul answer '${key}'.`);
  }
  const record = entry as Record<string, unknown>;
  if (
    record.type !== "noul" ||
    typeof record.noul !== "number" ||
    !Number.isFinite(record.noul) ||
    record.noul < 0 ||
    record.noul > 1
  ) {
    throw new TypeSafeApiError(`TypeSafe Noul '${key}' returned an invalid probability.`);
  }
  return record.noul;
}

export function readChoice(
  answers: Record<string, unknown>,
  key: string,
  allowed: readonly string[],
): RawChoiceAnswer {
  const entry = answers[key];
  if (!entry || typeof entry !== "object") {
    throw new TypeSafeApiError(`TypeSafe response missed Choice answer '${key}'.`);
  }
  const record = entry as Record<string, unknown>;
  if (
    record.type !== "choice" ||
    typeof record.choice !== "string" ||
    !allowed.includes(record.choice) ||
    typeof record.confidence !== "number" ||
    !Number.isFinite(record.confidence) ||
    record.confidence < 0 ||
    record.confidence > 1 ||
    !record.probabilities ||
    typeof record.probabilities !== "object"
  ) {
    throw new TypeSafeApiError(`TypeSafe Choice '${key}' returned invalid answer data.`);
  }
  const probs: Record<string, number> = {};
  for (const [opt, rawVal] of Object.entries(record.probabilities as Record<string, unknown>)) {
    if (typeof rawVal !== "number" || !Number.isFinite(rawVal) || rawVal < 0 || rawVal > 1) {
      throw new TypeSafeApiError(`TypeSafe Choice '${key}' returned an invalid distribution.`);
    }
    probs[opt] = rawVal;
  }
  if (typeof probs[record.choice] !== "number") {
    throw new TypeSafeApiError(`TypeSafe Choice '${key}' missed the winning probability.`);
  }
  return {
    type: "choice",
    choice: record.choice,
    confidence: record.confidence,
    probabilities: probs,
  };
}

export async function callSystemOne(
  cfg: TypeSafeConfig,
  body: SystemOneRequestBody,
  fetchImpl: FetchLike = fetch,
): Promise<SystemOneResponseBody> {
  const apiKey = cfg.apiKey?.trim();
  if (!apiKey) {
    throw new TypeSafeApiError("Set TYPESAFE_API_KEY on the server before calling TypeSafe.");
  }
  const origin = validateBaseUrl(cfg.baseUrl);
  let res: Response;
  try {
    res = await fetchImpl(`${origin}/v1/systemone`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(body.assets ? { "TypeSafe-Danger-Zone-Images": "true" } : {}),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "network error";
    throw new TypeSafeApiError(`TypeSafe request failed: ${message}`);
  }

  if (!res.ok) {
    throw new TypeSafeApiError(`TypeSafe rejected the request (HTTP ${res.status}).`, res.status);
  }

  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    throw new TypeSafeApiError("TypeSafe returned unreadable JSON.");
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !(parsed as Record<string, unknown>).answers ||
    typeof (parsed as Record<string, unknown>).answers !== "object"
  ) {
    throw new TypeSafeApiError("TypeSafe returned a malformed response body.");
  }
  return parsed as SystemOneResponseBody;
}

export interface RerankCandidate {
  id: string;
  filename: string;
  relativePath: string;
  innerPath: string | null;
  format: string;
  plateCount?: number | null;
  usageRights?: string | null;
  licenseSpdx?: string | null;
}

export interface RerankResult<T extends RerankCandidate> {
  items: T[];
  scores: Array<{ id: string; score: number }>;
  requestPayload: SystemOneRequestBody | null;
}

export function buildFileRerankRequest(
  queryTerms: readonly string[],
  candidates: readonly RerankCandidate[],
  model: string,
): SystemOneRequestBody {
  const shortlist = candidates.slice(0, RERANK_SHORTLIST_LIMIT);
  const questions: Record<string, SystemOneQuestion> = {};

  shortlist.forEach((candidate, idx) => {
    questions[`c_${idx}`] = {
      type: "noul",
      instructions: {
        question: "Does this 3D library file match the maker search query?",
        candidate: {
          filename: candidate.filename,
          relative_path: candidate.relativePath,
          inner_path: candidate.innerPath,
          format: candidate.format,
          plate_count: candidate.plateCount ?? null,
          usage_rights: candidate.usageRights ?? null,
          license_spdx: candidate.licenseSpdx ?? null,
        },
      },
      criteria: {
        true: "The file name, folder path, format, or model context directly fits the query terms.",
        false: "The file only shares an incidental substring or belongs to a different kind of part.",
      },
    };
  });

  return {
    model,
    state: { query: queryTerms.join(" ").trim() },
    questions,
  };
}

export async function rerankFileCandidates<T extends RerankCandidate>(
  cfg: TypeSafeConfig,
  queryTerms: readonly string[],
  candidates: readonly T[],
  fetchImpl: FetchLike = fetch,
): Promise<RerankResult<T>> {
  const shortlist = candidates.slice(0, RERANK_SHORTLIST_LIMIT);
  if (shortlist.length === 0) {
    return { items: [], scores: [], requestPayload: null };
  }

  const requestPayload = buildFileRerankRequest(queryTerms, shortlist, cfg.model);
  const response = await callSystemOne(cfg, requestPayload, fetchImpl);
  const answers = response.answers as Record<string, unknown>;

  const scored = shortlist.map((item, idx) => ({
    item,
    idx,
    score: readNoul(answers, `c_${idx}`),
  }));

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

  return {
    items: scored.map((entry) => entry.item),
    scores: scored.map((entry) => ({ id: entry.item.id, score: entry.score })),
    requestPayload,
  };
}

export interface ExtractedLicenseCandidates {
  urls: string[];
  spdxMentions: string[];
  dateSpans: string[];
}

export function extractLicenseCandidates(rawText: string): ExtractedLicenseCandidates {
  const urlMatches = rawText.match(/https?:\/\/[^\s"'<>)\]]+/gi) ?? [];
  const spdxMatches =
    rawText.match(
      /\b(?:CC0(?:[\s-]?1\.0)?|CC[\s-]?BY(?:[\s-]?NC)?(?:[\s-]?SA|[\s-]?ND)?(?:[\s-]?4\.0|[\s-]?3\.0)?|MIT|GPL[\w.-]*|PROPRIETARY[\w-]*|PATREON|TRIBES|MERCHANT\s+TIER|COMMERCIAL)\b/gi,
    ) ?? [];
  const dateMatches =
    rawText.match(
      /\b(?:\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{4})\b/gi,
    ) ?? [];

  const dedupe = (items: string[], caseInsensitive = false): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of items) {
      const cleaned = raw.replace(/[.,;:!?]+$/, "").trim();
      const key = caseInsensitive ? cleaned.toLowerCase() : cleaned;
      if (cleaned && !seen.has(key)) {
        seen.add(key);
        out.push(cleaned);
      }
    }
    return out;
  };

  return {
    urls: dedupe(urlMatches).filter(url => {
      if (url.length > 2048 || !z.url({ protocol: /^https?$/ }).safeParse(url).success) return false;
      const parsed = new URL(url);
      return !parsed.username && !parsed.password;
    }).slice(0, MAX_URL_CANDIDATES),
    spdxMentions: dedupe(spdxMatches, true).filter(span => span.length <= 64).slice(0, 12),
    dateSpans: dedupe(dateMatches, true).filter(span => span.length <= 32).slice(0, 12),
  };
}

export function buildLicenseTriageRequest(
  rawText: string,
  candidates: ExtractedLicenseCandidates,
  model: string,
): SystemOneRequestBody {
  const spdxCriteria: Record<string, string> = {};
  for (const item of LICENSE_TAXONOMY) {
    spdxCriteria[item.spdx] = `${item.label}: ${item.summary}`;
  }

  const passages = licensePassages(rawText);
  const state: Record<string, unknown> = {
    document_text: passages,
    candidate_spdx_mentions: candidates.spdxMentions.slice(0, 12),
    candidate_dates: candidates.dateSpans.slice(0, 12),
  };

  const questions: Record<string, SystemOneQuestion> = {
    has_license_terms: {
      type: "noul",
      instructions: "Does `document_text` state license terms, usage rights, or print restrictions?",
      criteria: {
        true: "Mentions a license name, commercial sale rules, attribution rules, or personal-use limits.",
        false: "Contains only print instructions, hardware notes, or assembly text with no license terms.",
      },
    },
    license_spdx: {
      type: "choice",
      instructions: "Which license definition matches `document_text` best?",
      criteria: spdxCriteria,
    },
    allows_commercial_prints: {
      type: "noul",
      instructions: "Does `document_text` allow selling physical 3D prints made from the files?",
      criteria: {
        true: "Permits selling physical prints openly or under an active creator merchant tier.",
        false: "Prohibits commercial sales or limits use to personal prints only.",
      },
    },
    requires_merchant_tier: {
      type: "noul",
      instructions:
        "Does commercial print permission in `document_text` depend on an active Patreon, Tribes, or merchant subscription?",
      criteria: {
        true: "States that selling prints requires an active paid creator tier or membership.",
        false: "Either allows commercial prints openly or bans commercial prints completely.",
      },
    },
    forbids_file_redistribution: {
      type: "noul",
      instructions: "Does `document_text` forbid sharing, reselling, or redistributing digital files?",
      criteria: {
        true: "States that STL, 3MF, or archive files may not be shared or resold.",
        false: "Does not forbid file redistribution or allows open sharing.",
      },
    },
    requires_attribution: {
      type: "noul",
      instructions: "Does `document_text` require crediting or attributing the original creator?",
      criteria: {
        true: "Asks users or sellers to credit the author or link back to the original creator.",
        false: "States no attribution requirement or waives credit.",
      },
    },
  };

  addEvidenceQuestions(questions, passages, candidates.dateSpans);
  if (candidates.urls.length > 0) {
    const cappedUrls = candidates.urls.slice(0, MAX_URL_CANDIDATES);
    state.candidate_urls = cappedUrls;
    questions.has_grant_url = {
      type: "noul",
      instructions:
        cappedUrls.length === 1
          ? `Is ${cappedUrls[0]} a license deed, commercial terms page, or creator merchant tier URL?`
          : "Is one of `candidate_urls` a license deed, commercial terms page, or creator merchant tier URL?",
      criteria: {
        true: "At least one candidate URL points to license terms or merchant authorization.",
        false: "The URLs are unrelated product links, slicer downloads, or social profiles.",
      },
    };
    if (cappedUrls.length >= 2) {
      const urlCriteria: Record<string, string> = {};
      for (const url of cappedUrls) {
        urlCriteria[url] = `Verbatim license or merchant grant URL found in the document: ${url}`;
      }
      questions.grant_url = {
        type: "choice",
        instructions: "Pick the exact license or commercial grant URL from `candidate_urls`.",
        criteria: urlCriteria,
      };
    }
  }

  return { model, state, questions };
}

export interface LicenseTriageDecision {
  usageRights: UsageRightsStatus;
  licenseSpdx: string;
  attributionRequired: boolean;
  requiresMerchantTier: boolean;
  forbidsFileRedistribution: boolean;
  licenseGrantUrl: string | null;
  needsReview: boolean;
  confidence: number;
  reason: string;
}

export function evaluateLicenseTriage(
  answers: Record<string, unknown>,
  candidates: ExtractedLicenseCandidates,
): LicenseTriageDecision {
  const hasTerms = readNoul(answers, "has_license_terms");
  const allowsCommercial = readNoul(answers, "allows_commercial_prints");
  const requiresMerchantTier = readNoul(answers, "requires_merchant_tier") >= 0.7;
  const forbidsFileRedistribution = readNoul(answers, "forbids_file_redistribution") >= 0.7;
  const attributionRequired = readNoul(answers, "requires_attribution") >= 0.7;

  const allowedSpdx = LICENSE_TAXONOMY.map((item) => item.spdx);
  const spdxChoice = readChoice(answers, "license_spdx", allowedSpdx);

  let licenseGrantUrl: string | null = null;
  if (candidates.urls.length === 1) {
    const hasGrantUrl = readNoul(answers, "has_grant_url");
    if (hasGrantUrl >= GRANT_URL_MIN) {
      licenseGrantUrl = candidates.urls[0] ?? null;
    }
  } else if (candidates.urls.length >= 2) {
    const cappedUrls = candidates.urls.slice(0, MAX_URL_CANDIDATES);
    const hasGrantUrl = readNoul(answers, "has_grant_url");
    const urlChoice = readChoice(answers, "grant_url", cappedUrls);
    if (
      hasGrantUrl >= GRANT_URL_MIN &&
      (urlChoice.probabilities[urlChoice.choice] ?? 0) >= GRANT_URL_MIN
    ) {
      licenseGrantUrl = urlChoice.choice;
    }
  }

  if (hasTerms < LICENSE_PRESENT_MIN) {
    return {
      usageRights: "unverified",
      licenseSpdx: "UNKNOWN",
      attributionRequired: false,
      requiresMerchantTier: false,
      forbidsFileRedistribution: false,
      licenseGrantUrl: null,
      needsReview: true,
      confidence: spdxChoice.confidence,
      reason: "no_license_terms",
    };
  }

  const pickedDef = LICENSE_TAXONOMY.find((item) => item.spdx === spdxChoice.choice);

  if (spdxChoice.confidence > LICENSE_SPDX_CONFIDENCE_MIN && pickedDef && pickedDef.spdx !== "UNKNOWN") {
    const rights = pickedDef.defaultUsageRights;
    if (rights === "owned" || rights === "licensed") {
      return {
        usageRights: rights,
        licenseSpdx: pickedDef.spdx,
        attributionRequired: attributionRequired || pickedDef.attributionRequired,
        requiresMerchantTier:
          requiresMerchantTier || pickedDef.spdx === "ENMESH-COMMERCIAL-MERCHANT",
        forbidsFileRedistribution,
        licenseGrantUrl,
        needsReview: true,
        confidence: spdxChoice.confidence,
        reason: "commercial_requires_confirmation",
      };
    }

    const clearNonCommercial = allowsCommercial <= COMMERCIAL_BLOCK_MAX;
    return {
      usageRights: clearNonCommercial ? rights : "unverified",
      licenseSpdx: clearNonCommercial ? pickedDef.spdx : "UNKNOWN",
      attributionRequired: attributionRequired || pickedDef.attributionRequired,
      requiresMerchantTier,
      forbidsFileRedistribution,
      licenseGrantUrl,
      needsReview: !clearNonCommercial,
      confidence: spdxChoice.confidence,
      reason: clearNonCommercial ? "exact_restriction" : "conflicting_commercial_signal",
    };
  }

  const personalMass = LICENSE_TAXONOMY.filter((item) => item.defaultUsageRights === "personal_only")
    .reduce((sum, item) => sum + (spdxChoice.probabilities[item.spdx] ?? 0), 0);

  if (personalMass > LICENSE_GROUP_MASS_MIN && allowsCommercial <= COMMERCIAL_BLOCK_MAX) {
    return {
      usageRights: "personal_only",
      licenseSpdx: "UNKNOWN",
      attributionRequired,
      requiresMerchantTier,
      forbidsFileRedistribution,
      licenseGrantUrl,
      needsReview: false,
      confidence: spdxChoice.confidence,
      reason: "rolled_up_personal_only",
    };
  }

  return {
    usageRights: "unverified",
    licenseSpdx: "UNKNOWN",
    attributionRequired,
    requiresMerchantTier,
    forbidsFileRedistribution,
    licenseGrantUrl,
    needsReview: true,
    confidence: spdxChoice.confidence,
    reason: "ambiguous_terms",
  };
}

export async function triageLicenseDocument(
  cfg: TypeSafeConfig,
  rawText: string,
  fetchImpl: FetchLike = fetch,
) {
  if (!cfg.licenseTriageEnabled) throw new TypeSafeApiError("License review is off on this server.");
  const candidates = extractLicenseCandidates(rawText);
  const requestPayload = buildLicenseTriageRequest(rawText, candidates, cfg.model);
  const { answers } = await callSystemOne(cfg, requestPayload, fetchImpl);
  const triage = evaluateLicenseTriage(answers, candidates);
  const passages = requestPayload.state.document_text as Record<string, string>;
  const conflict = readNoul(answers, "conflicting_terms") >= LICENSE_PRESENT_MIN;
  const evidence: Array<{ claim: string; excerpt: string }> = [];
  const excerpts = new Map<string, string>();
  for (const key of Object.keys(citations)) {
    const answer = readChoice(answers, `cite_${key}`, ["none", ...Object.keys(passages)]);
    if (answer.choice !== "none") excerpts.set(key, passages[answer.choice]!);
  }
  const cite = (key: string, claim: string) => {
    const excerpt = excerpts.get(key);
    if (excerpt) evidence.push({ claim, excerpt });
    return Boolean(excerpt);
  };
  let licenseExpiresAt: string | null = null;
  if (candidates.dateSpans.length) {
    const date = readChoice(answers, "expiration", ["none", ...candidates.dateSpans]);
    if (date.confidence >= LICENSE_PRESENT_MIN) licenseExpiresAt = expirationDate(date.choice);
  }

  if (conflict || triage.reason === "conflicting_commercial_signal") {
    triage.usageRights = "unverified";
    triage.licenseSpdx = "UNKNOWN";
    triage.needsReview = true;
    triage.reason = "conflicting_terms";
    cite("terms", "License terms");
    cite("contrary", "Conflicting terms");
    // Do not hide a conflicting clause when a selector abstains or repeats a passage.
    if (new Set(evidence.map(item => item.excerpt)).size < 2) {
      evidence.length = 0;
      for (const excerpt of Object.values(passages)) evidence.push({ claim: "Compare terms", excerpt });
    }
  } else if (triage.reason !== "no_license_terms") {
    if (!cite("terms", "License terms")) {
      triage.usageRights = "unverified";
      triage.licenseSpdx = "UNKNOWN";
      triage.reason = "missing_evidence";
      triage.needsReview = true;
    }
    // Jev can cite the grant but abstain on a separate merchant citation.
    // Reuse the grant only when both merchant decisions agree and the text names the tier.
    const terms = excerpts.get("terms");
    if (!excerpts.has("merchant") && triage.licenseSpdx === "ENMESH-COMMERCIAL-MERCHANT" &&
      readNoul(answers, "requires_merchant_tier") >= LICENSE_PRESENT_MIN &&
      terms && /\b(?:merchants?|subscribers?|subscription|membership)\b/i.test(terms)) {
      excerpts.set("merchant", terms);
    }
    triage.requiresMerchantTier &&= cite("merchant", "Merchant terms");
    triage.forbidsFileRedistribution &&= cite("redistribution", "No digital file sharing");
    // A taxonomy default alone does not establish a requirement in this document.
    triage.attributionRequired &&= readNoul(answers, "requires_attribution") >= LICENSE_PRESENT_MIN &&
      cite("attribution", "Creator credit required");
  }
  if (triage.usageRights === "unverified") {
    licenseExpiresAt = null;
    triage.licenseGrantUrl = null;
  }
  return { triage: { ...triage, licenseExpiresAt, evidence }, candidates, requestPayload, answers };
}

export type DuplicateTriageVerdict =
  | "exact_duplicate"
  | "presupported_variant"
  | "unsupported_variant"
  | "distinct_remix";

const DUPLICATE_VERDICTS: readonly DuplicateTriageVerdict[] = [
  "exact_duplicate",
  "presupported_variant",
  "unsupported_variant",
  "distinct_remix",
];

export interface DuplicateTriageCandidate {
  id: string;
  filename: string;
  relativePath: string;
  format: string;
  sizeBytes: number;
  triangleCount?: number | null;
  dimensionsMm?: { x: number; y: number; z: number } | null;
}

export interface DuplicateTriageEvidence {
  matchStage: number;
  matchConfidence: number;
  geometryCosineSimilarity: number | null;
}

export interface DuplicateTriageResult {
  verdict: DuplicateTriageVerdict;
  confidence: number;
  probabilities: Record<string, number>;
  shouldPromptMerge: boolean;
}

/**
 * Optional Milestone 3 TypeSafe Jev multimodal triage for near-duplicate 3D models.
 * Classifies a candidate pair as exact_duplicate, presupported_variant, unsupported_variant,
 * or distinct_remix alongside PCA/D2 geometry similarity before merge prompts.
 */
export async function triageDuplicatePair(
  cfg: TypeSafeConfig,
  candidateA: DuplicateTriageCandidate,
  candidateB: DuplicateTriageCandidate,
  evidence: DuplicateTriageEvidence,
  fetchImpl: FetchLike = fetch,
): Promise<DuplicateTriageResult> {
  const requestPayload: SystemOneRequestBody = {
    model: cfg.model,
    state: {
      matchStage: evidence.matchStage,
      matchConfidence: Number(evidence.matchConfidence.toFixed(4)),
      geometryCosineSimilarity:
        evidence.geometryCosineSimilarity !== null
          ? Number(evidence.geometryCosineSimilarity.toFixed(4))
          : null,
      fileA: {
        filename: candidateA.filename,
        relativePath: candidateA.relativePath,
        format: candidateA.format,
        sizeBytes: candidateA.sizeBytes,
        triangleCount: candidateA.triangleCount ?? null,
        dimensionsMm: candidateA.dimensionsMm ?? null,
      },
      fileB: {
        filename: candidateB.filename,
        relativePath: candidateB.relativePath,
        format: candidateB.format,
        sizeBytes: candidateB.sizeBytes,
        triangleCount: candidateB.triangleCount ?? null,
        dimensionsMm: candidateB.dimensionsMm ?? null,
      },
    },
    questions: {
      relationship: {
        type: "choice",
        instructions:
          "Classify the relationship between 3D model fileA and fileB using their filenames, paths, triangle counts, dimensions, matchStage, matchConfidence, and geometryCosineSimilarity (null when 3D shape vectors are unavailable).",
        criteria: {
          exact_duplicate:
            "Same 3D model exported in the same or another mesh format without structural support or remix differences.",
          presupported_variant:
            "One file is a resin presupported version (e.g. supported/presupported/lys/chitubox or higher triangle count from support pillars) of the other.",
          unsupported_variant:
            "One file is the clean unsupported base model corresponding to a supported or hollowed sibling.",
          distinct_remix:
            "A meaningfully modified remix, scale variant, or distinct part that should not be merged automatically.",
        },
      },
    },
  };

  const response = await callSystemOne(cfg, requestPayload, fetchImpl);
  const choice = readChoice(
    response.answers as Record<string, unknown>,
    "relationship",
    DUPLICATE_VERDICTS,
  );
  const verdict = choice.choice as DuplicateTriageVerdict;
  return {
    verdict,
    confidence: choice.confidence,
    probabilities: choice.probabilities,
    shouldPromptMerge: verdict === "exact_duplicate" && choice.confidence >= 0.8,
  };
}
