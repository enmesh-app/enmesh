import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requireAuth, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import { withOrgTx } from "../db/index.js";
import { deliveryCapabilities } from "../jobs/alert-delivery.js";

const channels = z.array(z.enum(["push", "email", "message", "webhook"])).max(4)
  .refine(values => new Set(values).size === values.length);
const subscription = z.strictObject({
  endpoint: z.url().max(2048),
  keys: z.strictObject({ p256dh: z.string().min(1).max(256), auth: z.string().min(1).max(256) }),
});

// Web Push makes a server-side request to the browser-provided endpoint.
// Limit it to known push services so a subscription cannot become SSRF.
export function trustedPushEndpoint(value: string) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password && !url.port && (
      host === "fcm.googleapis.com" || host === "web.push.apple.com" ||
      host === "updates.push.services.mozilla.com" || host === "wns2.notify.windows.com"
    );
  } catch {
    return false;
  }
}

export const deliveryRoutes = new Hono<{ Variables: AppVariables }>();

deliveryRoutes.use("*", requireAuth, bodyLimit({ maxSize: 4096 }), async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  const { authMethod, orgId, userId } = c.get("principal");
  if (authMethod === "api_key") return c.json({ error: "Sign in to manage alert delivery." }, 403);
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("Origin");
    if (origin !== new URL(config.appOrigin).origin) {
      return c.json({ error: "Use this Hub origin." }, 403);
    }
    if (c.req.method !== "DELETE" && c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return c.json({ error: "Expected JSON." }, 415);
    }
  }
  const membership = await withOrgTx(orgId, async tx => (await tx.execute(sql`
    SELECT 1 FROM memberships WHERE org_id=${orgId}::uuid AND user_id=${userId} LIMIT 1
  `)).rows[0]);
  if (!membership) return c.json({ error: "Workspace access denied." }, 403);
  return next();
});

deliveryRoutes.get("/", async c => {
  const { orgId, userId } = c.get("principal");
  const data = await withOrgTx(orgId, async tx => {
    const prefs = await tx.execute<{ channels: string[] }>(sql`
      SELECT channels FROM alert_delivery_preferences
      WHERE org_id=${orgId}::uuid AND user_id=${userId}
    `);
    const saved = await tx.execute<{ endpoint: string }>(sql`
      SELECT endpoint FROM alert_push_subscriptions
      WHERE org_id=${orgId}::uuid AND user_id=${userId} ORDER BY created_at DESC LIMIT 1
    `);
    const endpoint = saved.rows[0]?.endpoint;
    return {
      channels: prefs.rows[0]?.channels ?? [],
      subscriptionHash: endpoint ? createHash("sha256").update(endpoint).digest("hex") : null,
    };
  });
  return c.json({ ...data, capabilities: deliveryCapabilities });
});

deliveryRoutes.put("/preferences", async c => {
  const { orgId, userId } = c.get("principal");
  const input = channels.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Choose alert channels." }, 400);
  if (input.data.includes("push") && !deliveryCapabilities.push) {
    return c.json({ error: "Browser push is not configured." }, 409);
  }
  if (input.data.some(channel => channel !== "push") && !deliveryCapabilities.relay) {
    return c.json({ error: "The alert relay is not configured." }, 409);
  }
  await withOrgTx(orgId, tx => tx.execute(sql`
    INSERT INTO alert_delivery_preferences(org_id,user_id,channels)
    VALUES(${orgId}::uuid,${userId},${JSON.stringify(input.data)}::jsonb)
    ON CONFLICT(org_id,user_id) DO UPDATE SET channels=EXCLUDED.channels
  `));
  return c.json({ channels: input.data });
});

deliveryRoutes.post("/subscription", async c => {
  const { orgId, userId } = c.get("principal");
  if (!deliveryCapabilities.push) return c.json({ error: "Browser push is not configured." }, 409);
  const input = subscription.safeParse(await c.req.json().catch(() => null));
  if (!input.success || !trustedPushEndpoint(input.data.endpoint)) {
    return c.json({ error: "Invalid browser subscription." }, 400);
  }
  await withOrgTx(orgId, async tx => {
    await tx.execute(sql`DELETE FROM alert_push_subscriptions WHERE org_id=${orgId}::uuid AND user_id=${userId}`);
    await tx.execute(sql`
      INSERT INTO alert_push_subscriptions(org_id,user_id,endpoint,subscription)
      VALUES(${orgId}::uuid,${userId},${input.data.endpoint},${JSON.stringify(input.data)}::jsonb)
    `);
  });
  return c.json({ subscribed: true });
});

deliveryRoutes.delete("/subscription", async c => {
  const { orgId, userId } = c.get("principal");
  await withOrgTx(orgId, tx => tx.execute(sql`
    DELETE FROM alert_push_subscriptions WHERE org_id=${orgId}::uuid AND user_id=${userId}
  `));
  return c.json({ subscribed: false });
});
