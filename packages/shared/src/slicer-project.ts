import { z } from "zod";

export const ProjectSlicerSchema = z.enum(["orcaslicer", "bambustudio", "prusaslicer"]);
export type ProjectSlicer = z.infer<typeof ProjectSlicerSchema>;

export const PrepareProjectSchema = z.object({ slicer: ProjectSlicerSchema }).strict();

const count = z.number().int().nonnegative().nullable();
export const ProjectReportSchema = z.object({
  source: z.union([ProjectSlicerSchema, z.literal("unknown")]),
  original: z.boolean(),
  objects: count,
  instances: count,
  plates: count,
  paintedFaces: count,
  filamentSlots: count,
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
