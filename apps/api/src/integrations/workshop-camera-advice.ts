import sharp from "sharp";

export type CameraSample = { bytes: Buffer; capturedAt: Date; progress: number | null; layer: number | null };
export type CameraAdvice = { finding: "insufficient_evidence" | "camera_may_be_stale" | "scene_changed" | "no_clear_change";
  explanation: string; method: "local_image_comparison" };

async function pixels(bytes: Buffer): Promise<Buffer> {
  return sharp(bytes, { limitInputPixels: 4_000_000 })
    .rotate().resize(32, 32, { fit: "fill" }).removeAlpha().raw().toBuffer();
}

function difference(a: Buffer, b: Buffer) {
  if (a.length !== b.length || !a.length) return Infinity;
  let total = 0;
  for (let i = 0; i < a.length; i++) total += Math.abs(a[i]! - b[i]!);
  return total / a.length;
}

const insufficient: CameraAdvice = { finding: "insufficient_evidence", method: "local_image_comparison",
  explanation: "There are not enough recent stills with advancing print progress. No print outcome was inferred." };

type Position = Pick<CameraSample, "progress" | "layer">;

export function printAdvanced(first: Position, last: Position): boolean {
  // PostgreSQL real can round a one-point change just below 0.01.
  const progressAdvanced = first.progress !== null && last.progress !== null &&
    first.progress >= 0 && last.progress <= 1 && last.progress - first.progress >= 0.01 - 1e-7;
  const layersAdvanced = first.layer !== null && last.layer !== null && first.layer >= 0 &&
    Number.isInteger(first.layer) && Number.isInteger(last.layer) && last.layer >= first.layer + 3;
  return progressAdvanced || layersAdvanced;
}

export async function compareCameraSamples(samples: CameraSample[]): Promise<CameraAdvice> {
  if (samples.length < 4) return insufficient;
  const four = samples.slice(-4);
  const span = four[3]!.capturedAt.getTime() - four[0]!.capturedAt.getTime();
  if (span < 90_000 || span > 30 * 60_000) return insufficient;
  const first = four[0]!; const last = four[3]!;
  if (!printAdvanced(first, last)) return insufficient;
  let images: Buffer[];
  try { images = await Promise.all(four.map(sample => pixels(sample.bytes))); }
  catch { return insufficient; }
  const deltas = [0, 1, 2].map(i => difference(images[i]!, images[i + 1]!));
  if (deltas.every(value => value < 2)) return {
    finding: "camera_may_be_stale", method: "local_image_comparison",
    explanation: "The image stayed nearly unchanged while reported print progress advanced. The camera feed may be stale. Check the camera and printer in person; this does not prove a print failure.",
  };
  if (deltas[0]! < 10 && deltas[1]! < 10 && deltas[2]! > 55) return {
    finding: "scene_changed", method: "local_image_comparison",
    explanation: "The camera scene changed sharply after two stable views while the print advanced. A camera shift or lighting change may explain it. Inspect the print in person; this does not prove a failure.",
  };
  return { finding: "no_clear_change", method: "local_image_comparison",
    explanation: "The views changed without a clear local warning. This does not confirm print success or safety." };
}
