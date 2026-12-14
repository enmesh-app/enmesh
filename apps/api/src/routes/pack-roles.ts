import { createHash } from "node:crypto";
import { decisionModelEnabled, PACK_ROLE_PAGE_SIZE, PackRoleChangesSchema, type PackRoleMember, type PackRolePage } from "@enmesh/shared";
import { and, count, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { isRenderedThumbnail, readMatchingThumbnail } from "../ai/duplicate-thumbnail-matching.js";
import { classifyUncertainPackMembers, suggestPackRole } from "../ai/pack-roles.js";
import { TypeSafeApiError } from "../ai/typesafe.js";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import { fileEntries, modelSetItems, modelSets, withOrgTx, workspaceSettings } from "../db/index.js";
import { availableBytes, visibleFile } from "./file-visibility.js";

const Params = z.object({ id: z.string().uuid(), offset: z.coerce.number().int().min(0).max(1_000_000).default(0) });
const MAX_PREVIEWS = 6;
type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

export const packRoleRoutes = new Hono<{ Variables: AppVariables }>();

async function packExists(tx: OrgTx, orgId: string, id: string) {
  const [set] = await tx.select({ id: modelSets.id }).from(modelSets)
    .where(and(eq(modelSets.orgId, orgId), eq(modelSets.id, id)));
  return Boolean(set);
}

async function packClassificationEnabled(tx: OrgTx, orgId: string) {
  if (!config.typesafe.apiKey) return false;
  const [row] = await tx.select({ settings: workspaceSettings.settingsJson })
    .from(workspaceSettings).where(eq(workspaceSettings.orgId, orgId));
  return decisionModelEnabled(row?.settings, "aiPackClassificationEnabled");
}

function eligibleMembers(orgId: string, packId: string) {
  return and(eq(modelSetItems.modelSetId, packId), eq(fileEntries.orgId, orgId), visibleFile(), availableBytes());
}

const fileFields = {
  id: fileEntries.id,
  filename: fileEntries.filename,
  relativePath: fileEntries.relativePath,
  innerPath: fileEntries.innerPath,
  format: fileEntries.format,
  category: fileEntries.category,
  contentDigest: fileEntries.sha256,
  thumbnailKey: fileEntries.thumbnailKey,
  metadata: fileEntries.extractedMetaJson,
  role: modelSetItems.role,
};
type Member = Pick<typeof fileEntries.$inferSelect, "id" | "filename" | "relativePath" | "innerPath" | "format" | "category" | "thumbnailKey">
  & { contentDigest: string | null; metadata: unknown; role: string };

function describeMember(row: Member): PackRoleMember {
  const path = (row.innerPath || row.relativePath || row.filename).split(/[\\/]/).filter(Boolean).slice(-4).join("/").slice(-400);
  const metadata = z.object({ slicerName: z.string().nullish() }).safeParse(row.metadata);
  const slicerName = metadata.data?.slicerName ?? null;
  const revision = createHash("sha256").update(JSON.stringify([
    row.id, row.role, row.filename, row.relativePath, row.innerPath, row.format,
    row.category, row.contentDigest, row.thumbnailKey, slicerName,
  ])).digest("hex");
  const role = row.role === "part" ? suggestPackRole(row.format, row.category, path, slicerName) : null;
  return { id: row.id, filename: row.filename, role: row.role, path, revision, suggestion: role ? { role, source: "rules" } : null };
}

async function loadPage(tx: OrgTx, orgId: string, packId: string, offset: number) {
  const where = eligibleMembers(orgId, packId);
  const rows = await tx.select(fileFields).from(modelSetItems)
    .innerJoin(fileEntries, eq(fileEntries.id, modelSetItems.fileEntryId))
    .where(where).orderBy(modelSetItems.sortOrder, fileEntries.id).limit(PACK_ROLE_PAGE_SIZE).offset(offset);
  const [total] = await tx.select({ count: count() }).from(modelSetItems)
    .innerJoin(fileEntries, eq(fileEntries.id, modelSetItems.fileEntryId)).where(where);
  return { rows, members: rows.map(describeMember), total: total?.count ?? 0 };
}

packRoleRoutes.get("/:id/pack-roles", async c => {
  const principal = c.get("principal");
  const { orgId } = principal;
  const params = Params.safeParse({ id: c.req.param("id"), offset: c.req.query("offset") });
  if (!params.success) return c.json({ error: "Invalid Model Set or page." }, 400);
  const { id, offset } = params.data;
  const canEdit = hasRequiredScopes(principal, ["write", "catalog:write"], "any");
  const page = await withOrgTx(orgId, async tx => {
    if (!await packExists(tx, orgId, id)) return null;
    const { members, total } = await loadPage(tx, orgId, id, offset);
    return { members, total, canEdit, modelEnabled: canEdit && await packClassificationEnabled(tx, orgId) };
  });
  if (!page) return c.json({ error: "Model Set not found." }, 404);
  // Retain the original v1 field for clients that predate modelEnabled.
  return c.json<PackRolePage & { jevEnabled: boolean }>({ ...page, jevEnabled: page.modelEnabled });
});

packRoleRoutes.post("/:id/pack-roles/suggest", async c => {
  const principal = c.get("principal");
  const { orgId } = principal;
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) return c.json({ error: "Write permission required." }, 403);
  const params = Params.safeParse({ id: c.req.param("id"), offset: c.req.query("offset") });
  if (!params.success) return c.json({ error: "Invalid Model Set or page." }, 400);
  const { id, offset } = params.data;
  const page = await withOrgTx(orgId, async tx => {
    if (!await packExists(tx, orgId, id)) return null;
    if (!await packClassificationEnabled(tx, orgId)) return "disabled";
    return loadPage(tx, orgId, id, offset);
  });
  if (!page) return c.json({ error: "Model Set not found." }, 404);
  if (page === "disabled") return c.json({ error: "Pack classification is off for this workspace." }, 403);

  let previews = 0;
  const candidates = await Promise.all(page.rows.map(async (row, index) => {
    const member = page.members[index]!;
    const candidate = row.role === "part" && !member.suggestion && (row.category === "mesh" || row.category === "cad");
    const includePreview = candidate && previews < MAX_PREVIEWS && isRenderedThumbnail(orgId, row.id, row.thumbnailKey);
    if (includePreview) previews++;
    return {
      path: member.path,
      format: row.format,
      hint: member.suggestion?.role ?? null,
      candidate,
      preview: includePreview ? await readMatchingThumbnail(config.derivativesDir, row.thumbnailKey!) : null,
    };
  }));
  try {
    const suggestions = await classifyUncertainPackMembers(config.typesafe, candidates);
    return c.json({
      members: page.members.map((member, index) => ({ ...member, suggestion: suggestions.get(index) ?? member.suggestion })),
      status: candidates.some(member => member.candidate) ? "complete" as const : "not_needed" as const,
    });
  } catch (error) {
    if (!(error instanceof TypeSafeApiError)) throw error;
    return c.json({ members: page.members, status: "unavailable" as const });
  }
});

