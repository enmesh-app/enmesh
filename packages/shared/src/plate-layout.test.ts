import { describe, expect, it } from "vitest";
import { arrangeLayout, itemSize, layoutSize, layoutWarnings, PlateLayoutSchema } from "./plate-layout.js";

const part = { id: "d0fd05af-c453-4f81-955a-a2e27c06a307", sourceIndex: 0, name: "Gear",
  dimensions: { x: 20, y: 10, z: 5 }, x: 10, y: 5, scale: 1, rotationDegrees: 0 };
const bed = { x: 50, y: 40, z: 20 };

describe("editable plate layout", () => {
  it("rejects invalid dimensions and duplicate copy IDs", () => {
    expect(PlateLayoutSchema.safeParse({ items: [part, part] }).success).toBe(false);
    expect(PlateLayoutSchema.safeParse({ items: [{ ...part, scale: Infinity }] }).success).toBe(false);
    expect(PlateLayoutSchema.safeParse({ items: [{ ...part, dimensions: { ...part.dimensions, z: 0 } }] }).success).toBe(false);
  });
  it("checks rotated size, height, overlap and the bed boundary", () => {
    const turned = { ...part, rotationDegrees: 90 };
    expect(itemSize(turned).x).toBeCloseTo(10);
    expect(itemSize(turned).y).toBeCloseTo(20);
    expect(layoutSize({ items: [part] })).toEqual(part.dimensions);
    expect(layoutWarnings({ items: [part, { ...turned, id: crypto.randomUUID() }] }, bed)).toContain(
      "Gear and Gear may overlap.");
    expect(layoutWarnings({ items: [{ ...part, x: 50 }] }, bed)).toContain("Gear is outside the known bed.");
    expect(layoutWarnings({ items: [{ ...part, scale: 5 }] }, bed)).toContain("Gear is outside the known bed.");
  });
  it("arranges copies with spacing and refuses a plate it cannot fit", () => {
    const layout = { items: [part, { ...part, id: crypto.randomUUID() }, { ...part, id: crypto.randomUUID() }] };
    const arranged = arrangeLayout(layout, bed)!;
    expect(arranged.items).toHaveLength(3);
    expect(layoutWarnings(arranged, bed)).toEqual([]);
    expect(arranged.items[0]?.x).toBe(13.5);
    expect(arranged.items[0]?.y).toBe(13.5);
    expect(layout.items[1]?.x).toBe(10);
    expect(arrangeLayout(layout, { x: 19, y: 40, z: 20 })).toBeNull();
  });
});
