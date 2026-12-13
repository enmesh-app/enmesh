import { and, asc, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import { buildFields, buildRoutes } from "./named-builds.js";
import { attemptRoutes } from "./build-attempts.js";
import { buildAttempts, namedBuilds, fileEntries, guideSources, modelSetItems, modelSets, withOrgTx } from "../db/index.js";
import { availableBytes, visibleFile } from "./file-visibility.js";

export const guideRoutes = new Hono<{ Variables: AppVariables }>();

guideRoutes.route("/", buildRoutes);
guideRoutes.route("/", attemptRoutes);

guideRoutes.get("/recent-builds", async c => {
  const principal = c.get("principal");
  if (principal.authMethod === "api_key" && !hasRequiredScopes(principal, ["read", "catalog:read"], "any")) {
    return c.json({ error: "Read permission required." }, 403);
  }
  const { orgId } = principal;
  const activity = sql<Date>`greatest(${namedBuilds.updatedAt}, (
    SELECT max(a.updated_at) FROM build_attempts a WHERE a.org_id = ${namedBuilds.orgId}
    AND a.build_id = ${namedBuilds.id} AND a.model_set_id = ${namedBuilds.modelSetId}))`;
  const items = await withOrgTx(orgId, tx => tx.select({
    id: modelSets.id, name: modelSets.name, buildId: namedBuilds.id,
    title: sql<string>`${namedBuilds.plan}->>'name'`, activity,
  }).from(namedBuilds).innerJoin(modelSets, and(eq(modelSets.orgId, orgId), eq(modelSets.id, namedBuilds.modelSetId)))
    .where(eq(namedBuilds.orgId, orgId)).orderBy(desc(activity), namedBuilds.id));
  return c.json({ items });
});

guideRoutes.get("/:id/guide", async c => {
  const principal = c.get("principal");
  if (principal.authMethod === "api_key" && !hasRequiredScopes(principal, ["read", "catalog:read"], "any")) {
    return c.json({ error: "Read permission required." }, 403);
  }
  const { orgId } = principal;
  const id = z.uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid Model Set ID." }, 400);
  const data = await withOrgTx(orgId, async tx => {
    const [set] = await tx.select({ id: modelSets.id }).from(modelSets)
      .where(and(eq(modelSets.orgId, orgId), eq(modelSets.id, id.data)));
    if (!set) return;
    const records = await tx.select({ version: guideSources.version, capturedAt: guideSources.capturedAt,
      source: guideSources.source }).from(guideSources)
      .where(and(eq(guideSources.orgId, orgId), eq(guideSources.modelSetId, set.id)))
      .orderBy(asc(guideSources.version));
    const files = await tx.select({ id: fileEntries.id, filename: fileEntries.filename,
      format: fileEntries.format, path: fileEntries.innerPath, sha256: fileEntries.sha256 })
      .from(modelSetItems).innerJoin(fileEntries, eq(modelSetItems.fileEntryId, fileEntries.id))
      .where(and(eq(modelSetItems.modelSetId, set.id), eq(fileEntries.orgId, orgId), availableBytes(), visibleFile()))
      .orderBy(modelSetItems.sortOrder, fileEntries.id);
    const builds = await tx.select(buildFields).from(namedBuilds)
      .where(and(eq(namedBuilds.orgId, orgId), eq(namedBuilds.modelSetId, set.id)))
      .orderBy(desc(namedBuilds.updatedAt));
    const attempts = await tx.select().from(buildAttempts)
      .where(and(eq(buildAttempts.orgId, orgId), eq(buildAttempts.modelSetId, set.id)))
      .orderBy(asc(buildAttempts.createdAt), asc(buildAttempts.number));
    return { records, files, builds, attempts };
  });
  if (!data) return c.json({ error: "Model Set unavailable." }, 404);
  return c.json(data);
});
