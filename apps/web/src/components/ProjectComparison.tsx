import type { LayoutItem, ProjectReport } from "@enmesh/shared";

type Layout = NonNullable<ProjectReport["layout"]>;

export function differences(a?: LayoutItem, b?: LayoutItem) {
  if (!a || !b) return [a ? "Removed" : "Added"];
  const changes = [];
  if (a.object !== b.object) changes.push("Object changed");
  if (a.plate !== b.plate) changes.push(`Plate ${a.plate ?? "unknown"} to ${b.plate ?? "unknown"}`);
  if (a.transform.some((v, i) => v !== b.transform[i]) || a.bounds.some((v, i) => v !== b.bounds[i])) changes.push("Placement changed");
  if (a.printable !== b.printable) changes.push("Print status changed");
  if (a.paint !== b.paint) changes.push("Paint changed");
  if (a.assignment !== b.assignment) changes.push("Material, color or slot changed");
  return changes;
}

export function ProjectComparison({ layout }: { layout: Layout }) {
  const { before, after } = layout;
  const all = [...before, ...after];
  if (!all.length) return null;
  const left = Math.min(...all.map(i => i.bounds[0]));
  const top = Math.max(...all.map(i => i.bounds[3]));
  const range = Math.max(1, Math.max(...all.map(i => i.bounds[2])) - left, top - Math.min(...all.map(i => i.bounds[1])));
  const rows = Array.from({ length: Math.max(before.length, after.length) }, (_, index) => ({
    item: (after[index] ?? before[index])!, changes: differences(before[index], after[index]),
  }));
  const changed = rows.filter(row => row.changes.length).length;
  return <section className="space-y-2">
    <h3 className="font-semibold">Plate layout</h3>
    <div className="grid grid-cols-2 gap-2">
      {[before, after].map((items, side) => <figure key={side} className="rounded-md border border-border bg-background/60 p-2">
        <figcaption className="text-xs">{side ? "Prepared file" : "Source"}</figcaption>
        <svg viewBox="-4 -4 108 108" aria-hidden="true" className="mx-auto max-h-36 w-full">
          {Number.isFinite(range) && items.map(({ bounds: [x, y, x2, y2] }, i) =>
            <rect key={i} x={100 * ((x-left)/range)} y={100 * ((top-y2)/range)}
              width={Math.max(1, 100 * ((x2-x)/range))} height={Math.max(1, 100 * ((y2-y)/range))}
              className={rows[i]?.changes.length ? "text-amber-500" : "text-primary"}
              stroke="currentColor" fill="currentColor" fillOpacity=".22" />)}
        </svg>
      </figure>)}
    </div>
    <p className="text-xs text-muted-foreground">Top view of bounding boxes at the same scale. Amber marks changes. Your slicer can move parts on import.</p>
    <details open={changed > 0}>
      <summary className="cursor-pointer">{rows.length} copies · {changed} changed</summary>
      <ol className="max-h-44 space-y-2 overflow-auto py-2 text-xs">
        {rows.map(({ item, changes }, i) => <li key={i} className="break-words">
          {i+1}. {item.name || `Object ${item.object}`} · Plate {item.plate ?? "unknown"} ·
          {" "}X {item.bounds[0].toFixed(2)}, Y {item.bounds[1].toFixed(2)} mm · Slots {item.slots.filter(Boolean).join(", ") || "unknown"}
          {!item.printable && " · Printing disabled"}
          <div className={changes.length ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}>{changes.join(" · ") || "Unchanged"}</div>
        </li>)}
      </ol>
    </details>
  </section>;
}
