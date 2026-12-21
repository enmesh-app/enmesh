import type { PlateRecord } from "@enmesh/shared";
import type { QueueItemDto } from "../../lib/api.js";

type Item = Pick<QueueItemDto, "id" | "status" | "quantity" | "completedCount">;
type Estimate = { start: number; finish: number } | { reason: string };

// Estimates follow the maker's order on each machine. Never infer that an
// observed job finished or that a missing prerequisite has been met.
export function estimatePlates(rows: PlateRecord[], items: Item[], now: number): Estimate[] {
  const queue = new Map(items.map(item => [item.id, item]));
  const clocks = new Map<string, number | null>();
  const completed = new Map<string, number>();
  const outstanding = new Map<string, number>();
  for (const row of rows) outstanding.set(row.queueId, (outstanding.get(row.queueId) ?? 0) + 1);
  return rows.map(({ plan, queueId, reasons, reviewed }) => {
    const item = queue.get(queueId);
    if (!item) return { reason: "Refresh queue" };
    if (item.status === "done") return { reason: "Complete" };
    if (item.status === "failed") return { reason: "Check result" };
    if (plan.hold) return { reason: "On hold" };
    if (reasons.length || !reviewed || !plan.printerId) return { reason: "Needs review" };
    const previous = clocks.get(plan.printerId);
    const dependency = plan.prerequisite;
    const after = !dependency || queue.get(dependency)?.status === "done" ? now :
      outstanding.get(dependency) === 0 ? completed.get(dependency) : undefined;
    if (after === undefined) return { reason: "Waiting for prerequisite" };
    if (previous === null) return { reason: "Earlier finish unknown" };
    const start = Math.max(now, previous ?? now, after, plan.startAfter ? Date.parse(plan.startAfter) : now);
    if (plan.startBefore && start > Date.parse(plan.startBefore)) return { reason: "Check start window" };
    if (!plan.minutes || item.status === "printing") {
      clocks.set(plan.printerId, null);
      return { reason: item.status === "printing" ? "Printing · finish unknown" : "Add duration" };
    }
    const finish = start + (item.quantity - item.completedCount) * plan.minutes * 60_000;
    clocks.set(plan.printerId, finish);
    outstanding.set(queueId, outstanding.get(queueId)! - 1);
    completed.set(queueId, Math.max(completed.get(queueId) ?? now, finish));
    return { start, finish };
  });
}
