import { expect, it } from "vitest";
import { serviceReasons, ServiceLogSchema, ServiceScheduleSchema } from "./maintenance.js";

const printerId = "4af21312-3d11-4cb6-b58a-b11913f49bb2";
it("accepts a schedule with more than one trigger and emits one reminder", () => {
  const input = ServiceScheduleSchema.parse({
    printerId, name: "Hotend inspection", intervalDays: 30, printHours: 200, materialGrams: 2000,
    warningKind: "runout", checklist: ["Check fan", "Clean nozzle"], parts: [], consumables: ["Wipe"],
  });
  const reasons = serviceReasons({
    ...input, createdAt: "2026-11-01T00:00:00Z", lastServiceAt: null,
    hoursSinceService: 210, gramsSinceService: 2500,
  }, true, new Date("2026-12-21T00:00:00Z"));
  expect(reasons).toEqual(["Service date", "Print hours", "Material used", "Device warning"]);
  expect(reasons.length > 0).toBe(true);
});
it("resets the thresholds after a completed service", () => {
  const reasons = serviceReasons({
    intervalDays: 30, printHours: 200, materialGrams: 2000, warningKind: "runout",
    createdAt: "2026-11-01T00:00:00Z", lastServiceAt: "2026-12-20T00:00:00Z",
    hoursSinceService: 1, gramsSinceService: 20,
  }, false, new Date("2026-12-21T00:00:00Z"));
  expect(reasons).toEqual([]);
});
it("requires a schedule for a completed service log", () => {
  expect(ServiceLogSchema.safeParse({ printerId, scheduleId: null, kind: "service",
    at: "2026-12-21T00:00:00Z", notes: "Cleaned", details: {}, completed: [] }).success).toBe(false);
});
