import { BuildPlanSchema, evidenceId, fileLabel, type BuildPlan } from "./build-guide.js";
import { classifyFileFormat, detectFileFormat } from "./formats.js";
import { currentSources, type Evidence, type GuideData, type GuideFile } from "./guide-source.js";

type Candidate = { file?: GuideFile; listing?: Evidence; label: string; filename: string };
export type Suggestion = {
  key: string;
  kind: "choice" | "part" | "hardware" | "step";
  name: string;
  why: string;
  sources: Evidence[];
  files: Candidate[];
  quantity?: number;
  revision?: string;
  options?: string[];
};

const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const count = (n: string) => Number(n) > 0 && Number(n) <= 10000 ? Number(n) : undefined;
const model = (filename: string) => ["cad", "mesh"].includes(classifyFileFormat(detectFileFormat(filename)))
  && !/\.gcode\.3mf$/i.test(filename);

// A listing is evidence, never a substitute for the bytes of a local file.
function candidates(data: GuideData, entries: Evidence[]) {
  const result: Candidate[] = [];
  const local = new Map<string, Candidate[]>();
  for (const file of data.files) {
    if (!model(file.filename)) continue;
    const row = { file, filename: file.filename, label: file.path || file.filename };
    result.push(row);
    const matches = local.get(file.filename) ?? [];
    matches.push(row);
    local.set(file.filename, matches);
  }
  for (const listing of entries) {
    const { item } = listing;
    if (item.kind !== "file" || !model(item.text)) continue;
    const label = item.folder ? item.folder + "/" + item.text : item.text;
    const matches = local.get(item.text) ?? [];
    const exact = matches.filter(row => row.label === label);
    if (exact.length === 1 && !exact[0]!.listing) exact[0]!.listing = listing;
    else result.push({ listing, filename: item.text, label });
  }
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  for (const row of result) {
    if (labels.has(row.label)) duplicates.add(row.label);
    labels.add(row.label);
  }
  for (const row of result) {
    if (duplicates.has(row.label)) {
      const identity = row.file ? (row.file.sha256 ?? row.file.id).slice(0, 12) : "Source listing";
      row.label += " · " + identity;
    }
  }
  return result;
}

function groupName(part: string) {
  // Keep plain part numbers intact. Only remove explicit variant or size markers.
  return part.replace(/\b(?:\d+(?:\.\d+)?\s*(?:mm|cm|inch)|(?:size|style|variant|option)\s*\w+|small|medium|large|wide|narrow)\b/gi, " ")
    .replace(/\s+/g, " ").trim() || part;
}

const numberedStep = /^(?:step\s+\d+\s*[:.)-]?|\d+[.)])\s+(.+)$/i;

function fromFiles(files: Candidate[], instructions: Evidence[]) {
  const groups = new Map<string, { name: string; files: Candidate[] }>();
  const parts: Suggestion[] = [];
  const prints = new Map<string, { source: Evidence; amount?: number }[]>();
  for (const entry of instructions) {
    const text = entry.item.text;
    const match = /^print\s+(\d+)\s+(?:copies of\s+)?(.+\.[a-z0-9]+)\.?$/i.exec(numberedStep.exec(text)?.[1] ?? text);
    if (!match || !model(match[2]!)) continue;
    const key = match[2]!;
    const rows = prints.get(key) ?? [];
    rows.push({ source: entry, amount: count(match[1]!) });
    prints.set(key, rows);
  }
  const occurrences = new Map<string, number>();
  for (const file of files) occurrences.set(file.filename, (occurrences.get(file.filename) ?? 0) + 1);
  for (const candidate of files) {
    const { filename, file, listing } = candidate;
    const { part, revision } = fileLabel(filename);
    const name = groupName(part);
    const key = normalize(name).replace(/[\s_-]/g, "");
    const group = groups.get(key) ?? { name, files: [] };
    group.files.push(candidate);
    groups.set(key, group);
    const references = prints.get(filename) ?? [];
    const sources = references.map(row => row.source);
    const counts = new Set(references.map(row => row.amount));
    const ambiguous = occurrences.get(filename)! > 1;
    const versions = filename.match(/(?:v(?:ersion)?|rev(?:ision)?)[ ._-]?\d+(?:\.\d+)*/gi);
    const version = versions?.length === 1 ? revision : undefined;
    parts.push({
      key: file ? "file:" + file.id : "listing:" + listing!.item.id, kind: "part", name: part,
      files: [candidate], sources, revision: version,
      quantity: !ambiguous && counts.size === 1 ? [...counts][0] : undefined,
      why: (file ? "Model file in Hub." : "Listed on the site. No local file linked.") +
        (ambiguous ? " Several files share this name." : counts.size > 1 ? " Counts disagree." :
          counts.size ? " Print instruction names this file." : " No stated count."),
    });
  }
  const choices: Suggestion[] = [];
  for (const [key, group] of groups) {
    const options = [...new Set(group.files.map(file => file.label))];
    if (options.length < 2 || options.length > 2000 || options.some(o => o.length > 250 || /[\r\n]/.test(o))) continue;
    choices.push({ key: "choice:" + key, kind: "choice", name: "Which " + group.name.slice(0, 238) + "?",
      why: "Similar names suggest variants, formats or revisions. Check compatibility before choosing.",
      sources: [], files: group.files, options });
  }
  return { choices, parts };
}

