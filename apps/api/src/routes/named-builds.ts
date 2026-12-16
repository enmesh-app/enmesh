import { isDeepStrictEqual } from "node:util";
import { AcceptStudioReviewSchema, compareStudioReview, CopyBuildSchema, copyBuildPlan, hardwareNeeds, SaveBuildSchema } from "@enmesh/shared";
import { and, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import { hardwareRequests, guideSources, modelSets, namedBuilds, withOrgTx } from "../db/index.js";

export const buildRoutes = new Hono<{ Variables: AppVariables }>();
export const buildFields = { id: namedBuilds.id, revision: namedBuilds.revision, plan: namedBuilds.plan, updatedAt: namedBuilds.updatedAt };

buildRoutes.post("/:id/guide/studio-review", bodyLimit({ maxSize: 16_384 }), async c => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["read", "catalog:read"], "any") ||
      !hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Read and write access required." }, 403);
  }
  const model = z.uuid().safeParse(c.req.param("id"));
  const input = AcceptStudioReviewSchema.safeParse(await c.req.json().catch(() => null));
  if (!model.success || !input.success) return c.json({ error: "Check the destination and review details." }, 400);
  const { orgId, buildId, revision, partId, offer } = input.data;
  if (orgId !== principal.orgId) return c.json({ error: "Workspace unavailable." }, 404);
  const result = await withOrgTx(orgId, async tx => {
    const scope = and(eq(namedBuilds.orgId, orgId), eq(namedBuilds.modelSetId, model.data), eq(namedBuilds.id, buildId));
    const [build] = await tx.select(buildFields).from(namedBuilds).where(scope).for("update");
    if (!build) return;
    const check = compareStudioReview(build.plan, partId, offer);
    if (check.duplicate) return build;
    if (build.revision !== revision) return "The build changed. Close this window and send the review again from Studio.";
    if (!check.part) return check.error;
    const entry = { part: check.part.name, partId, review: offer.review, manual: offer.manual };
    const plan = { ...build.plan, studioReviews: [...(build.plan.studioReviews ?? []), entry] };
    const [saved] = await tx.update(namedBuilds).set({ plan, revision: revision + 1, updatedAt: sql`clock_timestamp()` })
      .where(scope).returning(buildFields);
    return saved;
  });
  if (!result) return c.json({ error: "Build unavailable in this project." }, 404);
  if (typeof result === "string") return c.json({ error: result }, 409);
  return c.json(result);
});

buildRoutes.post("/:id/guide/copy", bodyLimit({ maxSize: 160_000 }), async c => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["read", "catalog:read"], "any") ||
      !hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Copying a plan requires catalog read and write access." }, 403);
  }
  const model = z.uuid().safeParse(c.req.param("id"));
  const input = CopyBuildSchema.safeParse(await c.req.json().catch(() => null));
  if (!model.success || !input.success) return c.json({ error: "Review the build name and selections." }, 400);
  const { orgId } = principal;
  const modelSetId = model.data;
  const { id, sourceId, sourceRevision } = input.data;
  const result = await withOrgTx(orgId, async tx => {
    // Lock in the same order as a normal save. Never reconstruct the plan
    // from the browser's preview or silently switch to a newer source.
    const [set] = await tx.select({ id: modelSets.id }).from(modelSets)
      .where(and(eq(modelSets.orgId, orgId), eq(modelSets.id, modelSetId))).for("update");
    if (!set) return "missing";
    const scope = and(eq(namedBuilds.orgId, orgId), eq(namedBuilds.modelSetId, modelSetId));
    const [source] = await tx.select(buildFields).from(namedBuilds)
      .where(and(scope, eq(namedBuilds.id, sourceId))).for("share");
    if (!source) return "missing";
    if (source.revision !== sourceRevision) return "stale";
    const plan = copyBuildPlan(source.plan, input.data);
    const [created] = await tx.insert(namedBuilds).values({ orgId, modelSetId, id, revision: 1, plan })
      .onConflictDoNothing().returning(buildFields);
    if (created) return { build: created, created: true };
    // A lost response can be retried with the same destination ID. Do not
    // overwrite a copy that another tab has already changed.
    const [existing] = await tx.select(buildFields).from(namedBuilds).where(and(scope, eq(namedBuilds.id, id)));
    if (!existing) return "duplicate";
    if (existing.revision !== 1 || !isDeepStrictEqual(existing.plan, plan)) return "stale";
    return { build: existing, created: false };
  });
  if (result === "missing") return c.json({ error: "This build is unavailable in this project." }, 404);
  if (result === "duplicate") return c.json({ error: "Use a different build name." }, 409);
  if (result === "stale") return c.json({ error: "The build changed. Reopen the guide and review the plan again." }, 409);
  return c.json(result.build, result.created ? 201 : 200);
});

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
