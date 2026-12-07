import { ResolveDuplicateSchema } from "@enmesh/shared";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import {
  duplicateGroups,
  duplicateGroupItems,
  fileEntries,
  modelSetItems,
  modelSets,
  storageSources,
  withOrgTx,
} from "../db/index.js";
import { config } from "../config.js";
import { createStorageDriver, LocalStorageDriver } from "../storage/index.js";
import { visibleFile } from "./file-visibility.js";

export const resolutionRoutes = new Hono<{ Variables: AppVariables }>();
const uuid = z.string().uuid();

const requireWrite = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
    return c.json({ error: "Write permission required." }, 403);
  }
  return next();
});

async function overlapsLibrary(
  tx: Parameters<Parameters<typeof withOrgTx>[1]>[0],
  source: typeof storageSources.$inferSelect,
  relativePath: string,
) {
  if (source.kind !== "local_rw") return false;
  const driver = new LocalStorageDriver(
    String(source.configJson.rootPath ?? config.dataDir),
    source.kind,
  );
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('enmesh_read_only_storage'))`);
  const roots = await tx.execute<{ roots: string[] }>(
    sql`SELECT enmesh_read_only_roots(${config.dataDir}) AS roots`,
  );
  return driver.overlapsReadOnlyRoot(relativePath, roots.rows[0]!.roots);
}

// Commit the intended direction before moving bytes. A retry can complete either
// half of a move without overwriting another object or losing the original path.
async function finishMove(orgId: string, fileId: string) {
  return withOrgTx(orgId, async (tx) => {
    const [item] = await tx
      .select({ file: fileEntries, source: storageSources })
      .from(fileEntries)
      .innerJoin(
        storageSources,
        and(eq(storageSources.id, fileEntries.storageSourceId), eq(storageSources.orgId, orgId)),
      )
      .where(and(eq(fileEntries.id, fileId), eq(fileEntries.orgId, orgId)))
      .for("update");
    if (!item) return false;
    const { file, source } = item;
    if (file.trashState !== "trashing" && file.trashState !== "restoring") return true;
    if (source.kind === "local_ro" || file.parentArchiveId || file.innerPath) return false;
    if (await overlapsLibrary(tx, source, file.relativePath)) return false;
    const trashKey = `.enmesh-trash/${file.id}`;
    const restoring = file.trashState === "restoring";
    await createStorageDriver(source).moveRecoverably(
      restoring ? trashKey : file.relativePath,
      restoring ? file.relativePath : trashKey,
    );
    await tx
      .update(fileEntries)
      .set({ isHidden: !restoring, trashState: restoring ? null : "trashed" })
      .where(and(eq(fileEntries.id, file.id), eq(fileEntries.orgId, orgId)));
    return true;
  });
}

async function moveResponse(c: Context<{ Variables: AppVariables }>, fileId: string) {
  const { orgId } = c.get("principal");
  try {
    if (await finishMove(orgId, fileId)) return c.json({ ok: true });
  } catch (err) {
    console.warn("[duplicate-trash] move pending", {
      fileId,
      error: err instanceof Error ? err.name : "Unknown",
    });
  }
  return c.json(
    { error: "The move is pending. Check the storage and destination, then retry in Trash." },
    409,
  );
}

resolutionRoutes.get("/trash", async (c) => {
  const { orgId } = c.get("principal");
  const items = await withOrgTx(orgId, (tx) =>
    tx
      .select({
        fileId: fileEntries.id,
        filename: fileEntries.filename,
        path: fileEntries.relativePath,
        state: fileEntries.trashState,
      })
      .from(fileEntries)
      .where(and(eq(fileEntries.orgId, orgId), isNotNull(fileEntries.trashState)))
      .orderBy(fileEntries.relativePath, fileEntries.id),
  );
  return c.json({ items });
});

resolutionRoutes.post("/trash/:fileId/:operation", requireWrite, async (c) => {
  const { fileId, operation } = c.req.param();
  if (!uuid.safeParse(fileId).success || !["restore", "retry"].includes(operation)) {
    return c.json({ error: "Invalid trash request." }, 400);
  }
  const { orgId } = c.get("principal");
  const ready = await withOrgTx(orgId, async (tx) => {
    const where = and(eq(fileEntries.id, fileId), eq(fileEntries.orgId, orgId));
    const [file] = await tx
      .select({ state: fileEntries.trashState })
      .from(fileEntries)
      .where(where)
      .for("update");
    if (!file?.state || (operation === "restore" && file.state === "trashing")) return false;
    if (file.state === "trashed" && operation === "restore") {
      await tx.update(fileEntries).set({ trashState: "restoring" }).where(where);
    }
    return true;
  });
  if (!ready) return c.json({ error: "This file is unavailable for that operation." }, 409);
  return moveResponse(c, fileId);
});

resolutionRoutes.post("/:id/resolve", requireWrite, async (c) => {
  const parsed = ResolveDuplicateSchema.safeParse(await c.req.json().catch(() => null));
  const id = c.req.param("id");
  if (!uuid.safeParse(id).success || !parsed.success)
    return c.json({ error: "Invalid duplicate resolution." }, 400);
  const { orgId } = c.get("principal");
  const input = parsed.data;
  const result = await withOrgTx(orgId, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`enmesh_dedup_scan:${orgId}`}))`);
    const where = and(eq(duplicateGroups.orgId, orgId), eq(duplicateGroups.id, id));
    const [group] = await tx.select().from(duplicateGroups).where(where).for("update");
    if (!group) return { error: "Duplicate group not found.", status: 404 } as const;
    if (!["open", "auto_grouped"].includes(group.resolutionStatus)) {
      return { error: "Someone already resolved this group.", status: 409 } as const;
    }
    const members = await tx
      .select({
        id: fileEntries.id,
        source: storageSources,
        relativePath: fileEntries.relativePath,
        parent: fileEntries.parentArchiveId,
        inner: fileEntries.innerPath,
      })
      .from(duplicateGroupItems)
      .innerJoin(fileEntries, eq(fileEntries.id, duplicateGroupItems.fileEntryId))
      .innerJoin(
        storageSources,
        and(eq(storageSources.id, fileEntries.storageSourceId), eq(storageSources.orgId, orgId)),
      )
      .where(and(eq(duplicateGroupItems.groupId, id), eq(fileEntries.orgId, orgId), visibleFile()))
      .orderBy(sql`${fileEntries.parentArchiveId} IS NOT NULL`, fileEntries.id)
      .for("update", { of: fileEntries });
    if (members.length < 2)
      return { error: "This group no longer has two visible files.", status: 409 } as const;
    let finalize = true;
    if (input.action === "merge" || input.action === "keep_both") {
      const reviewed = new Set(input.memberIds);
      if (
        reviewed.size !== input.memberIds.length ||
        reviewed.size !== members.length ||
        !members.every((m) => reviewed.has(m.id))
      ) {
        return { error: "Group membership changed. Reload the review.", status: 409 } as const;
      }
      if (input.action === "merge") {
        const [set] = await tx
          .insert(modelSets)
          .values({ orgId, name: input.name })
          .returning({ id: modelSets.id });
        await tx.insert(modelSetItems).values(
          input.memberIds.map((fileEntryId, sortOrder) => ({
            modelSetId: set!.id,
            fileEntryId,
            sortOrder,
          })),
        );
      }
    } else {
      const file = members.find((m) => m.id === input.fileId);
      if (!file) return { error: "Select a visible file in this group.", status: 400 } as const;
      if (
        input.action === "trash" &&
        (file.source.kind === "local_ro" ||
          (await overlapsLibrary(tx, file.source, file.relativePath)))
      ) {
        return {
          error: "Read-only files cannot move to Trash. Use Virtual Hide.",
          status: 403,
        } as const;
      }
      if (input.action === "trash" && (file.parent || file.inner)) {
        return {
          error: "Archive members share one source file. Use Virtual Hide.",
          status: 409,
        } as const;
      }
      await tx
        .update(fileEntries)
        .set({ isHidden: true, trashState: input.action === "trash" ? "trashing" : null })
        .where(and(eq(fileEntries.id, file.id), eq(fileEntries.orgId, orgId)));
      finalize = members.length === 2;
    }
    if (finalize) await tx.update(duplicateGroups).set({ resolutionStatus: input.action }).where(where);
    return { status: 200 } as const;
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  if (input.action === "trash") return moveResponse(c, input.fileId);
  return c.json({ ok: true });
});
