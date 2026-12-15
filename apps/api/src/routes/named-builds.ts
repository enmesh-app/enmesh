import { hardwareNeeds, SaveBuildSchema } from "@enmesh/shared";
import { and, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import { hardwareRequests, guideSources, modelSets, namedBuilds, withOrgTx } from "../db/index.js";

export const buildRoutes = new Hono<{ Variables: AppVariables }>();
export const buildFields = { id: namedBuilds.id, revision: namedBuilds.revision, plan: namedBuilds.plan, updatedAt: namedBuilds.updatedAt };

buildRoutes.put("/:id/guide/builds", bodyLimit({ maxSize: 1024 * 1024 }), async c => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Write permission required." }, 403);
  }
  const { orgId } = principal;
  const model = z.uuid().safeParse(c.req.param("id"));
  const input = SaveBuildSchema.safeParse(await c.req.json().catch(() => null));
  if (!model.success || !input.success) return c.json({ error: "Review the build fields." }, 400);
  const { id, revision, plan } = input.data;
  const modelSetId = model.data;
  const saved = await withOrgTx(orgId, async tx => {
    const [set] = await tx.select({ id: modelSets.id }).from(modelSets)
      .where(and(eq(modelSets.orgId, orgId), eq(modelSets.id, modelSetId))).for("update");
    if (!set) return "missing";
    const scope = and(eq(namedBuilds.orgId, orgId), eq(namedBuilds.modelSetId, modelSetId));
    const [duplicate] = await tx.select({ id: namedBuilds.id }).from(namedBuilds)
      .where(and(scope, sql`lower(${namedBuilds.plan}->>'name') = lower(${plan.name})`));
    if (duplicate && duplicate.id !== id) return "duplicate";
    if (revision === 0) {
      const [latest] = await tx.select({ version: guideSources.version }).from(guideSources)
        .where(and(eq(guideSources.orgId, orgId), eq(guideSources.modelSetId, modelSetId)))
        .orderBy(desc(guideSources.version)).limit(1);
      if ((latest?.version ?? 0) !== plan.baseline) return "stale";
      const [created] = await tx.insert(namedBuilds).values({ orgId, modelSetId, id, revision: 1, plan })
        .onConflictDoNothing().returning(buildFields);
      return created ?? "stale";
    }
    // A decision can deactivate a requirement or change its quantity. Never leave a stale hold.
    const [current] = await tx.select({ id: namedBuilds.id }).from(namedBuilds)
      .where(and(scope, eq(namedBuilds.id, id), eq(namedBuilds.revision, revision))).for("update");
    if (!current) return "stale";
    const holds = await tx.select().from(hardwareRequests).where(and(eq(hardwareRequests.orgId, orgId),
      eq(hardwareRequests.modelSetId, modelSetId), eq(hardwareRequests.buildId, id)));
    if (holds.length) {
      const needs = hardwareNeeds(plan);
      for (const hold of holds) {
        const next = needs.get(hold.requirementId);
        if (!next || next.item !== hold.item || next.requested !== hold.requested) return "reserved";
      }
    }
    const [updated] = await tx.update(namedBuilds).set({ revision: revision + 1, plan, updatedAt: sql`clock_timestamp()` })
      .where(and(scope, eq(namedBuilds.id, id), eq(namedBuilds.revision, revision),
        sql`(${namedBuilds.plan}->>'baseline')::integer = ${plan.baseline}`)).returning(buildFields);
    return updated ?? "stale";
  });
  if (saved === "missing") return c.json({ error: "Model Set unavailable." }, 404);
  if (saved === "reserved") return c.json({ error: "Release the affected hardware reservation before you change this build." }, 409);
  if (saved === "duplicate") return c.json({ error: "Use a different build name." }, 409);
  if (saved === "stale") return c.json({ error: "The build or source changed. Reload the guide before you save." }, 409);
  return c.json(saved, revision ? 200 : 201);
});
