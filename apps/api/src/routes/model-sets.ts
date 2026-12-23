import { availableBytes } from "./file-visibility.js";
import { Hono } from "hono";
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import {
  CreateModelSetSchema,
  UpdateModelSetSchema,
  PrintRunFieldsSchema,
  inferUsageRights,
  isCommercialAllowed,
  parseSearchQuery,
} from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import {
  creators,
  fileEntries,
  gcodeRevisions,
  modelSetItems,
  modelSetTags,
  modelSets,
  tags,
  withOrgTx,
} from "../db/index.js";
import { z } from "zod";
import { createDerivativesDriver } from "../storage/index.js";
import { printStatsByModelSet, recordPrintRun } from "./print-history.js";
import { revisionRoutes } from "./gcode-revisions.js";
import { packRoleRoutes } from "./pack-roles.js";
import { releaseHardware } from "./hardware.js";
import { guideRoutes } from "./guides.js";

export const modelSetRoutes = new Hono<{ Variables: AppVariables }>();

modelSetRoutes.use("*", requireAuth);
modelSetRoutes.route("/", packRoleRoutes);
modelSetRoutes.route("/", guideRoutes);
modelSetRoutes.route("/", revisionRoutes);

modelSetRoutes.get("/", async (c) => {
  const { orgId } = c.get("principal");
  const modelSetId = z.string().uuid().optional().safeParse(c.req.query("modelSetId"));
  if (!modelSetId.success) return c.json({ error: "Invalid Model Set ID" }, 400);
  const q = c.req.query("q") ?? "";
  const commercialOnly = c.req.query("commercial") === "true";
  const licenseParam = c.req.query("license");
  const rightsParam = c.req.query("rights");
  const creatorId = c.req.query("creatorId");
  const limit = Math.min(Number(c.req.query("limit") ?? 60), 200);
  const offset = Math.max(Number(c.req.query("offset") ?? 0), 0);

  const ast = parseSearchQuery(q);
  const conditions = [eq(modelSets.orgId, orgId)];
  if (modelSetId.data) conditions.push(eq(modelSets.id, modelSetId.data));

  const effectiveRights = rightsParam ?? ast.rightsFilter;
  if (effectiveRights === "commercial_ready") {
    conditions.push(inArray(modelSets.usageRights, ["owned", "licensed"]));
  } else if (effectiveRights === "restricted") {
    conditions.push(inArray(modelSets.usageRights, ["personal_only", "third_party_exclusive"]));
  } else if (
    effectiveRights === "owned" ||
    effectiveRights === "licensed" ||
    effectiveRights === "personal_only" ||
    effectiveRights === "third_party_exclusive" ||
    effectiveRights === "unverified"
  ) {
    conditions.push(eq(modelSets.usageRights, effectiveRights));
  } else {
    const effectiveLicense =
      licenseParam === "commercial" || licenseParam === "non-commercial" || licenseParam === "unknown"
        ? licenseParam
        : commercialOnly
          ? "commercial"
          : ast.licenseFilter;

    if (effectiveLicense === "commercial") {
      conditions.push(inArray(modelSets.usageRights, ["owned", "licensed"]));
    } else if (effectiveLicense === "non-commercial") {
      conditions.push(inArray(modelSets.usageRights, ["personal_only", "third_party_exclusive"]));
    } else if (effectiveLicense === "unknown") {
      conditions.push(eq(modelSets.usageRights, "unverified"));
    }
  }

  if (creatorId) {
    conditions.push(eq(modelSets.creatorId, creatorId));
  }

  for (const term of ast.terms) {
    const pattern = `%${term}%`;
    conditions.push(
      or(
        ilike(modelSets.name, pattern),
        ilike(modelSets.description, pattern),
        ilike(modelSets.notes, pattern),
      )!,
    );
  }

  const result = await withOrgTx(orgId, async (tx) => {
    const rows = await tx
      .select({
        modelSet: modelSets,
        creatorName: creators.name,
      })
      .from(modelSets)
      .leftJoin(creators, eq(modelSets.creatorId, creators.id))
      .where(and(...conditions))
      .orderBy(desc(modelSets.updatedAt))
      .limit(limit)
      .offset(offset);

    const setIds = rows.map((r) => r.modelSet.id);
    const itemCounts = new Map<string, number>();
    const tagMap = new Map<string, string[]>();

    if (setIds.length > 0) {
      const counts = await tx
        .select({
          modelSetId: modelSetItems.modelSetId,
          total: sql<number>`count(*)::int`,
        })
        .from(modelSetItems)
        .innerJoin(fileEntries, eq(fileEntries.id, modelSetItems.fileEntryId))
        .where(and(inArray(modelSetItems.modelSetId, setIds), availableBytes()))
        .groupBy(modelSetItems.modelSetId);

      for (const row of counts) {
        itemCounts.set(row.modelSetId, row.total);
      }

      const tagRows = await tx
        .select({
          modelSetId: modelSetTags.modelSetId,
          tagName: tags.name,
        })
        .from(modelSetTags)
        .innerJoin(tags, eq(modelSetTags.tagId, tags.id))
        .where(inArray(modelSetTags.modelSetId, setIds));

      for (const row of tagRows) {
        const list = tagMap.get(row.modelSetId) ?? [];
        list.push(row.tagName);
        tagMap.set(row.modelSetId, list);
      }
    }

    const stats = new Map((setIds.length ? await printStatsByModelSet(tx, orgId, setIds) : [])
      .map(({ id, ...counts }) => [id, counts]));
    const linked = setIds.length ? await tx.select({
      id: modelSets.id, name: modelSets.name, linkedModelSetId: modelSets.linkedModelSetId,
    }).from(modelSets).where(and(eq(modelSets.orgId, orgId),
      inArray(modelSets.linkedModelSetId, setIds))) : [];
    const incoming = new Map<string, Array<{ id: string; name: string }>>();
    for (const row of linked) {
      if (!row.linkedModelSetId) continue;
      incoming.set(row.linkedModelSetId, [...(incoming.get(row.linkedModelSetId) ?? []),
        { id: row.id, name: row.name }]);
    }
    const outgoing = new Map((rows.some(row => row.modelSet.linkedModelSetId)
      ? await tx.select({ id: modelSets.id, name: modelSets.name }).from(modelSets)
        .where(and(eq(modelSets.orgId, orgId), inArray(modelSets.id,
          rows.flatMap(row => row.modelSet.linkedModelSetId ? [row.modelSet.linkedModelSetId] : []))))
      : []).map(row => [row.id, row]));
    const items = rows.map(({ modelSet, creatorName }) => ({
      ...modelSet,
      linkedModelSet: modelSet.linkedModelSetId ? outgoing.get(modelSet.linkedModelSetId) ?? null : null,
      linkedPatreonBonuses: incoming.get(modelSet.id) ?? [],
      creatorName: creatorName ?? null,
      itemCount: itemCounts.get(modelSet.id) ?? 0,
      printStats: stats.get(modelSet.id),
      tags: tagMap.get(modelSet.id) ?? [],
    }));

    return { items };
  });

  return c.json({ items: result.items, limit, offset });
});

