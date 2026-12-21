import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import {
  CreatePrintQueueItemSchema, DISPATCH_RECOVERY_MS, FilamentSchema, PlateFilamentInputSchema, PlateFilamentSlotSchema,
  PRINT_QUEUE_TRANSITIONS, PrintBatchSchema, PrintQueueStatusSchema,
  MoveSpoolSchema, UpdateFilamentSchema, UpdatePrintQueueItemSchema,
} from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import {
  buildAttempts, fileEntries, filaments, modelSets, plateFilaments, platePlans, printBatches, printQueueItems,
  withOrgTx, workspacePrinters,
} from "../db/index.js";
import { dispatchDigest, clearDispatch } from "./dispatch.js";
import { printTargetsExist } from "./print-history.js";
import { queueBuild } from "./workshop-monitor.js";
import { editStock, moveSpool, stockRows } from "./filament-stock.js";
import { getReservations } from "./reservations.js";

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
const uuid = z.string().uuid();
export const workshopRoutes = new Hono<{ Variables: AppVariables }>();

const requireWorkshopAccess = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  if (["GET", "HEAD"].includes(c.req.method) ||
    hasRequiredScopes(c.get("principal"), ["write", "prints:write"], "any")) {
    return next();
  }
  return c.json({ error: "Print write permission required." }, 403);
});
for (const path of ["/print-queue/*", "/print-batches/*", "/filaments/*", "/plate-filaments/*"]) {
  workshopRoutes.use(path, requireAuth, requireWorkshopAccess);
}

async function batchExists(tx: OrgTx, orgId: string, batchId?: string | null) {
  if (!batchId) return true;
  const [row] = await tx.select({ id: printBatches.id }).from(printBatches)
    .where(and(eq(printBatches.id, batchId), eq(printBatches.orgId, orgId))).for("key share");
  return Boolean(row);
}

async function listQueue(orgId: string, batchId?: string) {
  const rows = await withOrgTx(orgId, (tx) => tx.select({
    item: printQueueItems,
    build: queueBuild(printQueueItems),
    partial: sql<string | null>`(SELECT string_agg((part->>'name') || ' × ' || (good->>'quantity'), ', ')
      FROM ${buildAttempts} a, jsonb_array_elements(a.outputs) part, jsonb_array_elements(a.usable) good
      WHERE a.org_id = ${printQueueItems.orgId} AND a.queue_id = ${printQueueItems.id} AND a.status = 'partial'
      AND part->>'part' = good->>'part'
      AND NOT EXISTS (SELECT FROM ${buildAttempts} b WHERE b.org_id = a.org_id AND b.queue_id = a.queue_id AND b.number > a.number))`,
    batchName: printBatches.name,
    filename: fileEntries.filename,
    candidate: {
      filename: fileEntries.filename, category: fileEntries.category, sizeBytes: fileEntries.sizeBytes,
      sha256: fileEntries.sha256, parentArchiveId: fileEntries.parentArchiveId,
      innerPath: fileEntries.innerPath, trashState: fileEntries.trashState, nasSeenIn: fileEntries.nasSeenIn,
    },
    modelName: modelSets.name,
    filamentName: filaments.colorName,
    filamentColor: filaments.colorHex,
    filamentMaterial: filaments.material,
  }).from(printQueueItems)
    .leftJoin(printBatches, and(eq(printBatches.orgId, orgId), eq(printBatches.id, printQueueItems.batchId)))
    .leftJoin(fileEntries, and(eq(fileEntries.orgId, orgId), eq(fileEntries.id, printQueueItems.fileEntryId)))
    .leftJoin(modelSets, and(eq(modelSets.orgId, orgId), eq(modelSets.id, printQueueItems.modelSetId)))
    .leftJoin(filaments, and(eq(filaments.orgId, orgId), eq(filaments.id, printQueueItems.filamentId)))
    .where(and(
      eq(printQueueItems.orgId, orgId),
      batchId === "none" ? isNull(printQueueItems.batchId) : batchId ? eq(printQueueItems.batchId, batchId) : undefined,
    )).orderBy(asc(printQueueItems.createdAt), asc(printQueueItems.id)));
  return rows.map(({ item, candidate, build, ...labels }) => ({
    ...item, ...labels, build: build ?? undefined, dispatchSha256: candidate && !candidate.nasSeenIn ? dispatchDigest(candidate) : null,
    dispatchRecoverable: item.dispatchState === "unknown" || (item.dispatchState === "sending" &&
      item.dispatchAt !== null && item.dispatchAt.getTime() < Date.now() - DISPATCH_RECOVERY_MS),
  }));
}

