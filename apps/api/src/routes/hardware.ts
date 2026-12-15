import { allocateHardware, HardwareChangeSchema, hardwareNeeds, type HardwareChange, type HardwareEvent } from "@enmesh/shared";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { hasRequiredScopes, requireAuth, type AppVariables, type AuthPrincipal } from "../auth/middleware.js";
import { publishLiveEvent } from "../jobs/queue.js";
import { hardwareEvents as events, hardwareRequests as requests, hardwareStock as stock,
  modelSets, namedBuilds as builds, withOrgTx } from "../db/index.js";

type Tx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
const buildJoin = and(eq(builds.orgId, requests.orgId), eq(builds.modelSetId, requests.modelSetId), eq(builds.id, requests.buildId));
const projectJoin = and(eq(modelSets.orgId, requests.orgId), eq(modelSets.id, requests.modelSetId));
const stockJoin = and(eq(stock.orgId, requests.orgId), eq(stock.id, requests.stockId));

// Read counts and all competing requests in the same snapshot.
export async function hardwareItems(tx: Tx, orgId: string) {
  const rows = await tx.select({
    stock: { id: stock.id, name: stock.name, onHand: stock.onHand, revision: stock.revision },
    request: requests, project: modelSets.name, build: sql<string>`${builds.plan}->>'name'`,
  }).from(stock).leftJoin(requests, stockJoin).leftJoin(builds, buildJoin).leftJoin(modelSets, projectJoin)
    .where(eq(stock.orgId, orgId)).orderBy(asc(stock.name), asc(requests.position));
  const items = new Map(rows.map(row => [row.stock.id, row.stock]));
  return allocateHardware([...items.values()], rows.flatMap(({ request, project, build }) => {
    if (!request) return [];
    const { orgId: _, position: __, ...fields } = request;
    return [{ ...fields, project: project!, build }];
  }));
}

function record(tx: Tx, user: AuthPrincipal, event: HardwareEvent) {
  return tx.insert(events).values({ orgId: user.orgId, actorId: user.userId, actor: user.name, event });
}

// Lock the actual requests so two releases cannot create two events for the same hold.
export async function releaseHardware(tx: Tx, user: AuthPrincipal, scope: { requestId: string } | { modelSetId: string }) {
  const rows = await tx.select({ request: requests, name: stock.name, project: modelSets.name,
    build: sql<string>`${builds.plan}->>'name'` }).from(requests)
    .innerJoin(stock, stockJoin).innerJoin(builds, buildJoin).innerJoin(modelSets, projectJoin)
    .where(and(eq(requests.orgId, user.orgId), "requestId" in scope ?
      eq(requests.id, scope.requestId) : eq(requests.modelSetId, scope.modelSetId)))
    .orderBy(requests.position).for("update", { of: requests });
  for (const { request, name, project, build } of rows) {
    await tx.delete(requests).where(and(eq(requests.orgId, user.orgId), eq(requests.id, request.id)));
    await record(tx, user, { action: "release", stockId: request.stockId, name, quantity: request.requested,
      project, build, item: request.item, requestId: request.id });
  }
  return rows.length;
}

async function change(tx: Tx, user: AuthPrincipal, input: HardwareChange) {
  const { orgId } = user;
  const { action } = input;
  if (action === "release") {
    return await releaseHardware(tx, user, input) ? null : "This reservation no longer exists.";
  }
  if (action === "create" || action === "count") {
    const [item] = action === "create" ?
      await tx.insert(stock).values({ orgId, name: input.name, onHand: input.onHand }).onConflictDoNothing().returning() :
      await tx.update(stock).set({ onHand: input.onHand, revision: input.revision + 1 })
        .where(and(eq(stock.orgId, orgId), eq(stock.id, input.stockId), eq(stock.revision, input.revision))).returning();
    if (!item) return action === "create" ? "Choose a different stock name." : "The stock count changed. Review it again.";
    await record(tx, user, { action, stockId: item.id, name: item.name, quantity: item.onHand });
    return null;
  }

  const { modelSetId, buildId, requirementId, stockId } = input;
  // Take the project lock before the build lock, as in save and delete.
  const [project] = await tx.select({ name: modelSets.name }).from(modelSets)
    .where(and(eq(modelSets.id, modelSetId), eq(modelSets.orgId, orgId))).for("share");
  if (!project) return "This project is unavailable.";
  const [row] = await tx.select({ plan: builds.plan }).from(builds)
    .where(and(eq(builds.orgId, orgId), eq(builds.modelSetId, modelSetId), eq(builds.id, buildId),
      eq(builds.revision, input.revision))).for("update", { of: builds });
  const need = row && hardwareNeeds(row.plan).get(requirementId);
  if (!row || !need) return "Review the current hardware requirement before you reserve stock.";
  // Serialize new requests for this item before assigning their FIFO positions.
  const [item] = await tx.select().from(stock).where(and(eq(stock.id, stockId), eq(stock.orgId, orgId))).for("update");
  if (!item) return "Choose an available stock item.";
  const [request] = await tx.insert(requests).values({ orgId, stockId, modelSetId, buildId, requirementId, ...need })
    .onConflictDoNothing().returning();
  if (!request) return "This build already requested stock for this item.";
  await record(tx, user, { action, stockId, name: item.name, quantity: need.requested,
    project: project.name, build: row.plan.name, item: need.item, requestId: request.id });
  return null;
}

export const hardwareRoutes = new Hono<{ Variables: AppVariables }>();
hardwareRoutes.use("*", requireAuth, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});
hardwareRoutes.get("/", async c => {
  const user = c.get("principal");
  if (user.authMethod === "api_key" && !hasRequiredScopes(user, ["read", "catalog:read"], "any")) {
    return c.json({ error: "Catalog read permission required." }, 403);
  }
  return c.json(await withOrgTx(user.orgId, async tx => ({
    items: await hardwareItems(tx, user.orgId),
    history: await tx.select({ id: events.id, actor: events.actor, event: events.event, createdAt: events.createdAt })
      .from(events).where(eq(events.orgId, user.orgId)).orderBy(desc(events.id)).limit(50),
  }), { isolationLevel: "repeatable read" }));
});
hardwareRoutes.post("/", bodyLimit({ maxSize: 4096 }), async c => {
  const user = c.get("principal");
  if (!hasRequiredScopes(user, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Catalog write permission required." }, 403);
  }
  const input = HardwareChangeSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Review the hardware and quantities." }, 400);
  const error = await withOrgTx(user.orgId, tx => change(tx, user, input.data));
  if (error) return c.json({ error }, 409);
  await publishLiveEvent({ type: "hardware.changed", orgId: user.orgId, timestamp: new Date().toISOString() });
  return c.json({ saved: true });
});
