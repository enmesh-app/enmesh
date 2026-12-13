import { isDeepStrictEqual } from "node:util";

// Prototype for an ordered build. The server assigns a sequence within each build.
export type Entry = { build: string; seq: number } & (
  | { kind: "choice"; key: string; value: string; why: string }
  | { kind: "start"; plate: string; attempt: string }
  | { kind: "outcome"; attempt: string; result: "accepted" | "failed"; note: string }
);

export type Plan = { build: string; plates: readonly string[]; through: number };

export function resume(plan: Plan, entries: readonly Entry[]) {
  const ordered = entries.filter(e => e.build === plan.build).sort((a, b) => a.seq - b.seq);
  const decisions = new Map<string, { value: string; why: string }>();
  const attempts = new Set<string>();
  const pending = new Map<string, string>();
  const accepted = new Map<string, string>();
  let last: string | undefined;
  let previous: Entry | undefined;
  for (const entry of ordered) {
    if (previous && previous.seq === entry.seq) {
      if (!isDeepStrictEqual(previous, entry)) throw Error("Conflicting history");
      continue;
    }
    if (entry.seq !== (previous?.seq ?? 0) + 1) throw Error("Incomplete history");
    previous = entry;
    switch (entry.kind) {
      case "choice":
        decisions.set(entry.key, { value: entry.value, why: entry.why });
        break;
      case "start":
        if (!plan.plates.includes(entry.plate) || attempts.has(entry.attempt)) throw Error("Invalid attempt");
        attempts.add(entry.attempt);
        pending.set(entry.attempt, entry.plate);
        break;
      case "outcome": {
        const plate = pending.get(entry.attempt);
        if (plate === undefined) throw Error("Unknown or closed attempt");
        pending.delete(entry.attempt);
        if (entry.result === "accepted") {
          accepted.set(plate, entry.note);
          last = plate;
        }
        break;
      }
    }
  }
  if ((previous?.seq ?? 0) !== plan.through) throw Error("Incomplete history");
  const next = plan.plates.find(id => !accepted.has(id));
  return {
    accepted, last, pending, decisions,
    action: pending.size ? { kind: "inspect", attempts: [...pending.keys()] }
      : next !== undefined ? { kind: "review-plate", plate: next } : { kind: "plates-complete" },
  };
}
