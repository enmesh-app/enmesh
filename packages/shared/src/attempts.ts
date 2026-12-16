import { z } from "zod";
import type { BuildPlan, Requirement } from "./build-guide.js";

const amount = z.strictObject({ part: z.uuid(), quantity: z.int().min(0).max(10000) });
const amounts = z.array(amount).min(1).max(100).refine(rows => new Set(rows.map(row => row.part)).size === rows.length);
export const QueueBuildSchema = z.strictObject({
  id: z.uuid(), revision: z.int().positive(), fileId: z.uuid(), plate: z.string().trim().min(1).max(120),
  copies: z.int().positive().max(10000), batchId: z.uuid().optional(), duplicate: z.boolean().default(false),
  outputs: amounts.refine(rows => rows.every(row => row.quantity > 0)),
});
export const OutcomeSchema = z.strictObject({
  attemptId: z.uuid(), status: z.enum(["done", "failed", "partial"]), usable: amounts.optional(),
});
export type QueueBuild = z.infer<typeof QueueBuildSchema>;
export type Outcome = z.infer<typeof OutcomeSchema>;
export type Output = z.infer<typeof amount> & { name: string; revision?: string; variant?: string; digest?: string };
export type Attempt = {
  buildId: string; id: string; queueId: string; fileId: string; plate: string; copies: number;
  materials?: import("./attempt-materials.js").AttemptMaterials | null;
  number: number; outputs: Output[]; usable: z.infer<typeof amount>[];
  status: "queued" | "printing" | "done" | "failed" | "partial" | "unknown" | "cancelled";
  updatedAt: string; createdAt: string;
};

export function matchesOutput(row: Requirement, attempt: Pick<Attempt, "fileId" | "outputs">) {
  return attempt.fileId === row.fileId && attempt.outputs.find(output => output.part === row.id &&
    output.variant === row.variant && output.revision === row.revision && output.digest === row.digest);
}

export function countedPlan(plan: BuildPlan, attempts: Pick<Attempt, "fileId" | "outputs" | "copies" | "status" | "usable">[]): BuildPlan {
  return { ...plan, requirements: plan.requirements.map(row => {
    if (row.kind !== "part") return row;
    let have = row.have;
    for (const attempt of attempts) {
      const output = matchesOutput(row, attempt);
      if (!output) continue;
      if (attempt.status === "done") have += output.quantity * attempt.copies;
      if (attempt.status === "partial") have += attempt.usable.find(u => u.part === row.id)?.quantity ?? 0;
    }
    return { ...row, have };
  }) };
}