modelSetRoutes.post("/", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Write permission required." }, 403);
  }
  const { orgId } = principal;
  const body = await c.req.json().catch(() => null);
  const parsed = CreateModelSetSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid Model Set payload", details: parsed.error.flatten() }, 400);
  }

  const input = parsed.data;
  const resolvedRights = inferUsageRights(input.usageRights, input.licenseSpdx);
  const commercial = isCommercialAllowed(
    input.commercialPrintsAllowed,
    input.licenseSpdx,
    resolvedRights,
  );

  const created = await withOrgTx(orgId, async (tx) => {
    const ids = [...new Set(input.fileEntryIds)];
    if (ids.length) {
      const files = await tx.select({ id: fileEntries.id }).from(fileEntries)
        .where(and(eq(fileEntries.orgId, orgId), inArray(fileEntries.id, ids), availableBytes()))
        .for("key share");
      if (files.length !== ids.length) return null;
    }
    if (input.creatorId) {
      const [creator] = await tx.select({ id: creators.id }).from(creators)
        .where(and(eq(creators.orgId, orgId), eq(creators.id, input.creatorId))).for("key share");
      if (!creator) return null;
    }
    const [setRow] = await tx
      .insert(modelSets)
      .values({
        orgId,
        name: input.name,
        description: input.description,
        creatorId: input.creatorId ?? null,
        sourceUrl: input.sourceUrl || null,
        licenseSpdx: input.licenseSpdx,
        usageRights: resolvedRights,
        rightsHolder: input.rightsHolder?.trim() || null,
        licenseGrantUrl: input.licenseGrantUrl || null,
        licenseExpiresAt: input.licenseExpiresAt ? new Date(input.licenseExpiresAt) : null,
        commercialPrintsAllowed: commercial,
        attributionRequired: input.attributionRequired,
        sourceTermsUrl: input.sourceTermsUrl || null,
        notes: input.notes,
      })
      .returning();

    if (input.fileEntryIds.length > 0) {
      await tx
        .insert(modelSetItems)
        .values(
          input.fileEntryIds.map((fileEntryId, idx) => ({
            modelSetId: setRow!.id,
            fileEntryId,
            sortOrder: idx,
          })),
        )
        .onConflictDoNothing();
    }

    for (const rawTag of input.tags) {
      const normalized = rawTag.trim().toLowerCase();
      if (!normalized) continue;
      let [tagRow] = await tx
        .select()
        .from(tags)
        .where(and(eq(tags.orgId, orgId), eq(tags.name, normalized)))
        .limit(1);
      if (!tagRow) {
        [tagRow] = await tx.insert(tags).values({ orgId, name: normalized }).returning();
      }
      if (tagRow) {
        await tx
          .insert(modelSetTags)
          .values({ modelSetId: setRow!.id, tagId: tagRow.id })
          .onConflictDoNothing();
      }
    }

    return setRow!;
  });

  if (!created) return c.json({ error: "Selected files or creator unavailable." }, 404);
  return c.json(created, 201);
});

