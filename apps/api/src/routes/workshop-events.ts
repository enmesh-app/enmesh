import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { eventKind, WorkshopEventKind, type WorkshopEvent, type WorkshopHooks } from "@enmesh/shared";
import { requireAuth, type AppVariables } from "../auth/middleware.js";
import { withOrgTx } from "../db/index.js";
import { deliveryCapabilities } from "../jobs/alert-delivery.js";

export const workshopEvents = new Hono<{ Variables: AppVariables }>();
workshopEvents.use("*", requireAuth, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});

// Keep cursors as decimal strings. JS numbers cannot represent every bigint.
workshopEvents.get("/", async c => {
  const principal = c.get("principal");
  const kind = eventKind(principal.apiKeyScopes ?? []);
  if (!kind) return c.json({ error: "Use a dedicated event key." }, 403);
  const after = c.req.query("after") ?? "0";
  if (!/^\d{1,19}$/.test(after) || BigInt(after) > 9223372036854775807n) {
    return c.json({ error: "Invalid event cursor." }, 400);
  }
  const { rows } = await withOrgTx(principal.orgId, tx => tx.execute<WorkshopEvent>(sql`
    SELECT seq::text AS id, kind, target_id AS "targetId", target_name AS "targetName", created_at AS "createdAt"
    FROM workshop_rule_results WHERE org_id=${principal.orgId} AND kind=${kind} AND seq>${after}::bigint
    ORDER BY seq LIMIT 100`));
  return c.json({ items: rows, after: rows.at(-1)?.id ?? after });
});

workshopEvents.use("/webhooks", async (c, next) => {
  const user = c.get("principal");
  if (user.authMethod === "api_key" || !["owner", "admin"].includes(user.orgRole)) {
    return c.json({ error: "Sign in as a workspace administrator." }, 403);
  }
  await next();
});

workshopEvents.get("/webhooks", async c => {
  const { orgId } = c.get("principal");
  const { rows } = await withOrgTx(orgId, tx => tx.execute<WorkshopHooks["items"][number]>(sql`
    SELECT kind, delivery, attempted_at AS "attemptedAt" FROM workshop_webhooks WHERE org_id=${orgId}`));
  return c.json<WorkshopHooks>({ available: deliveryCapabilities.relay, items: rows });
});

const change = z.strictObject({ kind: WorkshopEventKind, enabled: z.boolean() });
workshopEvents.put("/webhooks", async c => {
  const { orgId, userId } = c.get("principal");
  if (c.req.header("Content-Type")?.split(";")[0]?.trim() !== "application/json") {
    return c.json({ error: "Send JSON." }, 415);
  }
  const parsed = change.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Choose one event type." }, 400);
  const { kind, enabled } = parsed.data;
  if (enabled && !deliveryCapabilities.relay) return c.json({ error: "Configure the alert relay first." }, 409);
  await withOrgTx(orgId, async tx => {
    if (!enabled) {
      await tx.execute(sql`DELETE FROM workshop_webhooks WHERE org_id=${orgId} AND kind=${kind}`);
      return;
    }
    await tx.execute(sql`INSERT INTO workshop_webhooks (org_id, kind, user_id)
      VALUES (${orgId}, ${kind}, ${userId}) ON CONFLICT DO NOTHING`);
  });
  return c.json({ enabled });
});
