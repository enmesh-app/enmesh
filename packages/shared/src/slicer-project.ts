import { z } from "zod";

export const ProjectSlicerSchema = z.enum(["orcaslicer", "bambustudio", "prusaslicer"]);
export type ProjectSlicer = z.infer<typeof ProjectSlicerSchema>;

const plateId = z.number().int().positive().max(0xffffffff);
export const PrepareProjectSchema = z.object({ slicer: ProjectSlicerSchema, plateId: plateId.optional() }).strict();

const LayoutItemSchema = z.object({
  object: z.number().int().positive(),
  name: z.string().max(1024),
  plate: plateId.nullable(),
  transform: z.array(z.number().finite()).length(12),
  bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  printable: z.boolean(),
  slots: z.array(z.number().int().nonnegative()).max(64),
  paint: z.string().max(64),
  assignment: z.string().max(194),
});
export type LayoutItem = z.infer<typeof LayoutItemSchema>;

const count = z.number().int().nonnegative().nullable();
export const ProjectReportSchema = z.object({
  source: z.union([ProjectSlicerSchema, z.literal("unknown")]),
  original: z.boolean(),
  objects: count,
  instances: count,
  plates: count,
  paintedFaces: count,
  filamentSlots: count,
  layout: z.object({
    choices: z.array(z.tuple([plateId, z.string().max(1024), z.number().int().positive()])).max(256),
    before: z.array(LayoutItemSchema).max(200),
    after: z.array(LayoutItemSchema).max(200),
    printer: z.string().max(1024).nullable(),
    materials: z.array(z.string().max(80)).max(64),
  }).optional(),
  warnings: z.array(z.string().max(1024)).max(32),
});
export type ProjectReport = z.infer<typeof ProjectReportSchema>;

export interface PreparedProject {
  target: ProjectSlicer;
  report: ProjectReport;
  filename: string;
  sizeBytes: number;
  cached: boolean;
  downloadPath: string;
  slicerUri: string;
  expiresAt: string;
}
