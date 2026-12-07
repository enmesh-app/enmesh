import { expect, it, vi } from "vitest";
import { selectCaptureCandidates } from "./capture-selection.js";
import { type FetchLike, type SystemOneRequestBody } from "./typesafe.js";

const config = {
  apiKey: "test-key",
  baseUrl: "https://api.typesafe.ai",
  model: "test-model",
  rerankEnabled: false,
  licenseTriageEnabled: false,
  captureSelectionEnabled: true,
};
const candidates = {
  titles: ["Website", "Bench mount"],
  creators: ["Maker"],
  merchantLabels: ["Commercial Tier"],
};

it("skips the provider if selection is off or the key is missing", async () => {
  const fetchImpl = vi.fn<FetchLike>();
  expect(await selectCaptureCandidates({ ...config, captureSelectionEnabled: false }, candidates, fetchImpl))
    .toEqual({ enabled: false });
  expect(await selectCaptureCandidates({ ...config, apiKey: undefined }, candidates, fetchImpl))
    .toEqual({ enabled: false });
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("selects only bounded candidate values and keeps merchant evidence separate", async () => {
  const fetchImpl = vi.fn<FetchLike>(async (input, init) => {
    expect(input).toBe("https://api.typesafe.ai/v1/systemone");
    const payload = JSON.parse(String(init?.body)) as SystemOneRequestBody;
    expect(payload.state).toEqual(candidates);
    expect(payload.questions.titles?.criteria).toMatchObject({ candidate_1: "Bench mount", none: expect.any(String) });
    return Response.json({ answers: {
      titles: { type: "choice", choice: "candidate_1", confidence: 0.92 },
      creators: { type: "choice", choice: "invented-name", confidence: 0.999 },
      merchantLabels: { type: "choice", choice: "candidate_0", confidence: 0.95 },
    } });
  });
  expect(await selectCaptureCandidates(config, candidates, fetchImpl)).toEqual({
    enabled: true, title: "Bench mount", merchantLabel: "Commercial Tier",
  });
});

it("ignores low-confidence and out-of-range replies", async () => {
  const fetchImpl = vi.fn<FetchLike>(async () => Response.json({ answers: {
    titles: { type: "choice", choice: "candidate_1", confidence: 0.2 },
    creators: { type: "choice", choice: "candidate_5", confidence: 1 },
    merchantLabels: { type: "choice", choice: "none", confidence: 1 },
  } }));
  expect(await selectCaptureCandidates(config, candidates, fetchImpl)).toEqual({ enabled: true });
});