// Only accept a whole, positive line with a hardware noun. Dimensions like
// M3x8 and 8 mm are specifications, not counts. Leave other prose in Sources.
function fastener(line: string) {
  const warning = /^(?:do not|don't|never|avoid)\s+/i;
  const negative = warning.test(line);
  line = line.replace(warning, "");
  const match = /^(?:(?:use|need|requires?|install)\s+)?(?:(\d+)(?:\s*[x×]\s*|\s+))?((?:[a-z0-9.×-]+\s+){0,6}(?:screws?|bolts?|nuts?|washers?|inserts?|bearings?|magnets?|springs?|pins?|rivets?))\.?$/i.exec(line);
  if (!match || /\b(?:not|no|never|avoid|without|optional|or|and|to|if|instead|about|up|at|least|extra|spare)\b|\d[-–]\d/i.test(line)) return;
  const spec = match[2]!;
  if (!match[1] && !/^(?:use|need|requires?|install)\s|^m\d/i.test(line)) return;
  const dimension = /\b\d+\s*[x×]\s*\d/i.test(line) || /^(?:mm|cm|inch|inches)\b/i.test(spec);
  const amount = match[1] && !dimension ? count(match[1]) : undefined;
  return { name: amount ? spec : line.replace(/^(?:use|need|requires?|install)\s+/i, "").replace(/\.$/, ""), amount, negative };
}

function fromText(entries: Evidence[]) {
  const hardware = new Map<string, Suggestion>();
  const warnings = new Map<string, Evidence[]>();
  const steps: Suggestion[] = [];
  for (const source of entries) {
    const { item } = source;
    const numbered = numberedStep.exec(item.text);
    const line = numbered?.[1] ?? item.text;
    const part = fastener(line);
    if (part) {
      const key = "hardware:" + normalize(part.name).replaceAll("×", "x").replace(/s$/, "");
      if (part.negative) {
        const conflicts = warnings.get(key) ?? [];
        conflicts.push(source);
        warnings.set(key, conflicts);
        continue;
      }
      const existing = hardware.get(key);
      if (existing) {
        existing.sources.push(source);
        if (part.amount !== existing.quantity) {
          existing.quantity = undefined;
          existing.why = "Counts differ or are missing. Compare the sources.";
        }
      } else {
        hardware.set(key, { key, name: part.name, kind: "hardware", quantity: part.amount,
          why: part.amount ? "The source gives an exact count." : "The source names hardware without a clear count.",
          sources: [source], files: [] });
      }
    }
    if ((item.kind === "number" || numbered) && !line.includes("?") &&
        (!part || /^(?:install|use)\s/i.test(line)) && (!model(line) || /^print\s/i.test(line))) {
      steps.push({ key: "step:" + source.section + ":" + item.id, name: line, kind: "step",
        why: "Numbered instruction in source order.", sources: [source], files: [] });
    }
  }
  for (const [key, conflicts] of warnings) {
    const row = hardware.get(key);
    if (!row) continue;
    row.sources.push(...conflicts);
    row.quantity = undefined;
    row.why = "A source warns against this hardware. Compare the instructions.";
  }
  return { hardware: [...hardware.values()], steps };
}

function additions(plan: BuildPlan) {
  const rows = [...plan.requirements, ...plan.decisions];
  const keys = new Set(rows.map(row => row.proposalKey));
  const names = new Set(rows.map(row => ("answers" in row ? "choice" : row.kind) + ":" + normalize(row.name)));
  const files = new Set(plan.requirements.map(row => row.fileId));
  return (row: Suggestion) => {
    if (keys.has(row.key)) return false;
    if (row.kind === "part") {
      const file = row.files[0]?.file;
      return !file || !files.has(file.id);
    }
    return !names.has(row.kind + ":" + normalize(row.name));
  };
}

export function draftPlan(data: GuideData, plan: BuildPlan) {
  const sections = currentSources(data.records);
  const entries = sections.flatMap(s => s.entries);
  const instructions = entries.filter(({ item }) => item.kind === "reply" ? !item.reviewContext :
    ["number", "paragraph", "bullet", "row"].includes(item.kind));
  const { choices, parts } = fromFiles(candidates(data, entries), instructions);
  const { hardware, steps } = fromText(instructions);
  const rows = [...choices, ...hardware, ...steps, ...parts].filter(additions(plan));
  const gaps = sections.filter(s => s.coverage !== "complete" && s.coverage !== "empty").map(s => s.section);
  return { rows, gaps, context: entries.filter(({ item }) => item.kind === "reply" && item.reviewContext) };
}

// Allocate IDs only on apply. Keep the build revision, source reviews, matches,
// existing row IDs and all progress intact. The normal build save checks holds.
export function applySuggestions(plan: BuildPlan, selected: Suggestion[], newId: () => string) {
  const decisions = [...plan.decisions];
  const requirements = [...plan.requirements];
  const seen = new Set([...decisions, ...requirements].map(row => row.proposalKey));
  for (const row of selected) {
    if (seen.has(row.key)) continue;
    seen.add(row.key);
    const candidate = row.files[0];
    const source = row.sources[0] ?? (row.kind === "part" ? candidate?.listing : undefined);
    const base = { id: newId(), name: row.name, proposalKey: row.key, evidence: source && evidenceId(source) };
    if (row.kind === "choice") {
      decisions.push({ ...base, kind: "one", options: row.options!, answers: [], optional: false,
        when: [], any: false, reason: "" });
    } else {
      if (row.kind !== "step" && row.quantity === undefined) throw new Error("Enter each selected quantity.");
      const file = candidate?.file;
      requirements.push({ ...base, kind: row.kind, quantity: row.quantity ?? 1, revision: row.revision,
        fileId: file?.id, digest: file?.sha256 ?? undefined, have: 0, status: "open", optional: false,
        amounts: [], excludes: [], prerequisites: [], location: "", when: [], any: false, reason: "" });
    }
  }
  return BuildPlanSchema.parse({ ...plan, decisions, requirements });
}