workshopRoutes.get("/print-queue", async (c) => {
  const { orgId } = c.get("principal");
  return c.json({ items: await listQueue(orgId) });
});

function csvCell(value: string | number | null) {
  let text = String(value ?? "");
  if (typeof value === "string" && /^(?:\s*[=+@-]|[\t\r\n])/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

workshopRoutes.get("/print-queue/checklist.csv", async (c) => {
  const { orgId } = c.get("principal");
  const filter = z.union([uuid, z.literal("none")]).optional().safeParse(c.req.query("batch"));
  if (!filter.success) return c.json({ error: "Invalid batch filter." }, 400);
  const items = await listQueue(orgId, filter.data);
  const rows = [
    ["Model", "Batch", "Status", "Quantity", "Completed", "Filament", "Notes"],
    ...items.map(item => [
      item.modelName ?? item.filename ?? "Deleted model", item.batchName ?? "Unbatched",
      item.status, item.quantity, item.completedCount,
      [item.filamentMaterial, item.filamentName].filter(Boolean).join(" "), item.notes,
    ]),
  ];
  const csv = rows.map(row => row.map(csvCell).join(",")).join("\r\n");
  return c.body(`\uFEFF${csv}\r\n`, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="print-checklist.csv"',
    "Cache-Control": "private, no-store",
  });
});

workshopRoutes.post("/print-queue", async (c) => {
  const { orgId } = c.get("principal");
  const parsed = CreatePrintQueueItemSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Choose one model and enter a valid quantity." }, 400);
  const input = parsed.data;
  const item = await withOrgTx(orgId, async (tx) => {
    if (!(await batchExists(tx, orgId, input.batchId)) ||
      !(await printTargetsExist(tx, orgId, input))) return undefined;
    const [row] = await tx.insert(printQueueItems).values({ ...input, orgId }).returning();
    return row;
  });
  return item ? c.json(item, 201) : c.json({ error: "Model, batch, or filament not found." }, 404);
});

workshopRoutes.patch("/print-queue/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = uuid.safeParse(c.req.param("id"));
  const parsed = UpdatePrintQueueItemSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !parsed.success) return c.json({ error: "Invalid queue update." }, 400);
  const { expectedStatus, ...input } = parsed.data;
  const where = and(eq(printQueueItems.orgId, orgId), eq(printQueueItems.id, id.data));
  const result = await withOrgTx(orgId, async (tx) => {
    if (!(await batchExists(tx, orgId, input.batchId)) ||
      !(await printTargetsExist(tx, orgId, input))) {
      return { message: "Batch or filament not found.", status: 404 } as const;
    }
    // Take the same board lock as a plate edit before looking up its assignments.
    // Lock printers before the queue row, as dispatch does.
    let paused = false;
    if (input.status === "printing") {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${orgId}, 225))`);
      const machines = await tx.select({ paused: workspacePrinters.servicePaused }).from(workspacePrinters)
        .innerJoin(platePlans, and(eq(platePlans.orgId, orgId), eq(platePlans.queueId, id.data),
          sql`${platePlans.plan}->>'printerId' = ${workspacePrinters.id}::text`))
        .where(eq(workspacePrinters.orgId, orgId)).orderBy(workspacePrinters.id).for("share", { of: workspacePrinters });
      paused = machines.some(p => p.paused);
    }
    const [item] = await tx.select().from(printQueueItems).where(where).for("update");
    if (!item) return { message: "Queue item not found.", status: 404 } as const;
    if (paused && item.status !== "printing") {
      return { message: "New assignments are paused for maintenance.", status: 409 } as const;
    }
    if (item.dispatchState === "sending" || item.dispatchState === "unknown") {
      return { message: "Resolve the printer request before editing this item.", status: 409 } as const;
    }
    const current = PrintQueueStatusSchema.safeParse(item.status);
    if (!current.success) return { message: "This item has an unsupported status.", status: 409 } as const;
    if (expectedStatus && current.data !== expectedStatus) {
      return { message: "This item changed. Refresh the queue and try again.", status: 409 } as const;
    }
    const status = input.status ?? current.data;
    if (status !== current.data && !PRINT_QUEUE_TRANSITIONS[current.data].includes(status)) {
      return { message: "This move is unavailable. Start or requeue the item first.", status: 409 } as const;
    }
    const quantity = input.quantity ?? item.quantity;
    const [linked] = await tx.select({ id: buildAttempts.id }).from(buildAttempts)
      .where(and(eq(buildAttempts.orgId, orgId), eq(buildAttempts.queueId, item.id))).limit(1);
    if (linked && (quantity !== item.quantity || (input.completedCount !== undefined && input.completedCount !== item.completedCount))) {
      return { message: "Record usable parts in the build guide. Queue extra copies separately.", status: 409 } as const;
    }
    let completedCount = input.completedCount ?? item.completedCount;
    if (status === "done") completedCount = quantity;
    if (status === "queued" && current.data === "done") completedCount = 0;
    if (completedCount > quantity) {
      return { message: "Completed units cannot exceed the quantity.", status: 400 } as const;
    }
    const [updated] = await tx.update(printQueueItems)
      .set({ ...input, status, quantity, completedCount, dispatchVersion: randomUUID(),
        ...(status !== "printing" ? clearDispatch : {}) }).where(where).returning();
    return { item: updated } as const;
  });
  return "message" in result ? c.json({ error: result.message }, result.status) : c.json(result.item);
});

workshopRoutes.delete("/print-queue/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = uuid.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid queue item ID." }, 400);
  const [row] = await withOrgTx(orgId, (tx) => tx.delete(printQueueItems)
    .where(and(eq(printQueueItems.orgId, orgId), eq(printQueueItems.id, id.data),
      or(isNull(printQueueItems.dispatchState), eq(printQueueItems.dispatchState, "started")))).returning({ id: printQueueItems.id }));
  return row ? c.json(row) : c.json({ error: "Queue item not found." }, 404);
});

workshopRoutes.get("/print-batches", async (c) => {
  const { orgId } = c.get("principal");
  const items = await withOrgTx(orgId, (tx) => tx.select().from(printBatches)
    .where(eq(printBatches.orgId, orgId)).orderBy(asc(printBatches.name), asc(printBatches.id)));
  return c.json({ items });
});

workshopRoutes.post("/print-batches", async (c) => {
  const { orgId } = c.get("principal");
  const parsed = PrintBatchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Enter a batch name." }, 400);
  const [batch] = await withOrgTx(orgId, (tx) =>
    tx.insert(printBatches).values({ ...parsed.data, orgId }).onConflictDoNothing().returning());
  return batch ? c.json(batch, 201) : c.json({ error: "That batch name already exists." }, 409);
});

workshopRoutes.patch("/print-batches/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = uuid.safeParse(c.req.param("id"));
  const parsed = PrintBatchSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !parsed.success) return c.json({ error: "Invalid batch update." }, 400);
  try {
    const [batch] = await withOrgTx(orgId, (tx) => tx.update(printBatches).set(parsed.data)
      .where(and(eq(printBatches.orgId, orgId), eq(printBatches.id, id.data))).returning());
    return batch ? c.json(batch) : c.json({ error: "Batch not found." }, 404);
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "23505") {
      return c.json({ error: "That batch name already exists." }, 409);
    }
    throw error;
  }
});

workshopRoutes.delete("/print-batches/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = uuid.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid batch ID." }, 400);
  const [row] = await withOrgTx(orgId, (tx) => tx.delete(printBatches)
    .where(and(eq(printBatches.orgId, orgId), eq(printBatches.id, id.data))).returning({ id: printBatches.id }));
  return row ? c.json(row) : c.json({ error: "Batch not found." }, 404);
});

workshopRoutes.get("/filaments", async (c) => {
  const { orgId } = c.get("principal");
  const items = await withOrgTx(orgId, async tx => {
    const rows = await stockRows(tx, orgId);
    const reserved = await getReservations(tx, orgId);
    return rows.map(r => ({ ...r, reservations: reserved.get(r.id) ?? [] }));
  });
  return c.json({ items });
});

workshopRoutes.post("/filaments", async (c) => {
  const { orgId } = c.get("principal");
  const parsed = FilamentSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Enter a valid material, brand, color, and weight." }, 400);
  const [row] = await withOrgTx(orgId, (tx) => tx.insert(filaments).values({ ...parsed.data, orgId }).returning());
  return c.json(row, 201);
});

workshopRoutes.patch("/filaments/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = uuid.safeParse(c.req.param("id"));
  const parsed = UpdateFilamentSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !parsed.success) return c.json({ error: "Invalid filament update." }, 400);
  const result = await withOrgTx(orgId, tx => editStock(tx, orgId, id.data, parsed.data));
  if (result === "missing") return c.json({ error: "No editable filament found." }, 404);
  if (result === "changed") return c.json({ error: "Stock changed. Refresh and check the new weight." }, 409);
  if (result === "loaded") return c.json({ error: "Move this spool off the printer first." }, 409);
  if (result === "tare") return c.json({ error: "Check the total weight and the empty container weight." }, 400);
  return c.json(result);
});

workshopRoutes.post("/filaments/:id/move", async c => {
  const { orgId } = c.get("principal");
  const id = uuid.safeParse(c.req.param("id"));
  const input = MoveSpoolSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !input.success) return c.json({ error: "Check the spool and target slot." }, 400);
  const moved = await withOrgTx(orgId, tx => moveSpool(tx, orgId, id.data, input.data));
  return moved ? c.json({ id: id.data }) : c.json({ error: "Check the printer and refresh both spool locations." }, 409);
});

workshopRoutes.delete("/filaments/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = uuid.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid filament ID." }, 400);
  const [row] = await withOrgTx(orgId, (tx) => tx.delete(filaments)
    .where(and(eq(filaments.orgId, orgId), eq(filaments.id, id.data))).returning({ id: filaments.id }));
  return row ? c.json(row) : c.json({ error: "Filament not found." }, 404);
});

workshopRoutes.get("/plate-filaments/:fileEntryId", async (c) => {
  const { orgId } = c.get("principal");
  const id = uuid.safeParse(c.req.param("fileEntryId"));
  if (!id.success) return c.json({ error: "Invalid file ID." }, 400);
  const items = await withOrgTx(orgId, (tx) => tx.select().from(plateFilaments)
    .where(and(eq(plateFilaments.orgId, orgId), eq(plateFilaments.fileEntryId, id.data))));
  return c.json({ items });
});

workshopRoutes.put("/plate-filaments/:fileEntryId/:plateIndex/:slotIndex", async (c) => {
  const { orgId } = c.get("principal");
  const slot = PlateFilamentSlotSchema.safeParse(c.req.param());
  const input = PlateFilamentInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!slot.success || !input.success) return c.json({ error: "Invalid filament assignment." }, 400);
  const { fileEntryId, plateIndex, slotIndex } = slot.data;
  const { filamentId } = input.data;
  const updated = await withOrgTx(orgId, async (tx) => {
    if (!(await printTargetsExist(tx, orgId, { filamentId }))) return false;
    const [file] = await tx.select({ metadata: fileEntries.extractedMetaJson }).from(fileEntries)
      .where(and(eq(fileEntries.id, fileEntryId), eq(fileEntries.orgId, orgId))).for("key share");
    const plate = file?.metadata.plates?.find((entry) => entry.index === plateIndex);
    if (!plate?.filamentColors?.[slotIndex]) return false;
    if (filamentId) {
      await tx.insert(plateFilaments).values({ orgId, fileEntryId, plateIndex, slotIndex, filamentId })
        .onConflictDoUpdate({
          target: [plateFilaments.orgId, plateFilaments.fileEntryId, plateFilaments.plateIndex, plateFilaments.slotIndex],
          set: { filamentId },
        });
    } else {
      await tx.delete(plateFilaments).where(and(
        eq(plateFilaments.orgId, orgId), eq(plateFilaments.fileEntryId, fileEntryId),
        eq(plateFilaments.plateIndex, plateIndex), eq(plateFilaments.slotIndex, slotIndex),
      ));
    }
    return true;
  });
  return updated ? c.json({ ...slot.data, filamentId }) : c.json({ error: "Plate, slot, or filament not found." }, 404);
});
