import { z } from "zod";
import type { DimensionsMm } from "./schemas.js";

const dimension = z.number().finite().positive().max(10_000);
export const PlateLayoutItemSchema = z.strictObject({
  id: z.uuid(),
  sourceIndex: z.number().int().nonnegative().max(199),
  name: z.string().trim().min(1).max(160),
  dimensions: z.strictObject({ x: dimension, y: dimension, z: dimension }),
  x: z.number().finite().min(-10_000).max(10_000),
  y: z.number().finite().min(-10_000).max(10_000),
  rotationDegrees: z.number().finite().min(-360).max(360),
  scale: z.number().finite().min(0.1).max(10),
});
export const PlateLayoutSchema = z.strictObject({
  items: z.array(PlateLayoutItemSchema).min(1).max(200)
    .refine(items => new Set(items.map(item => item.id)).size === items.length),
});
export type PlateLayout = z.infer<typeof PlateLayoutSchema>;
export type PlateLayoutItem = PlateLayout["items"][number];

export function itemSize(item: PlateLayoutItem): DimensionsMm {
  const radians = item.rotationDegrees * Math.PI / 180;
  const c = Math.abs(Math.cos(radians)), s = Math.abs(Math.sin(radians));
  return {
    x: item.scale * (item.dimensions.x * c + item.dimensions.y * s),
    y: item.scale * (item.dimensions.x * s + item.dimensions.y * c),
    z: item.scale * item.dimensions.z,
  };
}

// Item x/y mark the center of its axis-aligned XY envelope in millimeters.
export function layoutSize(layout: PlateLayout): DimensionsMm | null {
  if (!layout.items.length) return null;
  const bounds = layout.items.map(item => {
    const size = itemSize(item);
    return { left: item.x - size.x / 2, right: item.x + size.x / 2,
      front: item.y - size.y / 2, back: item.y + size.y / 2, z: size.z };
  });
  return {
    x: Math.max(...bounds.map(b => b.right)) - Math.min(...bounds.map(b => b.left)),
    y: Math.max(...bounds.map(b => b.back)) - Math.min(...bounds.map(b => b.front)),
    z: Math.max(...bounds.map(b => b.z)),
  };
}

export function layoutWarnings(layout: PlateLayout, bed: DimensionsMm | null): string[] {
  const warnings: string[] = [];
  for (const item of layout.items) {
    const size = itemSize(item);
    if (bed && (item.x - size.x / 2 < 0 || item.y - size.y / 2 < 0 ||
      item.x + size.x / 2 > bed.x || item.y + size.y / 2 > bed.y || size.z > bed.z)) {
      warnings.push(`${item.name} is outside the known bed.`);
    }
  }
  for (let i = 0; i < layout.items.length; i++) {
    const a = layout.items[i]!, aSize = itemSize(a);
    for (let j = i + 1; j < layout.items.length; j++) {
      const b = layout.items[j]!, bSize = itemSize(b);
      if (Math.abs(a.x - b.x) < (aSize.x + bSize.x) / 2 &&
        Math.abs(a.y - b.y) < (aSize.y + bSize.y) / 2) {
        warnings.push(`${a.name} and ${b.name} may overlap.`);
      }
    }
  }
  return [...new Set(warnings)];
}

export function arrangeLayout(layout: PlateLayout, bed: DimensionsMm, gap = 3): PlateLayout | null {
  let x = 0, y = 0, rowHeight = 0;
  const items: PlateLayoutItem[] = [];
  for (const item of layout.items) {
    const size = itemSize(item);
    if (size.x > bed.x || size.y > bed.y || size.z > bed.z) return null;
    if (x + size.x > bed.x) { x = 0; y += rowHeight + gap; rowHeight = 0; }
    if (y + size.y > bed.y) return null;
    items.push({ ...item, x: x + size.x / 2, y: y + size.y / 2 });
    x += size.x + gap;
    rowHeight = Math.max(rowHeight, size.y);
  }
  const size = layoutSize({ items });
  if (!size) return null;
  const dx = (bed.x - size.x) / 2, dy = (bed.y - size.y) / 2;
  return { items: items.map(item => ({ ...item, x: item.x + dx, y: item.y + dy })) };
}
