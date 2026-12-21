import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, asc, desc, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  ChangeOrderSchema, PresetSchema, SavePlateSchema, inventoryKinds, isGcodeFile, isSliceSource, plateChoices, plateEvidence, layoutMatch,
  materialReadiness,
  type PlateBoard, type PlateEvidence, type PlatePlan, type PlateRecord, type PlateSetup, type PlateSuccess,
} from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import {
  fileEntries as files, filaments, modelSetItems, modelSets, platePlans as plans, platePresets as presets,
  printerJobs as jobs, printQueueItems as queue, withOrgTx, workspacePrinters as printers,
} from "../db/index.js";
import { availableBytes } from "./file-visibility.js";
import { stockRows } from "./filament-stock.js";
import { getReservations } from "./reservations.js";

type Tx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
type Candidate = { plan: PlatePlan; queueId: string; evidence: PlateEvidence | null };
export const plateRoutes = new Hono<{ Variables: AppVariables }>();
plateRoutes.use("*", requireAuth, bodyLimit({ maxSize: 384_000 }), async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  const user = c.get("principal");
  if (user.authMethod === "api_key" && !hasRequiredScopes(user, ["read", "write"], "any")) {
    return c.json({ error: "Workspace read permission required." }, 403);
  }
  if (!["GET", "HEAD"].includes(c.req.method)) {
    if (!hasRequiredScopes(user, ["write", "prints:write"], "any")) return c.json({ error: "Print write permission required." }, 403);
    if (c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return c.json({ error: "Send changes as JSON." }, 415);
    }
  }
  await next();
});

