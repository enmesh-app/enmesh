import { z } from "zod";

export const WorkshopEventKind = z.enum(["bed-cooled", "low-stock"]);
export type WorkshopEventKind = z.infer<typeof WorkshopEventKind>;
export const workshopEventPath = "/api/v1/workshop-events";
export const eventScope = (kind: WorkshopEventKind) => "workshop-events:" + kind;
export function eventKind(scopes: string[]) {
  return scopes.length === 1 ? WorkshopEventKind.options.find(kind => eventScope(kind) === scopes[0]) : undefined;
}

export type WorkshopEvent = {
  id: string;
  kind: WorkshopEventKind;
  targetId: string;
  targetName: string;
  createdAt: string;
};

export type WorkshopHooks = {
  available: boolean;
  items: {
    kind: WorkshopEventKind;
    delivery: "attempted" | "sent" | "failed" | null;
    attemptedAt: string | null;
  }[];
};
