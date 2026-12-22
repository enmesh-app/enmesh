import { and, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  CreatePrintRunSchema,
  PrintHistoryQuerySchema,
  UpdatePrintRunSchema,
  type CreatePrintRun,
} from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import {
  fileEntries, filaments, modelSets, modelSetItems, printRuns, withOrgTx,
} from "../db/index.js";
import { publishLiveEvent } from "../jobs/queue.js";

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
const idSchema = z.string().uuid();
const runWriteScopes = ["write", "prints:write", "printbuddy:write"];
const counts = {
  succeeded: sql<number>`(count(*) FILTER (WHERE ${printRuns.status} = 'succeeded'))::int`,
  failed: sql<number>`(count(*) FILTER (WHERE ${printRuns.status} = 'failed'))::int`,
  cancelled: sql<number>`(count(*) FILTER (WHERE ${printRuns.status} = 'cancelled'))::int`,
};

export function runsForModelSet(modelSetId: SQL | string) {
  return or(
    eq(printRuns.modelSetId, modelSetId),
    and(isNull(printRuns.modelSetId), sql`EXISTS (
      SELECT 1 FROM ${modelSetItems}
      WHERE ${modelSetItems.modelSetId} = ${modelSetId}
        AND ${modelSetItems.fileEntryId} = ${printRuns.fileEntryId}
    )`),
  );
}

export async function printStatsByModelSet(tx: OrgTx, orgId: string, ids: string[]) {
  return tx.select({ id: modelSets.id, ...counts })
    .from(modelSets)
    .leftJoin(printRuns, and(eq(printRuns.orgId, orgId), runsForModelSet(sql`${modelSets.id}`)))
    .where(and(eq(modelSets.orgId, orgId), inArray(modelSets.id, ids)))
    .groupBy(modelSets.id);
}

export async function printTargetsExist(
  tx: OrgTx,
  orgId: string,
  { fileEntryId, modelSetId, filamentId }: Pick<CreatePrintRun, "fileEntryId" | "modelSetId" | "filamentId">,
) {
  if (fileEntryId) {
    const [file] = await tx.select({ id: fileEntries.id }).from(fileEntries)
      .where(and(eq(fileEntries.id, fileEntryId), eq(fileEntries.orgId, orgId))).for("key share");
    if (!file) return false;
  }
  if (modelSetId) {
    const [model] = await tx.select({ id: modelSets.id }).from(modelSets)
      .where(and(eq(modelSets.id, modelSetId), eq(modelSets.orgId, orgId))).for("key share");
    if (!model) return false;
  }
  if (filamentId) {
    const [spool] = await tx.select({ id: filaments.id }).from(filaments)
      .where(and(eq(filaments.id, filamentId), eq(filaments.orgId, orgId))).for("key share");
    if (!spool) return false;
  }
  return true;
}

async function announceRunChange(orgId: string) {
  await publishLiveEvent({ type: "prints.changed", orgId, timestamp: new Date().toISOString() });
}

export async function recordPrintRun(orgId: string, input: CreatePrintRun) {
  const created = await withOrgTx(orgId, async (tx) => {
    if (!(await printTargetsExist(tx, orgId, input))) return undefined;
    const [row] = await tx.insert(printRuns).values({ ...input, orgId }).returning();
    return row;
  });
  if (created) await announceRunChange(orgId);
  return created;
}

export const printHistoryRoutes = new Hono<{ Variables: AppVariables }>();
printHistoryRoutes.use("*", requireAuth);

printHistoryRoutes.get("/", async (c) => {
  const { orgId } = c.get("principal");
  const parsed = PrintHistoryQuerySchema.safeParse(c.req.query());
  if (!parsed.success) return c.json({ error: "Invalid print history filter." }, 400);
  const { fileEntryId, modelSetId, limit, offset } = parsed.data;
  const fileRuns = fileEntryId ? or(
    eq(printRuns.fileEntryId, fileEntryId),
    and(isNull(printRuns.fileEntryId), sql`EXISTS (
      SELECT 1 FROM ${modelSetItems}
      WHERE ${modelSetItems.modelSetId} = ${printRuns.modelSetId}
        AND ${modelSetItems.fileEntryId} = ${fileEntryId}
    )`),
  ) : undefined;
  const where = and(eq(printRuns.orgId, orgId), modelSetId ? runsForModelSet(modelSetId) : fileRuns);

  const data = await withOrgTx(orgId, async (tx) => {
    const items = await tx.select({
      run: printRuns, filamentName: filaments.colorName,
    }).from(printRuns).leftJoin(filaments,
      and(eq(filaments.orgId, orgId), eq(filaments.id, printRuns.filamentId)),
    ).where(where).orderBy(desc(printRuns.createdAt), desc(printRuns.id)).limit(limit).offset(offset);
    const [stats] = await tx.select({ ...counts, total: sql<number>`count(*)::int` }).from(printRuns).where(where);
    return { items: items.map(({ run, filamentName }) => ({ ...run, filamentName })), stats, limit, offset };
  });
  return c.json(data);
});

printHistoryRoutes.post("/", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, runWriteScopes, "any")) return c.json({ error: "Print write permission required." }, 403);
  const parsed = CreatePrintRunSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid print run." }, 400);
  const created = await recordPrintRun(principal.orgId, parsed.data);
  return created ? c.json(created, 201) : c.json({ error: "Print source or filament not found." }, 404);
});

printHistoryRoutes.patch("/:id", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, runWriteScopes, "any")) return c.json({ error: "Print write permission required." }, 403);
  const id = idSchema.safeParse(c.req.param("id"));
  const parsed = UpdatePrintRunSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !parsed.success) return c.json({ error: "Invalid print run update." }, 400);
  const { orgId } = principal;
  const updated = await withOrgTx(orgId, async (tx) => {
    if (!(await printTargetsExist(tx, orgId, parsed.data))) return undefined;
    const [row] = await tx.update(printRuns).set(parsed.data)
      .where(and(eq(printRuns.orgId, orgId), eq(printRuns.id, id.data))).returning();
    // Only an explicit correction replaces the recorded material. Removing a
    // spool from inventory must leave the old print and its file revision intact.
    if (row && parsed.data.filamentId !== undefined) {
      await tx.execute(sql`UPDATE print_runs SET run_snapshot = coalesce(run_snapshot, '{}'::jsonb)
        || jsonb_build_object('material', (SELECT material FROM filaments
          WHERE org_id = ${orgId} AND id = ${row.filamentId}::uuid))
        WHERE org_id = ${orgId} AND id = ${row.id}`);
    }
    return row;
  });
  if (!updated) return c.json({ error: "Print run or filament not found." }, 404);
  await announceRunChange(orgId);
  return c.json(updated);
});

printHistoryRoutes.delete("/:id", async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, runWriteScopes, "any")) return c.json({ error: "Print write permission required." }, 403);
  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid print run ID." }, 400);
  const { orgId } = principal;
  const [deleted] = await withOrgTx(orgId, (tx) => tx.delete(printRuns)
    .where(and(eq(printRuns.orgId, orgId), eq(printRuns.id, id.data))).returning({ id: printRuns.id }));
  if (!deleted) return c.json({ error: "Print run not found." }, 404);
  await announceRunChange(orgId);
  return c.json(deleted);
});