// Compare only the assigned machine and spools. A rename or a change to an
// unrelated printer must not invalidate every plate in a large workshop.
export async function inspectPlateInputs(tx: Tx, orgId: string, rows: Candidate[], reviewingResult = false) {
  const ids = [...new Set(rows.flatMap(r => [r.plan.sourceId, r.plan.sliceId].filter((id): id is string => !!id)))];
  const sources = await tx.select({
    id: files.id, sha256: files.sha256, filename: files.filename, category: files.category, format: files.format,
    plateCount: files.plateCount, extractedMetaJson: files.extractedMetaJson,
  }).from(files).where(and(eq(files.orgId, orgId), inArray(files.id, ids), availableBytes()));
  const byId = new Map(sources.map(f => [f.id, f]));
  const queueIds = rows.flatMap(r => r.plan.prerequisite ? [r.queueId, r.plan.prerequisite] : [r.queueId]);
  const items = await tx.select({ id: queue.id, fileEntryId: queue.fileEntryId, quantity: queue.quantity, completed: queue.completedCount,
    modelSetId: queue.modelSetId, filamentId: queue.filamentId }).from(queue)
    .where(and(eq(queue.orgId, orgId), inArray(queue.id, [...new Set(queueIds)])));
  const byQueue = new Map(items.map(q => [q.id, q]));
  const sets = items.flatMap(q => q.modelSetId ? [q.modelSetId] : []);
  const members = sets.length ? await tx.select({ file: modelSetItems.fileEntryId, set: modelSetItems.modelSetId })
    .from(modelSetItems).innerJoin(modelSets, and(eq(modelSets.id, modelSetItems.modelSetId), eq(modelSets.orgId, orgId)))
    .where(and(inArray(modelSetItems.modelSetId, sets), inArray(modelSetItems.fileEntryId, ids))) : [];
  const pairs = new Set(members.map(m => m.set + m.file));
  const machines = await tx.select({ id: printers.id, profile: printers.workshop, paused: printers.servicePaused }).from(printers)
    .where(and(eq(printers.orgId, orgId), eq(printers.disconnected, false), notInArray(printers.kind, [...inventoryKinds]),
      inArray(printers.id, rows.flatMap(r => r.plan.printerId ? [r.plan.printerId] : []))));
  const reservations = await getReservations(tx, orgId);
  const stock = (await stockRows(tx, orgId)).map(s => ({ ...s, reservations: reservations.get(s.id) ?? [] }));
  return ({ queueId, plan, evidence }: Candidate) => {
    const reasons: string[] = [];
    const source = byId.get(plan.sourceId);
    const item = byQueue.get(queueId);
    const slice = plan.sliceId ? byId.get(plan.sliceId) : null;
    if (!source || !item || !(item.fileEntryId === source.id || (item.modelSetId && pairs.has(item.modelSetId + source.id))) ||
      !(isGcodeFile(source) || isSliceSource(source))) reasons.push("Source unavailable for this queue item.");
    else if (source.sha256 !== plan.sourceSha256) reasons.push("Source version changed.");
    else if (!plateChoices(source).some(p => p.index === plan.plateIndex)) reasons.push("Plate unavailable.");
    if (plan.sliceId && (!slice || !isGcodeFile(slice) || slice.sha256 !== plan.sliceSha256)) reasons.push("Slice missing or changed.");
    const sliceCount = slice?.extractedMetaJson.gcode?.plates.length ?? 0;
    if (evidence && (!sliceCount || slice?.extractedMetaJson.gcode?.sha256 !== plan.sliceSha256)) {
      reasons.push("Wait for Hub to index the returned G-code.");
    } else if (evidence && (plan.slicePlate === null ? sliceCount > 1 : plan.slicePlate >= sliceCount)) {
      reasons.push("Choose the matching plate in the returned slice.");
    }
    if (plan.prerequisite && (!byQueue.has(plan.prerequisite) || plan.prerequisite === queueId)) reasons.push("Choose another prerequisite.");
    const current = item && plateEvidence(plan, item, machines, stock);
    if (current) {
      const effective = !plan.slots.length && item.filamentId ? { ...plan,
        slots: [{ slot: 0, filamentId: item.filamentId, grams: plan.grams }] } : plan;
      const checks = materialReadiness(effective, stock, queueId, Math.max(1, item.quantity - item.completed));
      // Keep manual confirmation available when the workshop has no slot or scale data.
      if (evidence) for (const check of checks) {
        if (check.status === "short" || check.status === "stale") reasons.push(`Slot ${check.slot + 1}: ${check.detail}`);
      }
      if (!plan.slots.length && item.filamentId) {
        const fallback = current.spools[0];
        if (!fallback || fallback.spoolmanMissing) reasons.push("Queue spool is unavailable.");
        else if (evidence && !isDeepStrictEqual(fallback, evidence.spools[0])) reasons.push("Queue spool changed.");
      }
      if (plan.printerId && !current.profile) reasons.push("Printer unavailable.");
      if (["repair", "off", "stored"].includes(current.profile?.mode ?? "")) reasons.push("Choose an available printer.");
      for (const slot of plan.slots) {
        const spool = current.spools.find(s => s.id === slot.filamentId);
        if (!spool || spool.spoolmanMissing) reasons.push(`Spool missing from slot ${slot.slot + 1}.`);
        else if (evidence && !isDeepStrictEqual(spool, evidence.spools.find(s => s.id === spool.id))) {
          reasons.push(`Stock changed for slot ${slot.slot + 1}.`);
        }
      }
      if (evidence) {
        if (current.quantity !== evidence.quantity) reasons.push("Quantity changed.");
        if (current.filamentId !== evidence.filamentId) reasons.push("Queue spool changed.");
        for (const key of ["nozzle", "hotend", "firmware", "material", "bed", "formats", "printerProfile", "mode", "enclosure"] as const) {
          if (!isDeepStrictEqual(current.profile?.[key], evidence.profile?.[key])) {
            reasons.push(`Printer ${key === "printerProfile" ? "profile" : key} changed.`);
          }
        }
      }
    }
    const plateName = source && plateChoices(source).find(p => p.index === plan.plateIndex)?.name;
    // A service pause blocks a new assignment without invalidating the
    // evidence needed to review a print that has already finished.
    const reviewed = !!evidence && !reasons.length;
    if (!reviewingResult && machines.some(p => p.id === plan.printerId && p.paused)) {
      reasons.push("New assignments are paused for maintenance.");
    }
    return { current, reasons, reviewed, filename: source?.filename ?? null, plateName: plateName ?? "Unknown plate" };
  };
}

