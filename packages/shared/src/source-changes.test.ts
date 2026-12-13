import { expect, it } from "vitest";
import { BuildPlanSchema, corrections } from "./build-guide.js";
import { currentSources, type GuideData, type SourceRecord } from "./guide-source.js";
import { impact, reviewSources } from "./source-changes.js";

function record(version: number, lines: string[], coverage: "partial" | "complete" = "complete"): SourceRecord {
  return { version, capturedAt: "2026-12-01", source: { section: "description", coverage,
    url: "https://www.printables.com/model/1-bracket", items: lines.map((text, i) => ({ id: String(i), kind: "paragraph", text })) } };
}
it("accepts and skips separate revisions without changing the second build or erasing progress", () => {
  const a = record(1, ["Use M3", "Keep insert", "Use jig"]);
  const b = record(2, ["Use M4", "New insert"], "partial");
  const data: GuideData = { records: [a, b], files: [] };
  const plan = BuildPlanSchema.parse({ baseline: 1, name: "Desk", notes: "keep my note", requirements: [
    { id: crypto.randomUUID(), kind: "step", name: "Tighten", evidence: "1:description:0", status: "done" },
  ] });
  const other = structuredClone(plan);
  const { changes } = reviewSources(data, plan);
  expect(changes).toHaveLength(2);
  expect(impact(plan, changes[0]!).related[0]?.name).toBe("Tighten");
  plan.reviews.push({ key: changes[0]!.key, action: "accept" }, { key: changes[1]!.key, action: "skip" });
  data.records.push(record(3, ["Use M4", "New insert"], "partial"));
  const next = reviewSources(data, BuildPlanSchema.parse(JSON.parse(JSON.stringify(plan))));
  expect(next.changes).toHaveLength(0);
  expect(currentSources(next.current.records)[0]?.entries.map(e => e.item.text)).toEqual(["Use M4", "Keep insert", "Use jig"]);
  expect(next.history.map(h => h.action)).toEqual(["accept", "skip"]);
  expect(plan.requirements[0]?.status).toBe("done");
  expect(plan.notes).toBe("keep my note");
  expect(reviewSources(data, other).changes).toHaveLength(2);
  data.records.push(record(4, ["Use M4", "New insert"]));
  expect(reviewSources(data, plan).changes).toMatchObject([{ before: { item: { text: "Use jig" } }, after: undefined }]);
  data.records.push(record(5, ["Use M4", "New insert", "Use jig", "New note"]));
  expect(reviewSources(data, plan).changes).toMatchObject([{ before: undefined, after: { item: { text: "New note" } } }]);
});

it("follows an older citation through quantity rules and prerequisites to measurements", () => {
  const q = crypto.randomUUID(), a = crypto.randomUUID(), fileId = crypto.randomUUID();
  const plan = BuildPlanSchema.parse({ baseline: 2, name: "Indoor",
    decisions: [{ id: q, name: "Size", kind: "one", options: ["Wide"], answers: ["Wide"], evidence: "1:description:0" }],
    requirements: [
      { id: crypto.randomUUID(), name: "Fit", kind: "step", prerequisites: [a], status: "done" },
      { id: a, name: "Rails", kind: "part", fileId, amounts: [{ when: { question: q, operator: "is", answer: "Wide" }, quantity: 4 }] },
    ],
    measurements: [{ id: crypto.randomUUID(), first: { fileId, name: "Rail", method: "viewer", mm: 10 },
      second: { name: "Slot", method: "manual", mm: 11 } }],
  });
  const data = { records: [record(2, ["Wide"]), record(3, ["Narrow"])], files: [] };
  const result = impact(plan, reviewSources(data, plan).changes[0]!);
  expect(result.related.map(row => row.name)).toEqual(["Size", "Fit", "Rails"]);
  expect(result.measurements).toHaveLength(1);
});

it("keeps edits and insertions under the original warning heading with the right citation", () => {
  const a = record(1, ["Warning", "Wear gloves", "Finishing"]);
  const b = record(2, ["Warning", "Wear goggles", "Finishing"]);
  for (const visit of [a, b]) {
    if (visit.source.section !== "description") throw Error("Wrong section");
    visit.source.items[0]!.kind = visit.source.items[2]!.kind = "heading";
  }
  if (b.source.section !== "description") throw Error("Wrong section");
  b.source.items.splice(2, 0, { id: "added", kind: "paragraph", text: "Wear gloves" });
  const plan = BuildPlanSchema.parse({ name: "Bench", baseline: 1, reviews: [
    { key: "2:description:1", action: "accept" }, { key: "2:description:added", action: "accept" },
  ] });
  const { current } = reviewSources({ records: [a, b], files: [] }, plan);
  expect(currentSources(current.records)[0]?.entries.map(e => [e.item.text, e.version])).toEqual([
    ["Warning", 1], ["Wear goggles", 2], ["Wear gloves", 2], ["Finishing", 1],
  ]);
  expect(corrections(current).get("Unassigned")?.map(r => r.entry.item.text)).toEqual(["Warning", "Wear goggles", "Wear gloves"]);
});
