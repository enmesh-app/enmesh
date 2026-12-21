import { describe, expect, it } from "vitest";
import { AlertSettingsSchema, defaultAlertSettings } from "@enmesh/shared";
import { isQuiet } from "./alert-settings.js";

describe("workspace quiet hours", () => {
  it("uses the local clock across midnight and daylight saving changes", () => {
    const settings = { ...defaultAlertSettings, quiet: { timeZone: "America/Chicago", start: "22:00", end: "06:00" } };
    expect(isQuiet(settings, new Date("2026-03-08T03:59Z"))).toBe(false);
    expect(isQuiet(settings, new Date("2026-03-08T04:00Z"))).toBe(true);
    expect(isQuiet(settings, new Date("2026-03-08T10:59Z"))).toBe(true);
    expect(isQuiet(settings, new Date("2026-03-08T11:00Z"))).toBe(false);
  });

  it("rejects duplicate overrides, invalid times and unsupported channels", () => {
    const group = { ...defaultAlertSettings.defaults, scope: "group", target: "Shelf" };
    for (const change of [{ rules: [group, group] }, { quiet: { start: "25:00", end: "06:00", timeZone: "UTC" } },
      { defaults: { events: ["error"], channels: ["broadcast"] } }]) {
      expect(AlertSettingsSchema.safeParse({ ...defaultAlertSettings, ...change }).success).toBe(false);
    }
  });
});