modelSetRoutes.get("/:id/cover", async (c) => {
  const id = z.string().uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid Model Set ID" }, 400);
  const { orgId } = c.get("principal");
  const [model] = await withOrgTx(orgId, (tx) =>
    tx
      .select({ key: modelSets.coverThumbnailKey })
      .from(modelSets)
      .where(and(eq(modelSets.id, id.data), eq(modelSets.orgId, orgId)))
      .limit(1),
  );
  const key = model?.key;
  const format = key?.match(/\.(png|jpg|webp)$/)?.[1];
  if (!key || !format) return c.json({ error: "Model Set cover unavailable" }, 404);
  try {
    const bytes = await createDerivativesDriver().readBytes(key);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": format === "jpg" ? "image/jpeg" : `image/${format}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return c.json({ error: "Model Set cover unavailable" }, 404);
  }
});

modelSetRoutes.get("/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");

  const data = await withOrgTx(orgId, async (tx) => {
    const [setRow] = await tx
      .select()
      .from(modelSets)
      .where(and(eq(modelSets.id, id), eq(modelSets.orgId, orgId)))
      .limit(1);
    if (!setRow) return null;

    const files = await tx
      .select({
        file: fileEntries,
        role: modelSetItems.role,
        sortOrder: modelSetItems.sortOrder,
      })
      .from(modelSetItems)
      .innerJoin(fileEntries, eq(modelSetItems.fileEntryId, fileEntries.id))
      .where(and(eq(modelSetItems.modelSetId, id), eq(fileEntries.orgId, orgId), availableBytes()))
      .orderBy(modelSetItems.sortOrder);

    const tagRows = await tx
      .select({ id: tags.id, name: tags.name, color: tags.color })
      .from(modelSetTags)
      .innerJoin(tags, eq(modelSetTags.tagId, tags.id))
      .where(eq(modelSetTags.modelSetId, id));

    const creator = setRow.creatorId
      ? (
          await tx
            .select()
            .from(creators)
            .where(and(eq(creators.id, setRow.creatorId), eq(creators.orgId, orgId)))
            .limit(1)
        )[0] ?? null
      : null;

    const revisions = await tx.select().from(gcodeRevisions)
      .where(and(eq(gcodeRevisions.orgId, orgId), eq(gcodeRevisions.modelSetId, id)))
      .orderBy(desc(gcodeRevisions.version));
    return {
      ...setRow,
      gcodeRevisions: revisions,
      creator,
      tags: tagRows,
      files: files.map((f) => ({ ...f.file, role: f.role, sortOrder: f.sortOrder })),
    };
  });

  if (!data) return c.json({ error: "Model Set not found" }, 404);
  return c.json(data);
});

