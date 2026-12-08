import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { and, asc, eq } from "drizzle-orm";
import {
  CreateCollectionSchema,
  CreateCreatorSchema,
  UpdateCreatorSchema,
  parseSearchQuery,
} from "@enmesh/shared";
import { z } from "zod";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import { collections, creators, tags, withOrgTx } from "../db/index.js";
import { listOrgJobs, liveEventBus } from "../jobs/queue.js";
import { canLinkCreators, creatorMatchingEnabled, creatorMatchRoutes, listCreatorLinks } from "./creator-matching.js";

export const catalogRoutes = new Hono<{ Variables: AppVariables }>();

catalogRoutes.use("*", requireAuth);
catalogRoutes.route("/creators", creatorMatchRoutes);

// --- Creators ---
catalogRoutes.get("/creators", async (c) => {
  const principal = c.get("principal");
  const { orgId } = principal;
  const canLink = canLinkCreators(principal);
  const result = await withOrgTx(orgId, async tx => ({
    items: await tx.select().from(creators).where(eq(creators.orgId, orgId)).orderBy(asc(creators.name)),
    links: await listCreatorLinks(tx, orgId),
    matchingEnabled: canLink && await creatorMatchingEnabled(tx, orgId),
  }));
  return c.json({ ...result, canLink });
});

catalogRoutes.post("/creators", async (c) => {
  const { orgId } = c.get("principal");
  const body = await c.req.json().catch(() => null);
  const parsed = CreateCreatorSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid creator payload", details: parsed.error.flatten() }, 400);
  }
  const [created] = await withOrgTx(orgId, (tx) =>
    tx
      .insert(creators)
      .values({
        orgId,
        name: parsed.data.name,
        websiteUrl: parsed.data.websiteUrl || null,
        notes: parsed.data.notes,
        commercialMembershipStatus: parsed.data.commercialMembershipStatus,
        commercialTierName: parsed.data.commercialTierName?.trim() || null,
        commercialExpiresAt: parsed.data.commercialExpiresAt
          ? new Date(parsed.data.commercialExpiresAt)
          : null,
        commercialTermsUrl: parsed.data.commercialTermsUrl || null,
      })
      .returning(),
  );
  return c.json(created, 201);
});

catalogRoutes.patch("/creators/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateCreatorSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid creator update", details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  const [updated] = await withOrgTx(orgId, (tx) =>
    tx
      .update(creators)
      .set({
        ...(d.name !== undefined ? { name: d.name } : {}),
        ...(d.websiteUrl !== undefined ? { websiteUrl: d.websiteUrl || null } : {}),
        ...(d.notes !== undefined ? { notes: d.notes } : {}),
        ...(d.commercialMembershipStatus !== undefined
          ? { commercialMembershipStatus: d.commercialMembershipStatus }
          : {}),
        ...(d.commercialTierName !== undefined
          ? { commercialTierName: d.commercialTierName?.trim() || null }
          : {}),
        ...(d.commercialExpiresAt !== undefined
          ? { commercialExpiresAt: d.commercialExpiresAt ? new Date(d.commercialExpiresAt) : null }
          : {}),
        ...(d.commercialTermsUrl !== undefined
          ? { commercialTermsUrl: d.commercialTermsUrl || null }
          : {}),
      })
      .where(and(eq(creators.id, id), eq(creators.orgId, orgId)))
      .returning(),
  );
  if (!updated) return c.json({ error: "Creator not found" }, 404);
  return c.json(updated);
});

catalogRoutes.delete("/creators/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");
  const deleted = await withOrgTx(orgId, (tx) =>
    tx
      .delete(creators)
      .where(and(eq(creators.id, id), eq(creators.orgId, orgId)))
      .returning({ id: creators.id }),
  );
  if (deleted.length === 0) return c.json({ error: "Creator not found" }, 404);
  return c.json({ deleted: true, id });
});

// --- Tags ---
catalogRoutes.get("/tags", async (c) => {
  const { orgId } = c.get("principal");
  const items = await withOrgTx(orgId, (tx) =>
    tx.select().from(tags).where(eq(tags.orgId, orgId)).orderBy(asc(tags.name)),
  );
  return c.json({ items });
});

const CreateTagSchema = z.object({
  name: z.string().min(1).max(64),
  color: z.string().max(32).optional(),
});

catalogRoutes.post("/tags", async (c) => {
  const { orgId } = c.get("principal");
  const body = await c.req.json().catch(() => null);
  const parsed = CreateTagSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid tag payload", details: parsed.error.flatten() }, 400);
  }
  const normalized = parsed.data.name.trim().toLowerCase();
  const [created] = await withOrgTx(orgId, (tx) =>
    tx
      .insert(tags)
      .values({ orgId, name: normalized, color: parsed.data.color })
      .onConflictDoNothing()
      .returning(),
  );
  if (!created) {
    const [existing] = await withOrgTx(orgId, (tx) =>
      tx.select().from(tags).where(and(eq(tags.orgId, orgId), eq(tags.name, normalized))).limit(1),
    );
    return c.json(existing);
  }
  return c.json(created, 201);
});

// --- Collections (Manual & Smart Collections) ---
catalogRoutes.get("/collections", async (c) => {
  const { orgId } = c.get("principal");
  const items = await withOrgTx(orgId, (tx) =>
    tx.select().from(collections).where(eq(collections.orgId, orgId)).orderBy(asc(collections.name)),
  );
  return c.json({ items });
});

catalogRoutes.post("/collections", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Write permission required." }, 403);
  }
  const { orgId } = principal;
  const body = await c.req.json().catch(() => null);
  const parsed = CreateCollectionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid collection payload", details: parsed.error.flatten() }, 400);
  }
  const filterAstJson =
    parsed.data.isSmart
      ? parseSearchQuery(parsed.data.filterQuery ?? "")
      : null;

  const [created] = await withOrgTx(orgId, (tx) =>
    tx
      .insert(collections)
      .values({
        orgId,
        name: parsed.data.name,
        description: parsed.data.description,
        isSmart: parsed.data.isSmart,
        filterAstJson,
      })
      .returning(),
  );
  return c.json(created, 201);
});

// --- Jobs & Live SSE Progress (Postgres LISTEN/NOTIFY) ---
catalogRoutes.get("/jobs", async (c) => {
  const { orgId } = c.get("principal");
  const limit = Math.min(Number(c.req.query("limit") ?? 50), 100);
  const items = await listOrgJobs(orgId, limit);
  return c.json({ items });
});

catalogRoutes.get("/events", (c) => {
  const { orgId } = c.get("principal");
  return streamSSE(c, async (stream) => {
    await stream.writeSSE({
      event: "connected",
      data: JSON.stringify({ orgId, timestamp: new Date().toISOString() }),
    });

    const unsubscribe = liveEventBus.subscribe(orgId, (event) => {
      void stream.writeSSE({
        event: event.type,
        data: JSON.stringify(event),
      });
    });

    const heartbeat = setInterval(() => {
      void stream.writeSSE({
        event: "heartbeat",
        data: JSON.stringify({ timestamp: new Date().toISOString() }),
      });
    }, 20_000);

    stream.onAbort(() => {
      clearInterval(heartbeat);
      unsubscribe();
    });

    // Keep SSE stream open until client disconnects
    await new Promise<void>((resolve) => {
      stream.onAbort(() => resolve());
    });
  });
});
