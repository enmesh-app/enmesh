import { expect, it, vi } from "vitest";
import { CaptureCandidatesSchema, type CaptureCandidates } from "@enmesh/shared";
import { selectCaptureCandidates } from "./capture-selection.js";
import { TypeSafeApiError, type FetchLike, type SystemOneRequestBody } from "./typesafe.js";

const config = {
  apiKey: "test-key",
  baseUrl: "https://api.typesafe.ai",
  model: "test-model",
  rerankEnabled: false,
  licenseTriageEnabled: false,
  captureSelectionEnabled: true,
};
const candidates = {
  titles: [{ value: "Website", source: "tab_title" }, { value: "Bench mount", source: "site_title" }],
  creators: [{ value: "Site owner", source: "author_meta" }, { value: "Maker", source: "site_creator" }],
  merchantLabels: ["Old Capture tier label"],
} satisfies CaptureCandidates;

const noul = (noul: number) => ({ type: "noul", noul });
const choice = (choice: string, probabilities: Record<string, number>) =>
  ({ type: "choice", choice, confidence: 0.95, probabilities });

it("skips the provider if selection is off, the key is missing, or there is no metadata", async () => {
  const fetchImpl = vi.fn<FetchLike>();
  expect(await selectCaptureCandidates({ ...config, captureSelectionEnabled: false }, candidates, fetchImpl))
    .toEqual({ enabled: false });
  expect(await selectCaptureCandidates({ ...config, apiKey: undefined }, candidates, fetchImpl))
    .toEqual({ enabled: false });
  expect(await selectCaptureCandidates(config, { titles: [], creators: [], merchantLabels: ["Tier"] }, fetchImpl))
    .toEqual({ enabled: true });
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("sends candidate sources and fit questions together without sending merchant labels", async () => {
  const fetchImpl = vi.fn<FetchLike>(async (input, init) => {
    expect(input).toBe("https://api.typesafe.ai/v1/systemone");
    const payload = JSON.parse(String(init?.body)) as SystemOneRequestBody;
    expect(Object.keys(payload.state)).toEqual(["titles", "creators"]);
    expect(payload.state.creators).toEqual([
      { value: "Site owner", source: "page author metadata" },
      { value: "Maker", source: "creator found by the site extractor" },
    ]);
    expect(payload.questions.titles?.criteria).toEqual({
      candidate_0: "Website (browser tab title)", candidate_1: "Bench mount (title found by the site extractor)",
    });
    expect(payload.questions.titles_fit?.type).toBe("noul");
    expect(payload.questions.creators_fit?.type).toBe("noul");
    return Response.json({ answers: {
      titles_fit: noul(0.92), titles: choice("candidate_1", { candidate_0: 0.08, candidate_1: 0.92 }),
      creators_fit: noul(0.95), creators: choice("candidate_1", { candidate_0: 0.05, candidate_1: 0.95 }),
    } });
  });
  expect(await selectCaptureCandidates(config, candidates, fetchImpl))
    .toEqual({ enabled: true, title: "Bench mount", creator: "Maker" });
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it("returns no suggestion when candidates do not fit or the choice is uncertain", async () => {
  const fetchImpl = vi.fn<FetchLike>(async () => Response.json({ answers: {
    titles_fit: noul(0.91), titles: choice("candidate_1", { candidate_0: 0.4, candidate_1: 0.6 }),
    creators_fit: noul(0.3), creators: choice("candidate_0", { candidate_0: 0.99, candidate_1: 0.01 }),
  } }));
  expect(await selectCaptureCandidates(config, candidates, fetchImpl)).toEqual({ enabled: true });
});

it("accepts legacy input and uses a fit question alone for a single value", async () => {
  const legacy = CaptureCandidatesSchema.parse({ titles: ["Bench mount"], creators: [], merchantLabels: [] });
  const fetchImpl = vi.fn<FetchLike>(async (_input, init) => {
    const payload = JSON.parse(String(init?.body)) as SystemOneRequestBody;
    expect(Object.keys(payload.questions)).toEqual(["titles_fit"]);
    return Response.json({ answers: { titles_fit: noul(0.89) } });
  });
  expect(await selectCaptureCandidates(config, legacy, fetchImpl)).toEqual({ enabled: true, title: "Bench mount" });
});

it("distinguishes provider errors and invalid choices from an empty suggestion", async () => {
  const fetchImpl = vi.fn<FetchLike>()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ answers: {
      titles_fit: noul(0.9), titles: choice("candidate_5", { candidate_5: 1 }),
    } }));
  await expect(selectCaptureCandidates(config, candidates, fetchImpl)).rejects.toBeInstanceOf(TypeSafeApiError);
  await expect(selectCaptureCandidates(config, candidates, fetchImpl)).rejects.toBeInstanceOf(TypeSafeApiError);
});
