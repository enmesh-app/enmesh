import { expect, it } from "vitest";
import { filterRuns, journalCsv, journalTotals, lastGood, type JournalRun } from "./run-journal.js";

const run: JournalRun = {
  key: "example", printerId: "bench", printerName: "Workbench", date: "2026-12-09T23:59:59.999Z",
  filename: "Mount.3mf", revision: "abcdef", material: "PETG", outcome: "done", usable: 2,
  setup: { firmware: "v3", nozzle: "0.4 mm" }, plan: null, originalNotes: "Motor",
  seconds: 1200, estimatedSeconds: 900, grams: 20, estimatedGrams: 25, wasteGrams: 0, cost: 0.5, currency: "USD",
  version: null, photos: [], note: { tags: ["dry"], notes: "Holder", failure: "", fix: "Levelled",
    energyKwh: 0.1, energySource: "measured" },
};

it("searches filters together through the last millisecond of the UTC range", () => {
  const filters = { from: "2026-12-09", to: "2026-12-09", outcome: "done", printerId: "bench",
    search: "workbench mount abc PETG v3 dry holder levelled 0.4" };
  expect(filterRuns([run, { ...run, date: "2026-12-10T00:00:00.000Z" }, { ...run, outcome: "failed" },
    { ...run, printerId: "other" }, { ...run, note: { ...run.note, tags: [] } }], filters)).toEqual([run]);
});

it("chooses only an earlier success from the same machine, even when names match", () => {
  const sample = { ...run, date: "2026-12-12T00:00:00.000Z" };
  const later = { ...run, date: "2026-12-11T00:00:00.000Z" };
  expect(lastGood([sample, { ...later, outcome: "partial" }, { ...later, printerId: "rebuilt" }, run], sample)).toEqual(run);
  expect(lastGood([run], { ...sample, printerId: null })).toBeUndefined();
});

it("keeps estimates separate, preserves zeros and withholds incomplete or mixed costs", () => {
  const failed: JournalRun = { ...run, outcome: "failed", usable: 0, grams: null, wasteGrams: null, seconds: null,
    cost: null, note: { ...run.note, energyKwh: 0.25, energySource: "estimated" } };
  const totals = journalTotals([run, failed, { ...run, outcome: "unknown" }, { ...run, outcome: "cancelled" }]);
  expect(totals).toMatchObject({ count: 2, rate: 50, perPart: null, grams: { count: 1, value: 20 },
    plannedGrams: { count: 1, value: 25 }, waste: { count: 1, value: 0 }, seconds: { value: 1200 },
    plannedSeconds: { value: 900 }, energy: { value: 0.1 }, plannedEnergy: { value: 0.25 } });
  expect(journalTotals([run, { ...run, currency: "EUR" }])).toMatchObject({ mixed: true, perPart: null });
  expect(journalTotals([{ ...run, usable: null }]).perPart).toBeNull();
  expect(journalTotals([]).rate).toBeNull();
});

it("quotes multi-line notes and shields spreadsheet formulas without dropping settings", () => {
  const csv = journalCsv([{ ...run, filename: "  =example.3mf", note: { ...run.note, notes: 'Left, "right"\nchecked' } }]);
  expect(csv).toContain("\"'  =example.3mf\"");
  expect(csv).toContain('"Left, ""right""\nchecked"');
  expect(csv).toContain('""firmware"":""v3""');
});
