import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { compareCameraSamples, type CameraSample } from "./workshop-camera-advice.js";

async function still(gray: number) {
  return sharp({ create: { width: 64, height: 64, channels: 3,
    background: { r: gray, g: gray, b: gray } } }).png().toBuffer();
}
async function samples(colors: number[], advances = true): Promise<CameraSample[]> {
  const start = Date.now() - 180_000;
  return Promise.all(colors.map(async (gray, index) => ({
    bytes: await still(gray), capturedAt: new Date(start + index * 60_000),
    progress: advances ? 0.1 + index * 0.1 : 0.1, layer: advances ? 10 + index * 2 : 10,
  })));
}

describe("bounded local camera advice", () => {
  it("abstains when print progress does not advance", async () => {
    expect((await compareCameraSamples(await samples([30, 30, 30, 30], false))).finding).toBe("insufficient_evidence");
  });
  it("flags a potentially stale camera only with advancing progress", async () => {
    const result = await compareCameraSamples(await samples([30, 30, 30, 30]));
    expect(result.finding).toBe("camera_may_be_stale");
    expect(result.explanation).toContain("does not prove a print failure");
  });
  it("flags an abrupt scene change after a stable baseline without declaring failure", async () => {
    const result = await compareCameraSamples(await samples([30, 32, 30, 230]));
    expect(result.finding).toBe("scene_changed");
    expect(result.explanation).toContain("does not prove a failure");
  });
  it("gives no warning for gradual scene changes", async () => {
    expect((await compareCameraSamples(await samples([30, 70, 110, 150]))).finding).toBe("no_clear_change");
  });
});
