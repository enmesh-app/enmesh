import type { PlateRecord } from "@enmesh/shared";
import type { QueueItemDto } from "../../lib/api.js";

type Item = Pick<QueueItemDto, "id" | "status" | "quantity" | "completedCount">;
type Estimate = { start: number; finish: number } | { reason: string };

// Keep the maker's order on each printer, even when a prerequisite is later.
export function estimatePlates(rows: PlateRecord[], items: Item[], now: number): Estimate[] {
  const queue = new Map(items.map(item => [item.id, item]));
  const byQueue = new Map<string, number[]>();
  const prior = new Map<string, number>();
  const predecessors: (number | undefined)[] = [];
  rows.forEach((row, index) => {
    byQueue.set(row.queueId, [...(byQueue.get(row.queueId) ?? []), index]);
    predecessors[index] = row.plan.printerId ? prior.get(row.plan.printerId) : undefined;
    if (row.plan.printerId) prior.set(row.plan.printerId, index);
  });

  // A cycle in the prerequisite chain has no trustworthy finish estimate.
  const cycleMemo = new Map<string, boolean>();
  function cyclic(queueId: string, seen = new Set<string>()): boolean {
    if (seen.has(queueId)) return true;
    const saved = cycleMemo.get(queueId);
    if (saved !== undefined) return saved;
    const next = new Set(seen);
    next.add(queueId);
    const result = (byQueue.get(queueId) ?? []).some(index => {
      const dependency = rows[index]!.plan.prerequisite;
      return !!dependency && queue.get(dependency)?.status !== "done" &&
        byQueue.has(dependency) && cyclic(dependency, next);
    });
    cycleMemo.set(queueId, result);
    return result;
  }

  const results = new Map<number, Estimate>();
  const pending = new Set<number>();
  const activePrinters = new Set(rows.filter(row => queue.get(row.queueId)?.status === "printing" &&
    row.plan.printerId).map(row => row.plan.printerId));
  function evaluate(index: number): Estimate {
    const saved = results.get(index);
    if (saved) return saved;
    if (pending.has(index)) return { reason: "Waiting for prerequisite" };
    pending.add(index);
    const row = rows[index]!;
    const { plan, queueId, reasons, reviewed } = row;
    const item = queue.get(queueId);
    let result: Estimate;
    if (!item) result = { reason: "Refresh queue" };
    else if (item.status === "done") result = { reason: "Complete" };
    else if (item.status === "failed") result = { reason: "Check result" };
    else if (item.status === "printing") result = { reason: "Printing · finish unknown" };
    else if (plan.hold) result = { reason: "On hold" };
    else if (reasons.length || !reviewed || !plan.printerId) result = { reason: "Needs review" };
    else {
      let previousIndex = predecessors[index];
      let previous: Estimate | undefined;
      while (previousIndex !== undefined) {
        previous = evaluate(previousIndex);
        if ("finish" in previous || ("reason" in previous &&
          ["Add duration", "Printing · finish unknown", "Earlier finish unknown"].includes(previous.reason))) break;
        previousIndex = predecessors[previousIndex];
      }
      const previousUnknown = activePrinters.has(plan.printerId) ||
        (previous !== undefined && "reason" in previous &&
          ["Add duration", "Printing · finish unknown", "Earlier finish unknown"].includes(previous.reason));
      const dependency = plan.prerequisite;
      const required = dependency ? byQueue.get(dependency) ?? [] : [];
      // A later prerequisite on this same printer conflicts with its order.
      const reversed = required.some(requiredIndex => requiredIndex > index &&
        rows[requiredIndex]!.plan.printerId === plan.printerId);
      const finishes = required.map(evaluate);
      if (dependency && queue.get(dependency)?.status !== "done" &&
        (cyclic(queueId) || reversed || required.length === 0 ||
          finishes.some(finish => !("finish" in finish)))) {
        result = { reason: "Waiting for prerequisite" };
      } else if (previousUnknown) result = { reason: "Earlier finish unknown" };
      else {
        const after = finishes.reduce((finish, value) => "finish" in value ? Math.max(finish, value.finish) : finish, now);
        const start = Math.max(now, previous && "finish" in previous ? previous.finish : now,
          after, plan.startAfter ? Date.parse(plan.startAfter) : now);
        if (plan.startBefore && start > Date.parse(plan.startBefore)) result = { reason: "Check start window" };
        else if (!plan.minutes) result = { reason: "Add duration" };
        else result = { start, finish: start + (item.quantity - item.completedCount) * plan.minutes * 60_000 };
      }
    }
    pending.delete(index);
    results.set(index, result);
    return result;
  }
  return rows.map((_, index) => evaluate(index));
}
