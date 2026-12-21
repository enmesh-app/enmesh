import { createHash } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  WorkshopTransferRequestSchema,
  WorkshopTransferSchema,
  type WorkshopTransfer,
  type WorkshopTransferPreview,
} from "@enmesh/shared";
import { requireAuth, type AppVariables } from "../auth/middleware.js";
import { withOrgTx } from "../db/index.js";
import { readRuns } from "./run-history.js";

type Tx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
type Item = WorkshopTransferPreview["items"][number];
const rows = <T>(result: { rows: T[] }) => result.rows;
const digest = (archive: WorkshopTransfer) => createHash("sha256").update(JSON.stringify(archive)).digest("hex");
const manage = (p: { authMethod: string; orgRole: string }) =>
  p.authMethod !== "api_key" && ["owner", "admin"].includes(p.orgRole);
const quote = (v: unknown) => JSON.stringify(v);
const previewPayload = (archive: WorkshopTransfer) => ({ archive });
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
function errors(issues: z.ZodIssue[]) {
  return issues.map((issue) => ({
    path: issue.path.join("."),
    unsupported: issue.code === "unrecognized_keys" ? issue.keys : [],
    message: issue.message,
  }));
}
function hasDuplicateIds(a: WorkshopTransfer) {
  const derived = [a.profiles, a.history].some((group) =>
    new Set(group.map((row) => `${row.source ?? a.source}:${row.id}`)).size !== group.length);
  return derived || [a.files, a.spools, a.queue, a.runs].some(
    (group) => new Set(group.map((row) => row.id)).size !== group.length,
  );
}

export const transferRoutes = new Hono<{ Variables: AppVariables }>();
transferRoutes.use("*", requireAuth, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  if (!manage(c.get("principal")))
    return c.json({ error: "Only a signed-in owner or admin can transfer workshop records." }, 403);
  await next();
});

