import { isGcodeFile, isSliceSource, LinkGcodeSchema, type LinkGcode, type StudioRevisionFileSummary } from "@enmesh/shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import { fileEntries, gcodeRevisions, modelSetItems, modelSets, withOrgTx } from "../db/index.js";
import { availableBytes } from "./file-visibility.js";

type Tx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

// Both callers hold the Model Set row lock through version allocation and insert.
async function recordRevision(tx: Tx, orgId: string, modelSetId: string, link: LinkGcode) {
  const scope = and(eq(gcodeRevisions.orgId, orgId), eq(gcodeRevisions.modelSetId, modelSetId));
  const [existing] = await tx.select().from(gcodeRevisions).where(and(scope,
    eq(gcodeRevisions.fileEntryId, link.fileEntryId), eq(gcodeRevisions.sha256, link.sha256),
    eq(gcodeRevisions.sourceFileEntryId, link.sourceFileEntryId), eq(gcodeRevisions.sourceSha256, link.sourceSha256),
  ));
  if (existing) return existing;
  const [last] = await tx.select({ version: gcodeRevisions.version }).from(gcodeRevisions)
    .where(scope).orderBy(desc(gcodeRevisions.version)).limit(1);
  const [revision] = await tx.insert(gcodeRevisions)
    .values({ orgId, modelSetId, ...link, version: (last?.version ?? 0) + 1 }).returning();
  return revision!;
}

export async function linkStudioSlices(tx: Tx, orgId: string, modelSetId: string, files: StudioRevisionFileSummary[]) {
  const meshes = files.filter((file) => file.category === "mesh" && isSliceSource(file));
  const sources = meshes.length ? meshes : files.filter(isSliceSource);
  const slices = files.filter(isGcodeFile);
  if (sources.length !== 1 || !slices.length) return;
  const source = sources[0]!;
  await tx.select({ id: modelSets.id }).from(modelSets)
    .where(and(eq(modelSets.orgId, orgId), eq(modelSets.id, modelSetId))).for("update");
  for (const file of slices) {
    await recordRevision(tx, orgId, modelSetId, {
      fileEntryId: file.fileEntryId, sha256: file.sha256,
      sourceFileEntryId: source.fileEntryId, sourceSha256: source.sha256,
    });
  }
}

export const revisionRoutes = new Hono<{ Variables: AppVariables }>();

revisionRoutes.post("/:id/gcode-revisions", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Write permission required." }, 403);
  }
  const { orgId } = principal;
  const id = z.string().uuid().safeParse(c.req.param("id"));
  const body = LinkGcodeSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !body.success) return c.json({ error: "Invalid revision." }, 400);
  const modelSetId = id.data;
  const link = body.data;
  const result = await withOrgTx(orgId, async (tx) => {
    const [set] = await tx.select({ id: modelSets.id }).from(modelSets)
      .where(and(eq(modelSets.id, modelSetId), eq(modelSets.orgId, orgId))).for("update");
    if (!set) return null;
    const [member] = await tx.select().from(modelSetItems).where(and(
      eq(modelSetItems.modelSetId, modelSetId), eq(modelSetItems.fileEntryId, link.sourceFileEntryId),
    )).for("share");
    if (!member) return null;
    const files = await tx.select().from(fileEntries).where(and(eq(fileEntries.orgId, orgId), availableBytes(),
      inArray(fileEntries.id, [link.fileEntryId, link.sourceFileEntryId]),
    )).orderBy(fileEntries.id).for("share");
    const file = files.find((row) => row.id === link.fileEntryId);
    const source = files.find((row) => row.id === link.sourceFileEntryId);
    if (!file || !source || !isGcodeFile(file) || !isSliceSource(source)) return null;
    if (file.sha256 !== link.sha256 || source.sha256 !== link.sourceSha256) return "stale";
    await tx.insert(modelSetItems).values({ modelSetId, fileEntryId: file.id, role: "gcode" }).onConflictDoNothing();
    return recordRevision(tx, orgId, modelSetId, link);
  });
  if (!result) return c.json({ error: "Model Set, source, or slice unavailable." }, 404);
  if (result === "stale") return c.json({ error: "A file changed. Reload both files." }, 409);
  return c.json(result);
});