plateRoutes.get("/", async c => {
  const { orgId } = c.get("principal");
  const board = await withOrgTx(orgId, async tx => {
    const rows = await tx.select().from(plans).where(eq(plans.orgId, orgId)).orderBy(plans.position, plans.id);
    const saved = await tx.select({ name: presets.name, setup: presets.setup }).from(presets)
      .where(eq(presets.orgId, orgId)).orderBy(presets.name);
    if (!rows.length) return { items: [], presets: saved };
    const check = await inspectPlateInputs(tx, orgId, rows);
    const items: PlateRecord[] = rows.map(row => {
      const { reasons, reviewed, filename, plateName } = check(row);
      const { id, version, queueId, plan } = row;
      return { id, version, queueId, plan, filename, plateName, reasons, reviewed };
    });
    return { items, presets: saved };
  });
  return c.json<PlateBoard>(board);
});

// Serialize board edits per workspace, including the first insert into an
// empty board. Version checks still reject an outdated editor or move.
async function lockBoard(tx: Tx, orgId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${orgId}, 225))`);
  return tx.select().from(plans).where(eq(plans.orgId, orgId)).orderBy(plans.position, plans.id);
}

function cyclic(rows: { queueId: string; plan: PlatePlan }[], start: string, dependency: string | null) {
  const seen = new Set<string>();
  const todo = dependency ? [dependency] : [];
  while (todo.length) {
    const id = todo.pop()!;
    if (id === start) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const row of rows) if (row.queueId === id && row.plan.prerequisite) todo.push(row.plan.prerequisite);
  }
  return false;
}

plateRoutes.put("/", async c => {
  const { orgId } = c.get("principal");
  const input = SavePlateSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Check the plate settings and start window." }, 400);
  const { queueId, version, plan, review } = input.data;
  const result = await withOrgTx(orgId, async tx => {
    const rows = await lockBoard(tx, orgId);
    const existing = rows.find(row => row.queueId === queueId && row.sourceId === plan.sourceId && row.plateIndex === plan.plateIndex);
    if ((existing?.version ?? null) !== version) return "This plan changed. Reopen the current plate.";
    if (plan.printerId) {
      await tx.select({ id: printers.id }).from(printers)
        .where(and(eq(printers.orgId, orgId), eq(printers.id, plan.printerId))).for("share");
    }
    const [item] = await tx.select({ id: queue.id }).from(queue)
      .where(and(eq(queue.orgId, orgId), eq(queue.id, queueId))).for("key share");
    if (!item) return "Queue item unavailable.";
    if (cyclic(rows, queueId, plan.prerequisite)) return "Choose a prerequisite that does not depend on this item.";
    const candidate = { queueId, plan, evidence: review };
    const check = await inspectPlateInputs(tx, orgId, [candidate]);
    const { reasons, current } = check(candidate);
    if (reasons.length) return reasons.join(" ");
    if (review && (!plan.printerId || !plan.sourceSha256 || !plan.sliceId || !plan.sliceSha256)) {
      return "Choose a printer and wait for both files to finish indexing before review.";
    }
    if (review && plan.layout && !isDeepStrictEqual(input.data.layoutMatch, layoutMatch(plan))) {
      return "Check that the returned G-code matches this edited layout and plate.";
    }
    if (review && !isDeepStrictEqual(current, review)) return "The setup changed. Refresh and check it again.";
    const data = { plan, evidence: review, version: randomUUID() };
    if (existing) {
      await tx.update(plans).set(data).where(and(eq(plans.id, existing.id), eq(plans.orgId, orgId)));
    } else {
      await tx.insert(plans).values({ ...data, orgId, queueId, sourceId: plan.sourceId, plateIndex: plan.plateIndex,
        position: (rows.at(-1)?.position ?? 0) + 1 });
    }
    return null;
  });
  return result ? c.json({ error: result }, 409) : c.json({ saved: true });
});

plateRoutes.post("/order", async c => {
  const { orgId } = c.get("principal");
  const input = ChangeOrderSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Choose a plate and action." }, 400);
  const { id, version, action } = input.data;
  const ok = await withOrgTx(orgId, async tx => {
    const rows = await lockBoard(tx, orgId);
    const index = rows.findIndex(row => row.id === id && row.version === version);
    const row = rows[index];
    if (!row) return false;
    const match = (key: string) => and(eq(plans.orgId, orgId), eq(plans.id, key));
    if (action === "delete") await tx.delete(plans).where(match(id));
    else if (action === "hold" || action === "resume") {
      await tx.update(plans).set({ plan: { ...row.plan, hold: action === "hold" }, version: randomUUID() }).where(match(id));
    } else {
      const other = rows[index + (action === "up" ? -1 : 1)];
      if (!other) return false;
      await tx.update(plans).set({ position: other.position, version: randomUUID() }).where(match(id));
      await tx.update(plans).set({ position: row.position, version: randomUUID() }).where(match(other.id));
    }
    return true;
  });
  return ok ? c.json({ saved: true }) : c.json({ error: "Order changed. Refresh the timeline." }, 409);
});

async function validPreset(tx: Tx, orgId: string, setup: PlateSetup) {
  if (setup.printerId) {
    const [printer] = await tx.select({ id: printers.id }).from(printers).where(and(eq(printers.orgId, orgId),
      eq(printers.id, setup.printerId), notInArray(printers.kind, [...inventoryKinds])));
    if (!printer) return false;
  }
  const ids = [...new Set(setup.slots.map(s => s.filamentId))];
  if (!ids.length) return true;
  const matched = await tx.select({ id: filaments.id }).from(filaments).where(and(eq(filaments.orgId, orgId), inArray(filaments.id, ids)));
  return ids.length === matched.length;
}

plateRoutes.put("/presets", async c => {
  const { orgId } = c.get("principal");
  const input = PresetSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Check the preset name and settings." }, 400);
  const { name, setup } = input.data;
  const saved = await withOrgTx(orgId, async tx => {
    if (!setup) await tx.delete(presets).where(and(eq(presets.orgId, orgId), eq(presets.name, name)));
    else {
      if (!await validPreset(tx, orgId, setup)) return false;
      await tx.insert(presets).values({ orgId, name, setup })
        .onConflictDoUpdate({ target: [presets.orgId, presets.name], set: { setup } });
    }
    return true;
  });
  return saved ? c.json({ saved }) : c.json({ error: "Check the printer and spool choices." }, 409);
});

plateRoutes.get("/last/:sourceId/:index", async c => {
  const { orgId } = c.get("principal");
  const params = z.object({ sourceId: z.uuid(), index: z.coerce.number().int().nonnegative() }).safeParse(c.req.param());
  if (!params.success) return c.json({ error: "Check the file and plate." }, 400);
  const { sourceId, index } = params.data;
  const last = await withOrgTx(orgId, async tx => {
    const [source] = await tx.select({ plateCount: files.plateCount, extractedMetaJson: files.extractedMetaJson })
      .from(files).where(and(eq(files.orgId, orgId), eq(files.id, sourceId), availableBytes()));
    if (!source) return null;
    const choices = plateChoices(source);
    // Older confirmations only identify the file. Do not guess the plate on a multi-plate project.
    const [job] = await tx.select({ printerId: jobs.printerId, setup: jobs.setup, plan: jobs.confirmedPlan,
      ended: jobs.endedAt, seen: jobs.lastSeenAt }).from(jobs)
      .leftJoin(queue, and(eq(queue.id, jobs.queueId), eq(queue.orgId, orgId)))
      .where(and(eq(jobs.orgId, orgId), eq(jobs.outcome, "done"), or(
        sql`${jobs.confirmedPlan}->>'sourceId' = ${sourceId} AND ${jobs.confirmedPlan}->>'plateIndex' = ${String(index)}`,
        choices.length === 1 && choices[0]?.index === index
          ? and(sql`${jobs.confirmedPlan} IS NULL`, eq(queue.fileEntryId, sourceId)) : undefined,
      ))).orderBy(desc(sql`coalesce(${jobs.endedAt}, ${jobs.lastSeenAt})`), desc(jobs.id)).limit(1);
    return job ? { printerId: job.printerId, setup: job.setup, endedAt: (job.ended ?? job.seen).toISOString(), plan: job.plan } : null;
  });
  return c.json<{ last: PlateSuccess | null }>({ last });
});
