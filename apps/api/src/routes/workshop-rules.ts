import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { WorkshopRuleInputSchema } from "@enmesh/shared";
import { requireAuth, type AppVariables } from "../auth/middleware.js";
import { withOrgTx } from "../db/index.js";
import { exclusion, getRuleTargets, runWorkshopRulesOnce } from "../jobs/workshop-rules.js";

const id = z.uuid();
const json = z.strictObject({ enabled: z.boolean() });
export const ruleRoutes = new Hono<{ Variables: AppVariables }>();
ruleRoutes.use("*", requireAuth, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  const principal = c.get("principal");
  if (principal.authMethod === "api_key" || !["owner","admin"].includes(principal.orgRole)) {
    return c.json({ error: "A workspace owner or admin must manage rules." }, 403);
  }
  if (!["GET","HEAD"].includes(c.req.method) && c.req.header("Content-Type")?.split(";")[0] !== "application/json") {
    return c.json({ error: "Send JSON." }, 415);
  }
  await next();
});

ruleRoutes.get("", async c => {
  const { orgId } = c.get("principal");
  return c.json(await withOrgTx(orgId, async tx => {
    const settings = (await tx.execute<{ enabled: boolean }>(sql`
      SELECT enabled FROM workshop_rule_settings WHERE org_id=${orgId}::uuid`)).rows[0];
    const rules = (await tx.execute(sql`
      SELECT id,name,kind,group_name AS "group",threshold::float8 AS threshold,enabled
      FROM workshop_rules WHERE org_id=${orgId}::uuid ORDER BY created_at DESC`)).rows;
    const results = (await tx.execute(sql`
      SELECT seq::float8 AS seq,rule_id AS "ruleId",kind,target_id AS "targetId",
        target_name AS "targetName",name,status,created_at AS "createdAt"
      FROM workshop_rule_results WHERE org_id=${orgId}::uuid ORDER BY seq DESC LIMIT 100`)).rows;
    return { enabled: settings?.enabled ?? false, rules, results };
  }));
});

ruleRoutes.put("/settings", async c => {
  const value = json.safeParse(await c.req.json().catch(() => null));
  if (!value.success) return c.json({ error: "Choose on or off." }, 400);
  const { orgId } = c.get("principal");
  await withOrgTx(orgId, async tx => {
    const changed = await tx.execute(sql`INSERT INTO workshop_rule_settings(org_id,enabled)
      VALUES (${orgId}::uuid,${value.data.enabled})
      ON CONFLICT(org_id) DO UPDATE SET enabled=excluded.enabled,enabled_at=clock_timestamp()
      WHERE workshop_rule_settings.enabled <> excluded.enabled RETURNING org_id`);
    if (!changed.rows.length) return;
    // Re-enable from today's readings. Old samples cannot create a delayed task.
    await tx.execute(sql`DELETE FROM workshop_rule_samples WHERE org_id=${orgId}::uuid`);
  });
  return c.json(value.data);
});

ruleRoutes.post("/", async c => {
  const value = WorkshopRuleInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!value.success) return c.json({ error: "Check the rule." }, 400);
  const { orgId } = c.get("principal"), v = value.data;
  const rule = (await withOrgTx(orgId, tx => tx.execute(sql`
    INSERT INTO workshop_rules(org_id,name,kind,group_name,threshold)
    VALUES (${orgId}::uuid,${v.name},${v.kind},${v.group},${v.threshold})
    RETURNING id,name,kind,group_name AS "group",threshold::float8 AS threshold,enabled`))).rows[0];
  return c.json(rule, 201);
});

ruleRoutes.delete("/:id", async c => {
  const rid = id.safeParse(c.req.param("id"));
  if (!rid.success) return c.json({ error: "Invalid rule." }, 400);
  const { orgId } = c.get("principal");
  const row = (await withOrgTx(orgId, tx => tx.execute(sql`
    DELETE FROM workshop_rules WHERE org_id=${orgId}::uuid AND id=${rid.data}::uuid RETURNING id`))).rows[0];
  return row ? c.json({ removed: true }) : c.json({ error: "Rule not found." }, 404);
});

ruleRoutes.post("/:id/preview", async c => {
  const rid = id.safeParse(c.req.param("id"));
  if (!rid.success) return c.json({ error: "Invalid rule." }, 400);
  const { orgId } = c.get("principal");
  const result = await withOrgTx(orgId, async tx => {
    const rule = (await tx.execute<{ kind: "bed-cooled" | "low-stock"; group_name: string | null }>(sql`
      SELECT kind,group_name FROM workshop_rules WHERE org_id=${orgId}::uuid AND id=${rid.data}::uuid`)).rows[0];
    if (!rule) return null;
    const rows = await getRuleTargets(tx, orgId, rule.kind);
    const affected = [], excluded = [];
    for (const row of rows) {
      const reason = exclusion(rule, row);
      if (reason) excluded.push({ id: row.id, name: row.name, reason });
      else affected.push({ id: row.id, name: row.name });
    }
    return { affected, excluded };
  });
  return result ? c.json(result) : c.json({ error: "Rule not found." }, 404);
});

ruleRoutes.post("/evaluate", async c => {
  const { orgId } = c.get("principal");
  return c.json({ created: await runWorkshopRulesOnce(orgId) });
});

ruleRoutes.post("/results/:seq/complete", async c => {
  const seq = z.coerce.number().int().positive().safeParse(c.req.param("seq"));
  if (!seq.success) return c.json({ error: "Invalid result." }, 400);
  const { orgId } = c.get("principal");
  const row = (await withOrgTx(orgId, tx => tx.execute(sql`
    UPDATE workshop_rule_results SET status='done',completed_at=clock_timestamp()
    WHERE org_id=${orgId}::uuid AND seq=${seq.data} AND status='open' RETURNING seq`))).rows[0];
  return row ? c.json({ completed: true }) : c.json({ error: "Open result not found." }, 404);
});