transferRoutes.get("/export", async (c) => {
  const { orgId } = c.get("principal");
  const archive = await withOrgTx(orgId, async (tx) => {
    const files = rows(
      await tx.execute<{ id: string; name: string; sha256: string }>(sql`
      SELECT id, filename AS name, sha256 FROM file_entries
      WHERE org_id=${orgId}::uuid AND sha256 ~ '^[a-f0-9]{64}$' ORDER BY id`),
    );
    const localProfiles = rows(
      await tx.execute<{ id: string; name: string; workshop: Record<string, unknown> }>(sql`
      SELECT id,name,workshop FROM workspace_printers WHERE org_id=${orgId}::uuid
      AND kind NOT IN ('spoolman','filaman') ORDER BY id`),
    );
    const importedProfiles = rows(await tx.execute<{
      source: string; source_id: string; payload: { name: string; workshop: Record<string, unknown> };
    }>(sql`SELECT source,source_id,payload FROM workshop_transfer_records
      WHERE org_id=${orgId}::uuid AND kind='profile' ORDER BY source,source_id`));
    const profiles = [
      ...localProfiles,
      ...importedProfiles.map((row) => ({ id: row.source_id, source: row.source,
        name: row.payload.name, workshop: row.payload.workshop })),
    ];
    const spools = rows(
      await tx.execute<WorkshopTransfer["spools"][number]>(sql`
      SELECT id,brand,material,color_name AS "colorName",color_hex AS "colorHex",
        remaining_grams AS "remainingGrams" FROM filaments
      WHERE org_id=${orgId}::uuid AND inventory_provider IS NULL AND kind='spool' ORDER BY id`),
    );
    const fileIds = new Set(files.map((f) => f.id)),
      spoolIds = new Set(spools.map((s) => s.id));
    const queue = rows(
      await tx.execute<WorkshopTransfer["queue"][number]>(sql`
      SELECT id,file_entry_id AS "fileId",filament_id AS "spoolId",quantity,notes
      FROM print_queue_items WHERE org_id=${orgId}::uuid AND status='queued'
        AND dispatch_state IS NULL AND completed_count=0 ORDER BY id`),
    )
      .filter((q) => fileIds.has(q.fileId))
      .map((q) => ({ ...q, spoolId: q.spoolId && spoolIds.has(q.spoolId) ? q.spoolId : null }));
    const historyRows = await readRuns(tx, orgId);
    const manualSnapshots = new Map(historyRows.filter(row => row.key.startsWith("run:"))
      .map(({ key, filename, revision, material }) => [key.slice(4), { filename, revision, material }]));
    const runs = rows(
      await tx.execute<WorkshopTransfer["runs"][number]>(sql`
      SELECT id,file_entry_id AS "fileId",filament_id AS "spoolId",status,
        printer_name AS "printerName",filament_grams AS "filamentGrams",
        duration_seconds AS "durationSeconds",notes,created_at AS "createdAt"
      FROM print_runs WHERE org_id=${orgId}::uuid ORDER BY id`),
    )
      .map((r) => ({
        ...r,
        fileId: r.fileId && fileIds.has(r.fileId) ? r.fileId : null,
        snapshot: manualSnapshots.get(r.id),
        createdAt: new Date(r.createdAt).toISOString(),
        spoolId: r.spoolId && spoolIds.has(r.spoolId) ? r.spoolId : null,
      }));
    const localHistory = historyRows.flatMap((row) => {
      const [kind, id] = row.key.split(":");
      if ((kind !== "attempt" && kind !== "job" && kind !== "queue") || !id) return [];
      return [
        {
          id,
          kind: kind as "attempt" | "job" | "queue",
          date: row.date,
          outcome: row.outcome,
          filename: row.filename,
          revision: row.revision,
          printerName: row.printerName,
          material: row.material,
          seconds: row.seconds,
          grams: row.grams,
          notes: row.originalNotes,
          setup: row.setup,
        },
      ];
    });
    const importedHistory = rows(await tx.execute<{
      source: string; source_id: string; payload: WorkshopTransfer["history"][number];
    }>(sql`SELECT source,source_id,payload FROM workshop_transfer_records
      WHERE org_id=${orgId}::uuid AND kind='history' ORDER BY source,source_id`));
    const history = [...localHistory, ...importedHistory.map((row) => ({ ...row.payload,
      id: row.source_id, source: row.source }))];
    return {
      format: "enmesh-workshop" as const,
      version: 1 as const,
      source: orgId,
      files,
      profiles,
      spools,
      queue,
      runs,
      history,
    };
  });
  const valid = WorkshopTransferSchema.safeParse(archive);
  if (!valid.success)
    return c.json(
      { error: "Some records cannot be exported in this format.", issues: errors(valid.error.issues) },
      422,
    );
  if (
    archive.files.length > 10000 ||
    archive.profiles.length > 1000 ||
    archive.spools.length > 10000 ||
    archive.queue.length > 10000 ||
    archive.runs.length > 10000 ||
    archive.history.length > 10000 ||
    bytes(previewPayload(archive)) > 9_000_000
  ) {
    return c.json(
      { error: "This workshop is too large for a single archive. Contact an administrator for a bulk export." },
      413,
    );
  }
  return c.json(archive);
});

transferRoutes.get("/templates", async (c) => {
  const { orgId } = c.get("principal");
  const items = await withOrgTx(orgId, async (tx) =>
    rows(
      await tx.execute<{
        source: string;
        sourceId: string;
        name: string;
        workshop: Record<string, unknown>;
        createdAt: Date;
      }>(sql`SELECT source,source_id AS "sourceId",payload->>'name' AS name,
    payload->'workshop' AS workshop,created_at AS "createdAt"
    FROM workshop_transfer_records WHERE org_id=${orgId}::uuid AND kind='profile'
    ORDER BY created_at DESC,source_id`),
    ),
  );
  return c.json({ items });
});

transferRoutes.get("/history", async (c) => {
  const { orgId } = c.get("principal");
  const items = await withOrgTx(orgId, async (tx) =>
    rows(
      await tx.execute<{
        source: string;
        sourceId: string;
        record: WorkshopTransfer["history"][number];
        createdAt: Date;
      }>(sql`SELECT source,source_id AS "sourceId",payload AS record,created_at AS "createdAt"
    FROM workshop_transfer_records WHERE org_id=${orgId}::uuid AND kind='history'
    ORDER BY created_at DESC,source_id LIMIT 1000`),
    ),
  );
  return c.json({ items });
});

