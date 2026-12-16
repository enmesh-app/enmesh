import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { hardwareItems } from "./hardware.js";
import { RecordMaterialsSchema, hasOutcome, spoolLabel, withHardware, countedPlan, OutcomeSchema, QueueBuildSchema, resolvePlan, type Output } from "@enmesh/shared";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import { buildAttempts as attempts, filaments, fileEntries, modelSetItems, namedBuilds, printBatches, printQueueItems as queue, withOrgTx } from "../db/index.js";
import { availableBytes, visibleFile } from "./file-visibility.js";

export const attemptRoutes = new Hono<{ Variables: AppVariables }>();
const ids = z.object({ id: z.uuid(), build: z.uuid() });
const group = (orgId: string, model: string, build: string) =>
  and(eq(attempts.orgId, orgId), eq(attempts.modelSetId, model), eq(attempts.buildId, build));

attemptRoutes.use("/:id/guide/:build/*", bodyLimit({ maxSize: 64000 }), async (c, next) => {
  const user = c.get("principal");
  if (!hasRequiredScopes(user, ["write", "prints:write"], "any") ||
      !hasRequiredScopes(user, ["write", "catalog:write"], "any")) {
    return c.json({ error: "This action needs build and queue access." }, 403);
  }
  return next();
});

attemptRoutes.post("/:id/guide/:build/queue", async c => {
  const params = ids.safeParse(c.req.param());
  const body = QueueBuildSchema.safeParse(await c.req.json().catch(() => null));
  if (!params.success || !body.success) return c.json({ error: "Review the plate and quantities." }, 400);
  const { orgId } = c.get("principal");
  const { id: modelSetId, build: buildId } = params.data;
  const { id, fileId, plate, copies, outputs, batchId, revision, duplicate } = body.data;
  const result = await withOrgTx(orgId, async tx => {
    const [build] = await tx.select().from(namedBuilds).where(and(eq(namedBuilds.orgId, orgId),
      eq(namedBuilds.modelSetId, modelSetId), eq(namedBuilds.id, buildId))).for("update");
    if (!build) return "missing";
    const scope = group(orgId, modelSetId, buildId);
    const [existing] = await tx.select().from(attempts).where(and(eq(attempts.orgId, orgId), eq(attempts.id, id)));
    if (existing) {
      const same = existing.buildId === buildId && existing.modelSetId === modelSetId && existing.fileId === fileId && existing.plate === plate && existing.copies === copies &&
        existing.outputs.length === outputs.length && outputs.every(output => existing.outputs.some(o =>
          o.part === output.part && o.quantity === output.quantity));
      return same ? existing : "stale";
    }
    if (build.revision !== revision) return "stale";
    const [file] = await tx.select({ id: fileEntries.id, filename: fileEntries.filename, format: fileEntries.format,
      path: fileEntries.innerPath, sha256: fileEntries.sha256 }).from(fileEntries)
      .innerJoin(modelSetItems, eq(modelSetItems.fileEntryId, fileEntries.id))
      .where(and(eq(modelSetItems.modelSetId, modelSetId), eq(fileEntries.orgId, orgId),
        eq(fileEntries.id, fileId), visibleFile(), availableBytes())).for("update", { of: fileEntries });
    if (!file) return "missing";
    if (batchId) {
      const [batch] = await tx.select().from(printBatches).where(and(eq(printBatches.orgId, orgId), eq(printBatches.id, batchId))).for("key share");
      if (!batch) return "missing";
    }
    const history = await tx.select().from(attempts).where(and(scope, inArray(attempts.status, ["done", "partial"])));
    const held = build.plan.requirements.some(r => r.kind === "hardware") ?
      (await hardwareItems(tx, orgId)).flatMap(item => item.requests.filter(r => r.modelSetId === modelSetId && r.buildId === buildId)) : [];
    const counted = countedPlan(withHardware(build.plan, held), history);
    const states = resolvePlan(counted, [file]);
    const selected: Output[] = [];
    for (const output of outputs) {
      const row = build.plan.requirements.find(r => r.id === output.part);
      const state = states.get(output.part);
      if (!row || row.kind !== "part" || row.status === "skip" || row.fileId !== fileId ||
          state?.applies !== "yes" || state.issues.length || output.quantity * copies > 10000) return "stale";
      selected.push({ ...output, name: row.name, revision: row.revision, variant: row.variant, digest: row.digest });
    }
    if (!duplicate) {
      const [pending] = await tx.select({ id: queue.id }).from(queue)
        .where(and(eq(queue.orgId, orgId), eq(queue.fileEntryId, fileId), inArray(queue.status, ["queued", "printing"]))).limit(1);
      if (pending) return "duplicate";
    }
    const [item] = await tx.insert(queue).values({ orgId, fileEntryId: fileId, batchId, quantity: copies,
      notes: [build.plan.name, plate, ...selected.map(o => o.name + " × " + o.quantity)].join(" · ").slice(0, 2000) }).returning();
    const [attempt] = await tx.insert(attempts).values({ orgId, modelSetId, buildId, id, fileId, copies, plate,
      queueId: item!.id, outputs: selected, status: "queued" }).returning();
    return attempt!;
  });
  if (result === "missing") return c.json({ error: "Build, file or batch unavailable." }, 404);
  if (result === "duplicate") return c.json({ error: "This file is already in the queue. Review the quantity." }, 409);
  if (result === "stale") return c.json({ error: "Review the selected parts, file and choices before you queue them." }, 409);
  return c.json(result);
});