modelSetRoutes.patch("/:id", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Catalog write permission required." }, 403);
  }
  const { orgId } = principal;
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateModelSetSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid update payload", details: parsed.error.flatten() }, 400);
  }

  const input = parsed.data;
  const shouldUpdateRights =
    input.usageRights !== undefined ||
    input.commercialPrintsAllowed !== undefined ||
    input.licenseSpdx !== undefined;
  const resolvedRights = shouldUpdateRights
    ? inferUsageRights(input.usageRights, input.licenseSpdx)
    : undefined;
  const commercial = shouldUpdateRights
    ? isCommercialAllowed(input.commercialPrintsAllowed, input.licenseSpdx, resolvedRights)
    : undefined;

  const updated = await withOrgTx(orgId, async (tx) => {
    const [row] = await tx
      .update(modelSets)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.creatorId !== undefined ? { creatorId: input.creatorId } : {}),
        ...(input.sourceUrl !== undefined ? { sourceUrl: input.sourceUrl || null } : {}),
        ...(input.licenseSpdx !== undefined ? { licenseSpdx: input.licenseSpdx } : {}),
        ...(resolvedRights !== undefined ? { usageRights: resolvedRights } : {}),
        ...(input.rightsHolder !== undefined
          ? { rightsHolder: input.rightsHolder?.trim() || null }
          : {}),
        ...(input.licenseGrantUrl !== undefined
          ? { licenseGrantUrl: input.licenseGrantUrl || null }
          : {}),
        ...(input.licenseExpiresAt !== undefined
          ? {
              licenseExpiresAt: input.licenseExpiresAt ? new Date(input.licenseExpiresAt) : null,
            }
          : {}),
        ...(commercial !== undefined ? { commercialPrintsAllowed: commercial } : {}),
        ...(input.attributionRequired !== undefined
          ? { attributionRequired: input.attributionRequired }
          : {}),
        ...(input.sourceTermsUrl !== undefined
          ? { sourceTermsUrl: input.sourceTermsUrl || null }
          : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(modelSets.id, id), eq(modelSets.orgId, orgId)))
      .returning();
    return row ?? null;
  });

  if (!updated) return c.json({ error: "Model Set not found" }, 404);
  return c.json(updated);
});

modelSetRoutes.delete("/:id", async (c) => {
  const user = c.get("principal");
  if (!hasRequiredScopes(user, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Catalog write permission required." }, 403);
  }
  const { orgId } = user;
  const id = c.req.param("id");
  const deleted = await withOrgTx(orgId, async tx => {
    const scope = and(eq(modelSets.id, id), eq(modelSets.orgId, orgId));
    const [set] = await tx.select({ id: modelSets.id }).from(modelSets).where(scope).for("update");
    if (!set) return [];
    if (await releaseHardware(tx, user, { modelSetId: id })) {
      const event = { type: "hardware.changed", orgId, timestamp: new Date().toISOString() };
      await tx.execute(sql`SELECT pg_notify('enmesh_events', ${JSON.stringify(event)})`);
    }
    return tx.delete(modelSets).where(scope).returning({ id: modelSets.id });
  });
  if (deleted.length === 0) return c.json({ error: "Model Set not found" }, 404);
  return c.json({ deleted: true, id });
});

/**
 * Print-history callback contract (Printbuddy -> Enmesh Library, architecture.md §6.4).
 */
const ReportPrintRunSchema = PrintRunFieldsSchema.extend({ fileEntryId: z.string().uuid().optional() });

modelSetRoutes.post("/:id/prints", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["write", "prints:write", "printbuddy:write"], "any")) {
    return c.json({ error: "Print write permission required." }, 403);
  }
  const modelSetId = z.string().uuid().safeParse(c.req.param("id"));
  const parsed = ReportPrintRunSchema.safeParse(await c.req.json().catch(() => null));
  if (!modelSetId.success || !parsed.success) return c.json({ error: "Invalid print run payload." }, 400);
  const created = await recordPrintRun(principal.orgId, { modelSetId: modelSetId.data, ...parsed.data });
  return created ? c.json(created, 201) : c.json({ error: "Print source or filament not found." }, 404);
});
