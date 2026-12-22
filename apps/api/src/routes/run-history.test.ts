import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { readRuns } from "./run-history.js";
import { withOrgTx } from "../db/index.js";

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

it("keeps retries distinct, folds a linked job into its attempt and preserves missing measurements", async () => {
  const first = randomUUID();
  const retry = randomUUID();
  const linkedJob = randomUUID();
  const independentJob = randomUUID();
  const date = new Date("2026-12-21T10:00:00Z");
  const attempts = [
    { id: first, createdAt: date, updatedAt: date, status: "partial", copies: 2,
      outputs: [{ part: randomUUID(), quantity: 2, name: "Bracket", revision: "v3" }],
      usable: [{ part: "unused", quantity: 1 }], materials: null,
      plate: "Bracket", snapshot: { filename: "bracket-v3.3mf", revision: "f".repeat(64),
        printerId: "printer-a", printerName: "Printer A", setup: { nozzle: "0.4" },
        plan: { minutes: 40, grams: 24, material: "PETG" } }, jobId: null },
    { id: retry, createdAt: date, updatedAt: date, status: "done", copies: 1,
      outputs: [{ part: randomUUID(), quantity: 1, name: "Bracket", revision: "v3" }],
      usable: [], materials: { currency: "USD", spools: [
        { filamentId: null, name: "PETG", grams: 10, wasteGrams: null, pricePerKg: 20 },
      ] }, plate: "Bracket", snapshot: { filename: "bracket-v3.3mf", revision: "f".repeat(64),
        printerId: "printer-a", printerName: "Printer A", setup: { nozzle: "0.6" },
        plan: { minutes: 30, grams: 12, material: "PETG" } }, jobId: linkedJob },
  ];
  const jobs = [
    { id: linkedJob, attemptId: retry, printerId: "printer-a", printerName: "Printer A",
      startedAt: date, endedAt: new Date(date.getTime() + 1_500_000), lastSeenAt: date,
      filename: "bracket-v3.3mf", snapshot: null, setup: { nozzle: "0.6" },
      plan: null, outcome: "done", state: "complete" },
    { id: independentJob, attemptId: null, printerId: "printer-b", printerName: "Printer B",
      startedAt: date, endedAt: null, lastSeenAt: date, filename: "unknown.gcode",
      snapshot: { filename: "unknown.gcode", revision: null },
      setup: { nozzle: "0.4" }, plan: null, outcome: "failed", state: "error" },
  ];
  let call = 0;
  const tx = { execute: async () => ({ rows: [attempts, jobs, [], []][call++] }) } as unknown as OrgTx;
  const runs = await readRuns(tx, randomUUID());
  expect(runs).toHaveLength(3);
  expect(runs.find(r => r.key === "attempt:" + first)).toMatchObject({
    outcome: "partial", grams: null, wasteGrams: null, setup: { nozzle: "0.4" },
    revision: "f".repeat(64),
  });
  expect(runs.find(r => r.key === "attempt:" + retry)).toMatchObject({
    outcome: "done", seconds: 1500, grams: 10, wasteGrams: null, cost: 0.2,
    setup: { nozzle: "0.6" }, estimatedGrams: 12,
  });
  expect(runs.find(r => r.key === "job:" + independentJob)).toMatchObject({
    outcome: "failed", grams: null, revision: null, usable: null,
  });
});