attemptRoutes.post("/:id/guide/:build/outcome", async c => {
  const params = ids.safeParse(c.req.param());
  const body = OutcomeSchema.safeParse(await c.req.json().catch(() => null));
  if (!params.success || !body.success) return c.json({ error: "Invalid outcome." }, 400);
  const { orgId } = c.get("principal");
  const { id, build } = params.data;
  const { attemptId, status, usable = [] } = body.data;
  const where = and(group(orgId, id, build), eq(attempts.id, attemptId));
  const result = await withOrgTx(orgId, async tx => {
    const [ref] = await tx.select({ queueId: attempts.queueId }).from(attempts).where(where);
    if (!ref) return "missing";
    // Lock in the same order as the queue trigger.
    const queueWhere = and(eq(queue.orgId, orgId), eq(queue.id, ref.queueId));
    const [item] = await tx.select().from(queue).where(queueWhere).for("update");
    const [row] = await tx.select().from(attempts).where(where).for("update");
    if (!row || !["printing", "unknown"].includes(row.status)) return "stale";
    if (status === "partial") {
      if (usable.length !== row.outputs.length || !usable.some(u => u.quantity > 0) ||
        !row.outputs.every(o => (usable.find(u => u.part === o.part)?.quantity ?? Infinity) <= o.quantity * row.copies) ||
        !row.outputs.some(o => usable.find(u => u.part === o.part)?.quantity! < o.quantity * row.copies)) return "invalid";
    }
    if (row.status === "printing") {
      if (!item || item.status !== "printing" || item.dispatchState === "sending" || item.dispatchState === "unknown") return "stale";
      await tx.update(queue).set({ status: status === "done" ? "done" : "failed", completedCount: status === "done" ? row.copies : 0,
        dispatchVersion: sql`gen_random_uuid()`, dispatchState: null, dispatchPrinterId: null, dispatchPrinterName: null, dispatchAt: null
      }).where(queueWhere);
    }
    const [saved] = await tx.update(attempts).set({ status, usable: status === "partial" ? usable : [],
      updatedAt: sql`clock_timestamp()` }).where(where).returning();
    return saved!;
  });
  if (result === "missing") return c.json({ error: "Attempt unavailable." }, 404);
  if (result === "stale") return c.json({ error: "Review the latest queue status first." }, 409);
  if (result === "invalid") return c.json({ error: "Enter the usable quantity for each part." }, 400);
  return c.json(result);
});

attemptRoutes.post("/:id/guide/:build/materials", async c => {
  const params = ids.safeParse(c.req.param());
  const body = RecordMaterialsSchema.safeParse(await c.req.json().catch(() => null));
  if (!params.success || !body.success) return c.json({ error: "Review the spools, grams and prices." }, 400);
  const { orgId } = c.get("principal");
  const { id, build } = params.data;
  const { attemptId, spools, currency } = body.data;
  const where = and(group(orgId, id, build), eq(attempts.id, attemptId));
  const result = await withOrgTx(orgId, async tx => {
    const [row] = await tx.select().from(attempts).where(where).for("update");
    if (!row) return "missing";
    if (!hasOutcome(row)) return "pending";
    // A retry of the same request must still work after a spool disappears.
    if (row.materials) {
      const saved = row.materials;
      const same = saved.currency === currency && saved.spools.length === spools.length && spools.every((s, i) => {
        const old = saved.spools[i]!;
        return s.filamentId === old.filamentId && (s.filamentId !== null || s.name === old.name) &&
          s.grams === old.grams && s.pricePerKg === old.pricePerKg;
      });
      return same ? row : "conflict";
    }
    const ids = spools.flatMap(s => s.filamentId ? [s.filamentId] : []);
    const stock = ids.length ? await tx.select().from(filaments)
      .where(and(eq(filaments.orgId, orgId), inArray(filaments.id, ids))) : [];
    if (stock.length !== ids.length) return "missing";
    const names = new Map(stock.map(s => [s.id, spoolLabel(s)]));
    const materials = { currency, spools: spools.map(s => ({
      ...s, name: s.filamentId ? names.get(s.filamentId)! : s.name!,
    })) };
    // Keep the print timestamp and inventory balances intact.
    const [saved] = await tx.update(attempts).set({ materials }).where(where).returning();
    return saved!;
  });
  if (result === "missing") return c.json({ error: "Attempt or spool unavailable." }, 404);
  if (result === "pending") return c.json({ error: "Record the print outcome first." }, 409);
  if (result === "conflict") return c.json({ error: "This attempt already has a material record. Refresh the guide." }, 409);
  return c.json(result);
});
