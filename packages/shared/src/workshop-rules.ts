import { z } from "zod";

export const WorkshopRuleInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["bed-cooled", "low-stock"]),
  group: z.string().trim().min(1).max(80).nullable(),
  threshold: z.number().positive().max(100_000),
}).refine(v => v.kind === "bed-cooled" || v.group === null);
export type WorkshopRuleInput = z.infer<typeof WorkshopRuleInputSchema>;
export type WorkshopRule = WorkshopRuleInput & { id: string; enabled: boolean };
export type WorkshopRulePreview = {
  affected: { id: string; name: string }[];
  excluded: { id: string; name: string; reason: string }[];
};
export type WorkshopRuleResult = {
  seq: number; ruleId: string | null; kind: WorkshopRuleInput["kind"];
  targetId: string; targetName: string; name: string;
  status: "open" | "done"; createdAt: string;
};
export type WorkshopRulesBoard = { enabled: boolean; rules: WorkshopRule[]; results: WorkshopRuleResult[] };
