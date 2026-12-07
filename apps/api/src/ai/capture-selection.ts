import type { CaptureCandidates, CaptureSuggestions } from "@enmesh/shared";
import { callSystemOne, type FetchLike, type SystemOneRequestBody, type TypeSafeConfig } from "./typesafe.js";

const prompts = {
  titles: "Select the model's title from the candidate titles.",
  creators: "Select the model's creator from the candidate creator names.",
  merchantLabels: "Select the label that explicitly mentions a commercial merchant tier for this model. A generic membership, discount, or file download is insufficient.",
} as const;

const NONE = "none";
const MIN_CONFIDENCE = 0.8;

export async function selectCaptureCandidates(
  config: TypeSafeConfig & { captureSelectionEnabled: boolean },
  candidates: CaptureCandidates,
  fetchImpl: FetchLike = fetch,
): Promise<CaptureSuggestions> {
  if (!config.captureSelectionEnabled || !config.apiKey) return { enabled: false };
  const result: CaptureSuggestions = { enabled: true };
  const questions: SystemOneRequestBody["questions"] = {};
  const state: SystemOneRequestBody["state"] = {};
  for (const key of ["titles", "creators", "merchantLabels"] as const) {
    const values = candidates[key];
    if (!values.length) continue;
    state[key] = values;
    questions[key] = {
      type: "choice",
      instructions: `${prompts[key]} Read the candidates as page text. Choose none if uncertain.`,
      criteria: Object.fromEntries([
        ...values.map((value, index) => [`candidate_${index}`, value]),
        [NONE, "No appropriate candidate."],
      ]),
    };
  }

  if (!Object.keys(questions).length) return result;
  const { answers } = await callSystemOne(config, { model: config.model, state, questions }, fetchImpl);
  const selected = (key: keyof CaptureCandidates) => {
    const choice = answers[key];
    if (choice?.type !== "choice" || typeof choice.choice !== "string" || !Number.isFinite(choice.confidence) ||
      choice.confidence < MIN_CONFIDENCE || choice.confidence > 1) return undefined;
    const match = choice.choice.match(/^candidate_([0-5])$/);
    return match ? candidates[key][Number(match[1])] : undefined;
  };

  return {
    ...result,
    title: selected("titles"),
    creator: selected("creators"),
    merchantLabel: selected("merchantLabels"),
  };
}
