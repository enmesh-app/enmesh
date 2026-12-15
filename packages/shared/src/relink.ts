import { z } from "zod";
import { ImportPathSchema } from "./printventory.js";

const folder = z.union([z.literal(""), ImportPathSchema.shape.path]);
export const RelinkPreviewSchema = z.object({
  from: z.string().uuid(), to: z.string().uuid(),
  oldFolder: folder, newFolder: folder,
  after: z.string().uuid().optional(),
}).refine(input => input.from !== input.to);
export const RelinkChoiceSchema = z.object({
  id: z.string().uuid(), target: z.string().uuid(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  path: ImportPathSchema.shape.path, destination: ImportPathSchema.shape.path,
});
export const RelinkApplySchema = z.object({
  mapping: RelinkPreviewSchema,
  choices: z.array(RelinkChoiceSchema).min(1).max(50),
});
export type RelinkMapping = z.infer<typeof RelinkPreviewSchema>;
export type RelinkChoice = z.infer<typeof RelinkChoiceSchema>;
export type RelinkPage = {
  sourceOffline: boolean;
  next?: string;
  rows: {
    id: string; path: string; changed: boolean; unavailable: boolean; inUse: boolean;
    choices: RelinkChoice[];
  }[];
};
export type RelinkHistory = {
  id: string; originalLibrary: string; originalPath: string; library: string; path: string; createdAt: string;
};