async function plan(tx: Tx, orgId: string, a: WorkshopTransfer): Promise<WorkshopTransferPreview> {
  const prior = rows(
    await tx.execute<{ kind: string; source: string; source_id: string }>(sql`
    SELECT kind,source,source_id FROM workshop_transfer_records
    WHERE org_id=${orgId}::uuid`),
  );
  const identity = (kind: string, source: string, id: string) => `${source}:${kind}:${id}`;
  const seen = new Set(prior.map((p) => identity(p.kind, p.source, p.source_id)));
  if (a.source === orgId || a.profiles.some((p) => p.source === orgId) ||
    a.history.some((h) => h.source === orgId)) {
    const present = rows(
      await tx.execute<{ kind: string; id: string }>(sql`
      SELECT 'profile' AS kind,id FROM workspace_printers WHERE org_id=${orgId}::uuid
      UNION ALL SELECT 'spool',id FROM filaments WHERE org_id=${orgId}::uuid
      UNION ALL SELECT 'queue',id FROM print_queue_items WHERE org_id=${orgId}::uuid
      UNION ALL SELECT 'run',id FROM print_runs WHERE org_id=${orgId}::uuid
      UNION ALL SELECT 'history',id FROM build_attempts WHERE org_id=${orgId}::uuid
      UNION ALL SELECT 'history',id FROM printer_jobs WHERE org_id=${orgId}::uuid
      UNION ALL SELECT 'history',id FROM queue_runs WHERE org_id=${orgId}::uuid`),
    );
    for (const p of present) seen.add(identity(p.kind, orgId, p.id));
  }
  const local = rows(
    await tx.execute<{ id: string; sha256: string }>(sql`
    SELECT id,sha256 FROM file_entries WHERE org_id=${orgId}::uuid AND sha256 IS NOT NULL`),
  );
  const byHash = new Map<string, string[]>();
  for (const f of local) {
    const matches = byHash.get(f.sha256) ?? [];
    matches.push(f.id);
    byHash.set(f.sha256, matches);
  }
  const result: Item[] = [],
    fileMap = new Map<string, string>();
  for (const f of a.files) {
    const matches = byHash.get(f.sha256) ?? [];
    if (matches.length === 1) fileMap.set(f.id, matches[0]!);
    result.push({
      kind: "file",
      sourceId: f.id,
      status: matches.length === 1 ? "ready" : "blocked",
      reason:
        matches.length === 1
          ? "One local file matches the checksum."
          : matches.length
            ? "More than one local file matches."
            : "Rescan or upload this file before importing.",
      ...(matches.length === 1 ? { matchId: matches[0] } : {}),
    });
  }
  const spoolSet = new Set(a.spools.map((s) => s.id));
  const previousSpools = rows(
    await tx.execute<{ source_id: string }>(sql`
    SELECT r.source_id FROM workshop_transfer_records r JOIN filaments f
    ON f.org_id=r.org_id AND f.id=r.target_id WHERE r.org_id=${orgId}::uuid
    AND r.source=${a.source}::uuid AND r.kind='spool'`),
  );
  const presentSpools = new Set(previousSpools.map((s) => s.source_id));
  const localSpools = new Set(
    rows(
      await tx.execute<{ id: string }>(sql`
    SELECT id FROM filaments WHERE org_id=${orgId}::uuid`),
    ).map((s) => s.id),
  );
  const spoolAvailable = (id: string | null) =>
    !id ||
    (spoolSet.has(id) &&
      (!seen.has(identity("spool", a.source, id)) || presentSpools.has(id) || (a.source === orgId && localSpools.has(id))));
  const add = (kind: Item["kind"], id: string, ok: boolean, reason: string, matchId?: string, source = a.source) => {
    const already = seen.has(identity(kind, source, id));
    result.push({
      kind,
      sourceId: id,
      ...(source !== a.source ? { source } : {}),
      status: already ? "already" : ok ? "ready" : "blocked",
      reason: already ? "Previously imported." : ok ? "Ready to import." : reason,
      ...(matchId ? { matchId } : {}),
    });
  };
  for (const p of a.profiles) add("profile", p.id, true, "Save as a disconnected profile template.", undefined, p.source);
  for (const s of a.spools) add("spool", s.id, true, "Import this local spool record.");
  for (const q of a.queue)
    add(
      "queue",
      q.id,
      !!fileMap.get(q.fileId) && spoolAvailable(q.spoolId),
      "This queue card needs an unambiguous local file and spool.",
      fileMap.get(q.fileId),
    );
  for (const r of a.runs)
    add(
      "run",
      r.id,
      (r.fileId === null || fileMap.has(r.fileId)) && spoolAvailable(r.spoolId),
      "This print record needs an unambiguous local file and spool.",
      r.fileId ? fileMap.get(r.fileId) : undefined,
    );
  for (const h of a.history) add("history", h.id, true, "Save this finished print as an archive record.", undefined, h.source);
  return {
    items: result,
    counts: {
      ready: result.filter((i) => i.status === "ready").length,
      already: result.filter((i) => i.status === "already").length,
      blocked: result.filter((i) => i.status === "blocked").length,
    },
  };
}
const input = z.strictObject({ archive: WorkshopTransferRequestSchema.shape.archive, previewId: z.uuid() });
transferRoutes.post("/preview", bodyLimit({ maxSize: 10_000_000 }), async (c) => {
  if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "Send JSON." }, 415);
  const parsed = WorkshopTransferRequestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid workshop archive.", issues: errors(parsed.error.issues) }, 400);
  if (hasDuplicateIds(parsed.data.archive)) return c.json({ error: "Duplicate source IDs in archive." }, 400);
  const { orgId } = c.get("principal");
  const result = await withOrgTx(orgId, async (tx) => {
    await tx.execute(sql`DELETE FROM workshop_transfer_previews WHERE org_id=${orgId}::uuid
      AND created_at<now()-interval '15 minutes'`);
    const draft = await plan(tx, orgId, parsed.data.archive);
    const saved = rows(
      await tx.execute<{ id: string }>(sql`INSERT INTO workshop_transfer_previews(org_id,digest,plan)
      VALUES (${orgId}::uuid,${digest(parsed.data.archive)},${quote(draft)}::jsonb) RETURNING id`),
    );
    return { previewId: saved[0]!.id, ...draft };
  });
  return c.json(result);
});
transferRoutes.post("/apply", bodyLimit({ maxSize: 10_000_000 }), async (c) => {
  if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "Send JSON." }, 415);
  const parsed = input.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid workshop archive.", issues: errors(parsed.error.issues) }, 400);
  if (hasDuplicateIds(parsed.data.archive)) return c.json({ error: "Duplicate source IDs in archive." }, 400);
  const { orgId } = c.get("principal"),
    { archive, previewId } = parsed.data;
  const result = await withOrgTx(orgId, async (tx) => {
    const saved = rows(
      await tx.execute<{ digest: string; plan: WorkshopTransferPreview }>(sql`
      SELECT digest,plan FROM workshop_transfer_previews WHERE org_id=${orgId}::uuid
      AND id=${previewId}::uuid AND created_at>now()-interval '15 minutes' FOR UPDATE`),
    )[0];
    if (!saved || saved.digest !== digest(archive)) return null;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${orgId},229))`);
    const current = await plan(tx, orgId, archive);
    const signature = (p: WorkshopTransferPreview) =>
      JSON.stringify(p.items.map((i) => [i.kind, i.source ?? archive.source, i.sourceId, i.status, i.matchId ?? null]));
    if (signature(current) !== signature(saved.plan)) return null;
    let added = 0;
    const files = new Map<string, string>();
    const spools = new Map<string, string>();
    const ready = new Set(current.items.filter((i) => i.status === "ready").map((i) => `${i.source ?? archive.source}:${i.kind}:${i.sourceId}`));
    for (const item of current.items.filter((i) => i.kind === "file" && i.matchId))
      files.set(item.sourceId, item.matchId!);
    const record = async (kind: string, sourceId: string, targetId: string | null, payload: unknown = null,
      source = archive.source) => {
      const row = rows(
        await tx.execute<{ source_id: string }>(sql`INSERT INTO workshop_transfer_records
        (org_id,source,kind,source_id,target_id,payload)
        VALUES (${orgId}::uuid,${source}::uuid,${kind},${sourceId}::uuid,${targetId}::uuid,${quote(payload)}::jsonb)
        ON CONFLICT DO NOTHING RETURNING source_id`),
      );
      if (row.length) added++;
    };
    for (const p of archive.profiles.filter((p) => ready.has(`${p.source ?? archive.source}:profile:${p.id}`)))
      await record("profile", p.id, null, { name: p.name, workshop: p.workshop }, p.source);
    for (const s of archive.spools.filter((s) => ready.has(`${archive.source}:spool:${s.id}`))) {
      const row = rows(
        await tx.execute<{ id: string }>(sql`INSERT INTO filaments
        (org_id,brand,material,color_name,color_hex,remaining_grams)
        VALUES (${orgId}::uuid,${s.brand},${s.material},${s.colorName},${s.colorHex},${s.remainingGrams}) RETURNING id`),
      );
      await record("spool", s.id, row[0]!.id);
    }
    const links = rows(
      await tx.execute<{ source_id: string; target_id: string }>(sql`SELECT source_id,target_id
      FROM workshop_transfer_records WHERE org_id=${orgId}::uuid AND source=${archive.source}::uuid AND kind='spool'`),
    );
    for (const link of links) spools.set(link.source_id, link.target_id);
    if (archive.source === orgId)
      for (const spool of archive.spools) {
        if (!spools.has(spool.id)) {
          const present = rows(
            await tx.execute<{ id: string }>(sql`SELECT id FROM filaments
          WHERE org_id=${orgId}::uuid AND id=${spool.id}::uuid`),
          );
          if (present.length) spools.set(spool.id, spool.id);
        }
      }
    for (const q of archive.queue.filter((q) => ready.has(`${archive.source}:queue:${q.id}`))) {
      const row = rows(
        await tx.execute<{ id: string }>(sql`INSERT INTO print_queue_items
        (org_id,file_entry_id,filament_id,quantity,notes,status)
        VALUES (${orgId}::uuid,${files.get(q.fileId)}::uuid,${q.spoolId ? spools.get(q.spoolId) : null}::uuid,${q.quantity},${q.notes},'queued') RETURNING id`),
      );
      await record("queue", q.id, row[0]!.id);
    }
    for (const r of archive.runs.filter((r) => ready.has(`${archive.source}:run:${r.id}`))) {
      const row = rows(
        await tx.execute<{ id: string }>(sql`INSERT INTO print_runs
        (org_id,file_entry_id,filament_id,status,printer_name,filament_grams,duration_seconds,notes,created_at,run_snapshot)
        VALUES (${orgId}::uuid,${r.fileId ? files.get(r.fileId) : null}::uuid,${r.spoolId ? spools.get(r.spoolId) : null}::uuid,
        ${r.status},${r.printerName},${r.filamentGrams},${r.durationSeconds},${r.notes},${r.createdAt}::timestamptz,
        ${quote(r.snapshot ?? {})}::jsonb) RETURNING id`),
      );
      await record("run", r.id, row[0]!.id);
    }
    for (const h of archive.history.filter((h) => ready.has(`${h.source ?? archive.source}:history:${h.id}`)))
      await record("history", h.id, null, { ...h, source: undefined }, h.source);
    await tx.execute(sql`DELETE FROM workshop_transfer_previews WHERE org_id=${orgId}::uuid AND id=${previewId}::uuid`);
    return { added, skipped: current.counts.already, blocked: current.counts.blocked };
  });
  return result ? c.json(result) : c.json({ error: "The preview expired or destination changed. Preview again." }, 409);
});
