import { z } from "zod";
import type { SystemOneRequestBody } from "./typesafe.js";

const clue = /\b(?:licen[cs]\w*|rights?|personal|private|commercial\w*|noncommercial|sell\w*|sale\w*|resell\w*|merchants?|members?\w*|patreon|tribes|subscri\w*|expir\w*|permi\w*|prohibit\w*|redistribut\w*|distribut\w*|shar(?:e|ing)|attribut\w*|credit|copyright|exclusive|CC0?|MIT|GPL\w*)\b/gi;

// Keep exact, bounded windows around terms, including terms in a single long line.
export function licensePassages(text: string): Record<string, string> {
  const windows: string[] = [];
  let end = 0;
  for (const hit of text.matchAll(clue)) {
    if (hit.index < end - 200) continue;
    // Start at a nearby sentence boundary and keep the previous sentence for qualifiers.
    const before = text.slice(Math.max(0, hit.index - 300), hit.index);
    const boundaries = [...before.matchAll(/[.!?]\s+|\n\s*\n/g)];
    const boundary = boundaries.at(-2);
    const start = hit.index - before.length + (boundary ? boundary.index + boundary[0].length : 0);
    end = hit.index + 650;
    const from = start + (/[\uDC00-\uDFFF]/.test(text.charAt(start)) ? 1 : 0);
    if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
    windows.push(text.slice(from, end).trim());
    if (end >= text.length) break;
  }
  if (!windows.length) windows.push(text.slice(0, 950).replace(/[\uD800-\uDBFF]$/, "").trim());
  const count = Math.min(12, windows.length);
  return Object.fromEntries(Array.from({ length: count }, (_, i) => [
    `p${i + 1}`, windows[Math.round(i * (windows.length - 1) / Math.max(1, count - 1))]!,
  ]));
}

export const citations = {
  terms: "the license or usage restriction",
  merchant: "that active merchants, members, or subscribers can sell physical prints",
  redistribution: "the prohibition on sharing digital files",
  attribution: "the requirement to credit the creator",
  contrary: "a clause that contradicts the first license passage for the same model, use and conditions",
};

export function addEvidenceQuestions(questions: SystemOneRequestBody["questions"], passages: Record<string, string>, dates: string[]) {
  questions.conflicting_terms = {
    type: "noul",
    instructions: "Do two clauses contradict each other for the same model, action and conditions?",
    criteria: {
      true: "The same use is both allowed and forbidden under identical conditions.",
      false: "Different artifacts, physical prints versus digital files, and exceptions for paying members are not contradictions.",
    },
  };
  const criteria: Record<string, string> = { none: "No supporting passage." };
  for (const id of Object.keys(passages)) criteria[id] = `Passage document_text.${id}`;
  for (const [key, claim] of Object.entries(citations)) {
    questions[`cite_${key}`] = {
      type: "choice", criteria, instructions: `Select the passage that states ${claim}. Choose none if absent.`,
    };
  }
  if (dates.length) {
    questions.expiration = {
      type: "choice", instructions: "Select the stated expiration date of the license, not a publication or start date.",
      criteria: { none: "No explicit end date.", ...Object.fromEntries(dates.map(d => [d, d])) },
    };
  }
}

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function expirationDate(span: string): string | null {
  const named = /^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) (\d{1,2}),? (\d{4})$/i.exec(span);
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(span);
  let date = span;
  if (named) {
    const month = months.indexOf(named[1]!.slice(0, 3).toLowerCase()) + 1;
    date = `${named[3]}-${String(month).padStart(2, "0")}-${named[2]!.padStart(2, "0")}`;
  } else if (slash) {
    const a = Number(slash[1]), b = Number(slash[2]);
    if (a !== b && a <= 12 && b <= 12) return null;
    date = `${slash[3]}-${String(Math.min(a, b)).padStart(2, "0")}-${String(Math.max(a, b)).padStart(2, "0")}`;
  }
  return z.iso.date().safeParse(date).data ?? null;
}
