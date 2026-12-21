import { expect, it } from "vitest";
import { materialReadiness, PlatePlanSchema } from "./plate-plan.js";

const spool = "11111111-1111-4111-8111-111111111111";
const queue = "22222222-2222-4222-8222-222222222222";
const printer = "33333333-3333-4333-8333-333333333333";
const plan = PlatePlanSchema.parse({ printerId: printer, nozzle: "", material: "", process: "", printerProfile: "",
  slicer: null, costPerKg: null, slots: [{ slot: 0, filamentId: spool, grams: 55 }],
  sourceId: "44444444-4444-4444-8444-444444444444", sourceSha256: null, plateIndex: 0,
  sliceId: null, sliceSha256: null, slicePlate: null, layout: null, minutes: null, grams: 55,
  hold: false, startAfter: null, startBefore: null, prerequisite: null });

it("subtracts other reservations while ignoring this queue's own demand", () => {
  const stock = [{ id: spool, remainingGrams: 100, location: { printerId: printer, feeder: "AMS", slot: 0, tool: 0, backupFor: null },
    reservations: [{ queueId: queue, sourceId: plan.sourceId, plateIndex: 0, grams: 55 },
      { queueId: "55555555-5555-4555-8555-555555555555", sourceId: plan.sourceId, plateIndex: 0, grams: 50 }] }];
  expect(materialReadiness(plan, stock, queue)[0]).toMatchObject({ available: 50, status: "short" });
  expect(materialReadiness(plan, stock)[0]).toMatchObject({ available: 0, status: "short" });
});

it("shows unknowns and stale locations without inventing an amount", () => {
  expect(materialReadiness(plan, [{ id: spool, remainingGrams: null, stale: true }])[0])
    .toMatchObject({ available: null, status: "stale" });
  expect(materialReadiness(plan, [{ id: spool, remainingGrams: 90, reservations: [
    { queueId: queue, sourceId: plan.sourceId, plateIndex: 0, grams: null }] }])[0])
    .toMatchObject({ available: null, status: "move" });
  expect(materialReadiness({ ...plan, printerId: null }, [{ id: spool, remainingGrams: 90, reservations: [
    { queueId: queue, sourceId: plan.sourceId, plateIndex: 0, grams: null }] }])[0])
    .toMatchObject({ available: null, status: "unknown" });
});

it("counts sibling plates and all unfinished copies without charging the edited plate twice", () => {
  const stock = [{ id: spool, remainingGrams: 130, reservations: [
    { queueId: queue, sourceId: plan.sourceId, plateIndex: 0, grams: 110 },
    { queueId: queue, sourceId: plan.sourceId, plateIndex: 1, grams: 30 },
  ] }];
  expect(materialReadiness({ ...plan, printerId: null }, stock, queue, 2)[0])
    .toMatchObject({ available: 100, grams: 110, status: "short" });
  const multiple = { ...plan, printerId: null, slots: [0, 1].map(slot => ({ slot, filamentId: spool, grams: 55 })) };
  expect(materialReadiness(multiple, stock, queue).map(r => r.status)).toEqual(["short", "short"]);
  multiple.slots.pop();
  expect(materialReadiness(multiple, stock, queue)[0]?.status).toBe("ready");
});
