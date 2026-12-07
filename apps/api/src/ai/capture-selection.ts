import type { CaptureCandidates, CaptureCandidateSource, CaptureSuggestions } from "@enmesh/shared";
import {
  callSystemOne, readChoice, readNoul,
  type FetchLike, type SystemOneRequestBody, type TypeSafeConfig,
} from "./typesafe.js";

const fields = {
  titles: {
    output: "title",
    pick: "Which entry in titles names the model on this page?",
    fit: "Does any entry in titles name the model on this page?",
    yes: "A candidate names the model itself.",
    no: "The candidates are site names, section headings, or download controls.",
  },
  creators: {
    output: "creator",
    pick: "Which entry in creators credits the creator of the model on this page?",
    fit: "Does any entry in creators credit the creator of this model?",
    yes: "A candidate credits this model's creator, including an author tag for this particular model.",
    no: "The candidates credit site staff, the publisher, or a different model's creator.",
  },
} as const;
type Field = keyof typeof fields;

const sources: Record<CaptureCandidateSource, string> = {
  site_title: "title found by the site extractor",
  open_graph_title: "Open Graph page title",
  social_title: "social preview title",
  heading: "page heading",
  tab_title: "browser tab title",
  site_creator: "creator found by the site extractor",
  author_meta: "page author metadata",
  marked_author: "author label in the main page content",
};

const MIN_FIT_PROBABILITY = 0.7;
const MIN_CHOICE_PROBABILITY = 0.7;

export async function selectCaptureCandidates(
  config: TypeSafeConfig & { captureSelectionEnabled: boolean },
  candidates: CaptureCandidates,
  fetchImpl: FetchLike = fetch,
): Promise<CaptureSuggestions> {
  if (!config.captureSelectionEnabled || !config.apiKey) return { enabled: false };
  const result: CaptureSuggestions = { enabled: true };
  const questions: SystemOneRequestBody["questions"] = {};
  const state: SystemOneRequestBody["state"] = {};
  const options = new Map<Field, Map<string, string>>();

  for (const key of ["titles", "creators"] as const) {
    const values = new Map<string, string>();
    const criteria: Record<string, string> = {};
    const entries = candidates[key].map((candidate) =>
      typeof candidate === "string"
        ? { value: candidate, source: "unspecified" }
        : { value: candidate.value, source: sources[candidate.source] });
    if (!entries.length) continue;

    const unique = [...new Map(entries.map((entry) => [entry.value, entry])).values()];
    unique.forEach(({ value, source }, index) => {
      const id = `candidate_${index}`;
      values.set(id, value);
      criteria[id] = `${value} (${source})`;
    });
    options.set(key, values);
    state[key] = unique;
    const { pick, fit, yes, no } = fields[key];
    questions[`${key}_fit`] = { type: "noul", instructions: fit, criteria: { true: yes, false: no } };
    if (values.size > 1) {
      questions[key] = { type: "choice", instructions: pick, criteria };
    }
  }

  if (!options.size) return result;
  const { answers } = await callSystemOne(config, { model: config.model, state, questions }, fetchImpl);
  for (const [key, values] of options) {
    if (readNoul(answers, `${key}_fit`) < MIN_FIT_PROBABILITY) continue;
    const ids = [...values.keys()];
    const choice = values.size > 1 ? readChoice(answers, key, ids) : undefined;
    if (!choice || choice.probabilities[choice.choice]! >= MIN_CHOICE_PROBABILITY) {
      result[fields[key].output] = values.get(choice?.choice ?? ids[0]!);
    }
  }
  return result;
}