packRoleRoutes.put("/:id/pack-roles", async c => {
  const principal = c.get("principal");
  const { orgId } = principal;
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) return c.json({ error: "Write permission required." }, 403);
  const target = Params.safeParse({ id: c.req.param("id") });
  const payload = PackRoleChangesSchema.safeParse(await c.req.json().catch(() => null));
  if (!target.success || !payload.success) return c.json({ error: "Invalid pack roles." }, 400);
  const { id } = target.data;
  const changes = payload.data;
  const result = await withOrgTx(orgId, async tx => {
    if (!await packExists(tx, orgId, id)) return "missing";
    const rows = await tx.select(fileFields).from(modelSetItems)
      .innerJoin(fileEntries, eq(fileEntries.id, modelSetItems.fileEntryId))
      .where(and(eligibleMembers(orgId, id), inArray(fileEntries.id, changes.map(change => change.id))))
      .orderBy(fileEntries.id).for("update", { of: modelSetItems });
    const revisions = new Map(rows.map(row => [row.id, describeMember(row).revision]));
    if (changes.some(change => revisions.get(change.id) !== change.revision)) return "changed";
    for (const change of changes) {
      await tx.update(modelSetItems).set({ role: change.role ?? "part" })
        .where(and(eq(modelSetItems.modelSetId, id), eq(modelSetItems.fileEntryId, change.id)));
    }
    return "saved";
  });
  if (result === "missing") return c.json({ error: "Model Set not found." }, 404);
  if (result === "changed") return c.json({ error: "Pack members changed. Reload the roles and try again." }, 409);
  return c.json({ saved: changes.length });
});
