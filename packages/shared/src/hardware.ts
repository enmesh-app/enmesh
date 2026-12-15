import { z } from "zod";
import type { BuildPlan } from "./build-guide.js";
import { resolvePlan } from "./build-rules.js";

const count = z.int().min(0).max(2_147_483_647);
export const HardwareChangeSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), name: z.string().trim().min(1).max(250).regex(/^[^\0]+$/u), onHand: count }),
  z.strictObject({ action: z.literal("count"), stockId: z.uuid(), revision: z.int().positive(), onHand: count }),
  z.strictObject({ action: z.literal("reserve"), stockId: z.uuid(), modelSetId: z.uuid(),
    buildId: z.uuid(), requirementId: z.uuid(), revision: z.int().positive() }),
  z.strictObject({ action: z.literal("release"), requestId: z.uuid() }),
]);
export type HardwareChange = z.infer<typeof HardwareChangeSchema>;
export type HardwareStock = { id: string; name: string; onHand: number; revision: number };
export type HardwareRequest = {
  id: string; stockId: string; modelSetId: string; buildId: string; requirementId: string;
  project: string; build: string; item: string; requested: number;
};
export type Allocation = HardwareRequest & { reserved: number; missing: number };
export type HardwareItem = HardwareStock & { reserved: number; available: number; missing: number; requests: Allocation[] };
export type HardwareEvent = {
  action: HardwareChange["action"]; stockId: string; name: string; quantity: number;
  project?: string; build?: string; item?: string; requestId?: string;
};
export type HardwareDirectory = {
  items: HardwareItem[];
  history: { id: number; actor: string; createdAt: string; event: HardwareEvent }[];
};

// Requests arrive in database sequence order. Never store a second, mutable balance.
export function allocateHardware(stock: HardwareStock[], requests: HardwareRequest[]) {
  const items = new Map<string, HardwareItem>();
  for (const row of stock) items.set(row.id, { ...row, available: row.onHand, reserved: 0, missing: 0, requests: [] });
  for (const row of requests) {
    const item = items.get(row.stockId)!;
    const reserved = Math.min(row.requested, item.available);
    const missing = row.requested - reserved;
    item.available -= reserved;
    item.reserved += reserved;
    item.missing += missing;
    item.requests.push({ ...row, reserved, missing });
  }
  return [...items.values()];
}

// Count shared hardware in the working view only. Saving a plan must never copy reservations into personal stock.
export function withHardware(plan: BuildPlan, allocations: Allocation[]): BuildPlan {
  const held = new Map(allocations.map(row => [row.requirementId, row.reserved]));
  return { ...plan, requirements: plan.requirements.map(row => row.kind !== "hardware" ? row :
    { ...row, have: row.have + (held.get(row.id) ?? 0) }) };
}

export function hardwareNeeds(plan: BuildPlan) {
  const states = resolvePlan(plan, []);
  const needs = new Map<string, { item: string; requested: number }>();
  for (const row of plan.requirements) {
    const state = states.get(row.id)!;
    if (row.kind !== "hardware" || row.status !== "open" || state.applies !== "yes" ||
        state.issues.some(issue => !issue.startsWith("Needs ")) || state.quantity <= row.have) continue;
    needs.set(row.id, { item: row.name, requested: state.quantity - row.have });
  }
  return needs;
}
