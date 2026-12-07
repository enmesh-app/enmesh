import { and, asc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { BulkFileEditSchema, isCommercialAllowed, UsageRightsStatusSchema } from "@enmesh/shared";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import { creators, fileEntries, fileEntryTags, tags, withOrgTx } from "../db/index.js";
import { visibleFile } from "./file-visibility.js";

export const bulkFileRoutes = new Hono<{ Variables: AppVariables }>();
bulkFileRoutes.patch("/bulk", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Write permission required." }, 403);
  }
  const parsed = BulkFileEditSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid bulk edit." }, 400);
  const { orgId } = principal;
  const { fileIds, creatorId, addTags, removeTags, usageRights, rightsHolder, licenseSpdx } =
    parsed.data;
  const add = [...new Set(addTags?.map((name) => name.toLowerCase()))].sort();
  const remove = [...new Set(removeTags?.map((name) => name.toLowerCase()))];
  if (add.some((name) => remove.includes(name)))
    return c.json({ error: "A tag cannot be added and removed together." }, 400);
  const error = await withOrgTx(orgId, async (tx) => {
    const files = await tx
      .select()
      .from(fileEntries)
      .where(and(eq(fileEntries.orgId, orgId), inArray(fileEntries.id, fileIds), visibleFile()))
      .orderBy(asc(fileEntries.id))
      .for("update");
    if (files.length !== fileIds.length) return "One or more selected files are unavailable.";
    if (creatorId) {
      const [creator] = await tx
        .select({ id: creators.id })
        .from(creators)
        .where(and(eq(creators.id, creatorId), eq(creators.orgId, orgId)))
        .for("key share");
      if (!creator) return "Creator not found.";
    }
    for (const file of files) {
      const effectiveRights =
        usageRights ?? UsageRightsStatusSchema.safeParse(file.usageRights).data ?? "unverified";
      await tx
        .update(fileEntries)
        .set({
          creatorId,
          usageRights,
          rightsHolder: rightsHolder === undefined ? undefined : rightsHolder || null,
          licenseSpdx,
          commercialPrintsAllowed:
            usageRights !== undefined || licenseSpdx !== undefined
              ? isCommercialAllowed(undefined, licenseSpdx ?? file.licenseSpdx, effectiveRights)
              : undefined,
          updatedAt: new Date(),
        })
        .where(and(eq(fileEntries.id, file.id), eq(fileEntries.orgId, orgId)));
    }
    if (add.length) {
      await tx
        .insert(tags)
        .values(add.map((name) => ({ name, orgId })))
        .onConflictDoNothing();
      const rows = await tx
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.orgId, orgId), inArray(tags.name, add)));
      await tx
        .insert(fileEntryTags)
        .values(
          files.flatMap((file) =>
            rows.map((tag) => ({
              fileEntryId: file.id,
              tagId: tag.id,
            })),
          ),
        )
        .onConflictDoNothing();
    }
    if (remove.length) {
      const ids = tx
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.orgId, orgId), inArray(tags.name, remove)));
      await tx
        .delete(fileEntryTags)
        .where(and(inArray(fileEntryTags.fileEntryId, fileIds), inArray(fileEntryTags.tagId, ids)));
    }
    return null;
  });
  if (error) return c.json({ error }, 404);
  return c.json({ updated: fileIds.length });
});
