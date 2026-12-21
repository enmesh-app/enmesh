import { expect, it } from "vitest";
import { materialTotals, RecordMaterialsSchema } from "./attempt-materials.js";

const part = crypto.randomUUID();
const spool = { filamentId: null, name: "PLA", grams: 50, pricePerKg: 20 };
const materials = { currency: "USD", spools: [spool] };
const failed = { status: "failed" as const, outputs: [{ name: "Clip", part, quantity: 2 }], copies: 2, usable: [], materials };

it("keeps waste unknown for a blank reading, including mixed-spool attempts", () => {
  const blank = { ...spool, grams: null, wasteGrams: null };
  const zero = { ...spool, wasteGrams: 0 };
  const total = (spools: (typeof blank | typeof zero)[]) =>
    materialTotals([{ ...failed, materials: { ...materials, spools } }]).wasteGrams;
  expect(total([blank])).toBeNull();
  expect(total([{ ...spool, wasteGrams: 5 }, blank])).toBeNull();
  expect(total([zero])).toBe(0);
});

it("charges failed material to the usable parts from a retry without counting failed output", () => {
  expect(materialTotals([failed])).toMatchObject({ grams: 50, cost: 1, usable: 0, perPart: null });
  const retry = { ...failed, status: "done" as const, materials: { ...materials,
    spools: [spool, { ...spool, name: "Support", grams: 25, pricePerKg: 40 }] } };
  expect(materialTotals([failed, retry])).toMatchObject({ attempts: 2, grams: 125, cost: 3, usable: 4, perPart: 0.75 });
  const partial = { ...retry, status: "partial" as const, usable: [{ part, quantity: 3 }] };
  expect(materialTotals([failed, partial])).toMatchObject({ usable: 3, perPart: 1 });
});

it("excludes pending and cancelled plates and never treats missing prices or grams as zero", () => {
  const done = { ...failed, status: "done" as const };
  const pending = (["queued", "printing", "unknown", "cancelled"] as const).map(status => ({ ...failed, status, materials: null }));
  expect(materialTotals([...pending, done])).toMatchObject({ attempts: 1, grams: 50, usable: 4, cost: 1 });
  expect(materialTotals([done, { ...failed, materials: null }])).toMatchObject({ usable: 4, grams: null, perPart: null });
  const total = (values: { pricePerKg?: number | null; grams?: number | null }) =>
    materialTotals([{ ...done, materials: { ...materials, spools: [{ ...spool, ...values }] } }]);
  expect(total({ pricePerKg: null })).toMatchObject({ grams: 50, cost: null, perPart: null });
  expect(total({ grams: null })).toMatchObject({ grams: null, cost: null });
  expect(total({ grams: 0 })).toMatchObject({ grams: 0, perPart: 0 });
  expect(total({ pricePerKg: 0 })).toMatchObject({ grams: 50, cost: 0 });
  expect(total({ grams: 0.1, pricePerKg: 1.25 }).cost).toBe(0.000125);
  expect(materialTotals([done, { ...failed, materials: { ...materials, currency: "EUR" } }]))
    .toMatchObject({ mixed: true, grams: 100, cost: null, perPart: null });
});

it("rejects duplicates, invalid quantities and prices without currency", () => {
  const parse = (input: object) => RecordMaterialsSchema.safeParse({ ...materials, attemptId: crypto.randomUUID(), ...input }).success;
  expect(parse({ currency: null })).toBe(false);
  expect(parse({ spools: [spool, spool] })).toBe(false);
  expect(parse({ spools: [{ ...spool, grams: -1 }] })).toBe(false);
  expect(parse({ spools: [{ ...spool, pricePerKg: 1.001 }] })).toBe(true);
  const linked = { ...spool, name: undefined, filamentId: crypto.randomUUID() };
  expect(parse({ spools: [linked, { ...linked, filamentId: linked.filamentId.toUpperCase() }] })).toBe(false);
});

it("tracks waste separately and rejects waste above total use", () => {
  const used = { ...spool, wasteGrams: 12.5, source: "device" as const };
  const done = { ...failed, status: "done" as const, materials: { ...materials, spools: [used] } };
  expect(materialTotals([done])).toMatchObject({ grams: 50, wasteGrams: 12.5, cost: 1 });
  expect(RecordMaterialsSchema.safeParse({ ...materials, attemptId: crypto.randomUUID(),
    spools: [{ ...used, wasteGrams: 51 }] }).success).toBe(false);
});
