import { describe, expect, it } from "vitest";
import type { PlatePlan, PlateRecord } from "@enmesh/shared";
import { estimatePlates } from "./plate-timing.js";

const now = Date.parse("2026-12-21T12:00:00.000Z");
const minute = 60_000;
const printerA = "printer-a";
const printerB = "printer-b";

function record(id: string, queueId: string, printerId: string, patch: Partial<PlatePlan> = {},
  reviewed = true, reasons: string[] = []): PlateRecord {
  return {
    id, version: "v1", queueId, filename: "part.stl", plateName: "Plate 1", reviewed, reasons,
    plan: {
      sourceId: "source-a", sourceSha256: null, plateIndex: 0, sliceId: null, sliceSha256: null,
      slicePlate: null, layout: null, printerId, nozzle: "", material: "", process: "",
      printerProfile: "", slicer: null, costPerKg: null, slots: [], minutes: 10, grams: null,
      hold: false, startAfter: null, startBefore: null, prerequisite: null, ...patch,
    },
  };
}
function queued(id: string, quantity = 1, completedCount = 0,
  status: "queued" | "printing" | "done" | "failed" = "queued") {
  return { id, quantity, completedCount, status };
}

describe("plate timeline estimates", () => {
  it("uses each printer's own clock and the remaining quantity", () => {
    const rows = [record("a", "qa", printerA), record("b", "qb", printerB), record("c", "qc", printerA)];
    const estimates = estimatePlates(rows, [queued("qa", 3, 1), queued("qb"), queued("qc")], now);
    expect(estimates).toEqual([
      { start: now, finish: now + 20 * minute },
      { start: now, finish: now + 10 * minute },
      { start: now + 20 * minute, finish: now + 30 * minute },
    ]);
  });

  it("waits for all planned plates of a prerequisite before estimating the next", () => {
    const rows = [
      record("a1", "qa", printerA), record("a2", "qa", printerA),
      record("b", "qb", printerB, { prerequisite: "qa" }),
    ];
    const estimates = estimatePlates(rows, [queued("qa"), queued("qb")], now);
    expect(estimates).toEqual([
      { start: now, finish: now + 10 * minute },
      { start: now + 10 * minute, finish: now + 20 * minute },
      { start: now + 20 * minute, finish: now + 30 * minute },
    ]);
    expect(estimatePlates([rows[2]!], [queued("qb")], now)).toEqual([{ reason: "Waiting for prerequisite" }]);
    expect(estimatePlates([rows[2]!], [queued("qb"), queued("qa", 1, 1, "done")], now))
      .toEqual([{ start: now, finish: now + 10 * minute }]);
  });

  it("finds a prerequisite listed later on another printer", () => {
    const rows = [
      record("dependent", "qb", printerB, { prerequisite: "qa" }),
      record("first", "qa", printerA),
      record("second", "qa", printerA),
    ];
    expect(estimatePlates(rows, [queued("qa"), queued("qb")], now)).toEqual([
      { start: now + 20 * minute, finish: now + 30 * minute },
      { start: now, finish: now + 10 * minute },
      { start: now + 10 * minute, finish: now + 20 * minute },
    ]);
  });

  it("leaves cyclic and reversed same-printer dependencies unestimated", () => {
    const cycle = [
      record("a", "qa", printerA, { prerequisite: "qb" }),
      record("b", "qb", printerB, { prerequisite: "qa" }),
    ];
    expect(estimatePlates(cycle, [queued("qa"), queued("qb")], now))
      .toEqual([{ reason: "Waiting for prerequisite" }, { reason: "Waiting for prerequisite" }]);
    const reversed = [
      record("dependent", "qb", printerA, { prerequisite: "qa" }),
      record("prerequisite", "qa", printerA),
    ];
    expect(estimatePlates(reversed, [queued("qa"), queued("qb")], now)[0])
      .toEqual({ reason: "Waiting for prerequisite" });
  });

  it("does not estimate other plates around a live print that needs review", () => {
    const rows = [
      record("queued-first", "qa", printerA),
      record("live", "qb", printerA, {}, false, ["Status is stale"]),
      record("queued-after", "qc", printerA),
      record("other-printer", "qd", printerB),
    ];
    expect(estimatePlates(rows, [queued("qa"), queued("qb", 1, 0, "printing"),
      queued("qc"), queued("qd")], now)).toEqual([
      { reason: "Earlier finish unknown" },
      { reason: "Printing · finish unknown" },
      { reason: "Earlier finish unknown" },
      { start: now, finish: now + 10 * minute },
    ]);
  });

  it("respects a planned window and reports a window that cannot be met", () => {
    const after = new Date(now + 15 * minute).toISOString();
    const before = new Date(now + 25 * minute).toISOString();
    const rows = [record("a", "qa", printerA),
      record("b", "qb", printerA, { startAfter: after, startBefore: before }),
      record("c", "qc", printerA, { startBefore: new Date(now + 20 * minute).toISOString() })];
    expect(estimatePlates(rows, [queued("qa"), queued("qb"), queued("qc")], now)).toEqual([
      { start: now, finish: now + 10 * minute },
      { start: now + 15 * minute, finish: now + 25 * minute },
      { reason: "Check start window" },
    ]);
  });

  it("does not estimate held, stale or unfinished setups", () => {
    const rows = [record("held", "qh", printerA, { hold: true }),
      record("stale", "qs", printerA, {}, true, ["Nozzle changed"]),
      record("review", "qr", printerB, {}, false),
      record("next", "qn", printerA)];
    expect(estimatePlates(rows, [queued("qh"), queued("qs"), queued("qr"), queued("qn")], now))
      .toEqual([{ reason: "On hold" }, { reason: "Needs review" },
        { reason: "Needs review" }, { start: now, finish: now + 10 * minute }]);
  });

  it("does not claim a finish when duration or a live job's finish is unknown", () => {
    const rows = [record("unknown", "qa", printerA, { minutes: null }),
      record("later", "qb", printerA), record("other", "qc", printerB),
      record("live", "qd", printerB)];
    expect(estimatePlates(rows, [queued("qa"), queued("qb"), queued("qc"), queued("qd", 1, 0, "printing")], now))
      .toEqual([{ reason: "Add duration" }, { reason: "Earlier finish unknown" },
        { reason: "Earlier finish unknown" }, { reason: "Printing · finish unknown" }]);
  });
});
