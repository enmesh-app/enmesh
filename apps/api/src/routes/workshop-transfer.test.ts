import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { WorkshopTransfer, WorkshopTransferPreview } from "@enmesh/shared";
import { config } from "../config.js";
import { db, memberships, organizations, pool, users, withOrgTx } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import { readRuns } from "./run-history.js";
import { transferRoutes } from "./workshop-transfer.js";

const app = new Hono();
app.route("/api/v1/workshop-transfer", transferRoutes);
const source = randomUUID(),
  destination = randomUUID(),
  next = randomUUID(),
  owner = randomUUID(),
  file = randomUUID(),
  destFile = randomUUID(), nextFile = randomUUID();
const spool = randomUUID(),
  queue = randomUUID(),
  run = randomUUID(),
  profile = randomUUID(),
  hash = "d".repeat(64);
const email = "transfer-" + owner + "@example.test";
type Preview = WorkshopTransferPreview & { previewId: string };
const archive = {
  format: "enmesh-workshop",
  version: 1,
  source,
  files: [{ id: file, name: "part.3mf", sha256: hash }],
  profiles: [{ id: profile, name: "Core", workshop: { nozzle: "0.4 mm", group: "Bench" } }],
  spools: [
    { id: spool, brand: "Sample", material: "PETG", colorName: "Blue", colorHex: "#225599", remainingGrams: 123 },
  ],
  queue: [{ id: queue, fileId: file, spoolId: spool, quantity: 2, notes: "Check fit" }],
  runs: [
    {
      id: run,
      fileId: file,
      spoolId: spool,
      status: "failed",
      printerName: "Core",
      filamentGrams: 12,
      durationSeconds: 1200,
      notes: "Warped",
      createdAt: "2024-01-02T03:04:05.000Z",
    },
  ],
  history: [
    {
      id: randomUUID(),
      kind: "job",
      date: new Date().toISOString(),
      outcome: "done",
      filename: "old.gcode",
      revision: null,
      printerName: "Old Core",
      material: "PLA",
      seconds: 1200,
      grams: 8,
      notes: "Worked",
      setup: null,
    },
  ],
};
function call(org: string, path: string, method = "GET", body?: unknown) {
  return app.request("/api/v1/workshop-transfer" + path, {
    method,
    headers: { "Remote-Email": email, "X-Enmesh-Org-Id": org, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
describe.skipIf(process.env.ENMESH_REQUIRE_DB_TESTS !== "1")("workshop transfer", () => {
  beforeAll(async () => {
    await runMigrations();
    config.trustedProxyHeaders = true;
    await db
      .insert(organizations)
      .values([source, destination, next].map((id) => ({ id, name: "Workshop", slug: "transfer-" + id })));
    await db.insert(users).values({ id: owner, email, name: "Maker" });
    await db.insert(memberships).values([
      { orgId: source, userId: owner, role: "owner" },
      { orgId: destination, userId: owner, role: "owner" },
      { orgId: next, userId: owner, role: "owner" },
    ]);
    await withOrgTx(destination, (tx) =>
      tx.execute(sql`WITH store AS
   (INSERT INTO storage_sources(org_id,name,kind,is_managed_inbox) VALUES
   (${destination},'managed','local_rw',true) RETURNING id)
   INSERT INTO file_entries(id,org_id,storage_source_id,relative_path,filename,format,category,sha256,plate_count)
   SELECT ${destFile},${destination},id,'part.3mf','part.3mf','3mf','mesh',${hash},1 FROM store`),
    );
    await withOrgTx(next, (tx) => tx.execute(sql`WITH store AS
      (INSERT INTO storage_sources(org_id,name,kind,is_managed_inbox) VALUES
        (${next},'managed','local_rw',true) RETURNING id)
      INSERT INTO file_entries(id,org_id,storage_source_id,relative_path,filename,format,category,sha256,plate_count)
      SELECT ${nextFile},${next},id,'part.3mf','part.3mf','3mf','mesh',${hash},1 FROM store`));
  });
  afterAll(async () => {
    config.trustedProxyHeaders = false;
    for (const id of [source, destination, next]) await db.delete(organizations).where(eq(organizations.id, id));
    await db.delete(users).where(eq(users.id, owner));
    await pool.end();
  });
  it("previews and imports once while keeping printers disconnected", async () => {
    const initial = await call(destination, "/preview", "POST", { archive });
    expect(initial.status).toBe(200);
    const draft = (await initial.json()) as Preview;
    expect(draft.counts).toEqual({ ready: 6, already: 0, blocked: 0 });
    const apply = () => call(destination, "/apply", "POST", { archive, previewId: draft.previewId });
    const attempts = await Promise.all([apply(), apply()]);
    expect(attempts.map((response) => response.status).sort()).toEqual([200, 409]);
    const applied = attempts.find((response) => response.ok)!;
    expect(await applied.json()).toMatchObject({ added: 5, blocked: 0 });
    const repeatPreview = (await (await call(destination, "/preview", "POST", { archive })).json()) as Preview;
    expect(repeatPreview.counts).toEqual({ ready: 1, already: 5, blocked: 0 });
    const repeat = await call(destination, "/apply", "POST", { archive, previewId: repeatPreview.previewId });
    expect(await repeat.json()).toMatchObject({ added: 0, skipped: 5 });
    const imported = (await (await call(destination, "/history")).json()) as {
      items: { record: { filename: string } }[];
    };
    expect(imported.items).toHaveLength(1);
    expect(imported.items[0]?.record.filename).toBe("old.gcode");
    const exported = (await (await call(destination, "/export")).json()) as WorkshopTransfer;
    expect(exported).toMatchObject({ format: "enmesh-workshop", version: 1, source: destination });
    expect(exported.profiles).toEqual([{ ...archive.profiles[0], source }]);
    expect(exported.history).toEqual([{ ...archive.history[0], source }]);
    expect(exported.files).toHaveLength(1);
    expect(exported.spools).toHaveLength(1);
    expect(exported.queue).toHaveLength(1);
    expect(exported.runs).toHaveLength(1);
    const local = (await (await call(destination, "/preview", "POST", { archive: exported })).json()) as Preview;
    expect(local).toEqual(expect.objectContaining({ counts: expect.anything() }));
    expect(local.counts.ready).toBe(1);
    expect(local.counts.already).toBe(5);
    const chain = (await (await call(next, "/preview", "POST", { archive: exported })).json()) as Preview;
    expect(chain.counts.ready).toBe(6);
    expect((await call(next, "/apply", "POST", { archive: exported, previewId: chain.previewId })).status).toBe(200);
    const original = (await (await call(next, "/preview", "POST", { archive })).json()) as Preview;
    expect(original.counts.already).toBe(2);
    const onceMore = (await (await call(next, "/preview", "POST", { archive: exported })).json()) as Preview;
    expect(onceMore.counts.already).toBe(5);
    const chained = (await (await call(next, "/export")).json()) as WorkshopTransfer;
    expect(chained.profiles).toEqual([{ ...archive.profiles[0], source }]);
    expect(chained.history).toEqual([{ ...archive.history[0], source }]);
    await withOrgTx(source, (tx) => tx.execute(sql`INSERT INTO workspace_printers
      (id,org_id,kind,name,origin,workshop) VALUES
      (${profile},${source},'moonraker','Core','https://core.example.test',
        '{"nozzle":"0.4 mm","group":"Bench"}'::jsonb)`));
    const backHome = (await (await call(source, "/preview", "POST", { archive: exported })).json()) as Preview;
    expect(backHome.items.filter((item) => item.kind === "profile" || item.kind === "history")
      .map((item) => item.status)).toEqual(["already", "ready"]);
    expect(JSON.stringify(exported)).not.toMatch(/encryptedKey|controlGrants|dispatchState|confirmStart|apiKey/);
    const data = await withOrgTx(destination, async (tx) => ({
      spool: (await tx.execute(sql`SELECT count(*)::int AS n FROM filaments WHERE org_id=${destination}`)).rows,
      queue: (
        await tx.execute(
          sql`SELECT count(*)::int AS n FROM print_queue_items WHERE org_id=${destination} AND status='queued' AND dispatch_state IS NULL`,
        )
      ).rows,
      run: (await tx.execute(sql`SELECT count(*)::int AS n FROM print_runs WHERE org_id=${destination}`)).rows,
      printers: (await tx.execute(sql`SELECT count(*)::int AS n FROM workspace_printers WHERE org_id=${destination}`))
        .rows,
    }));
    expect([data.spool[0], data.queue[0], data.run[0], data.printers[0]]).toEqual([
      { n: 1 },
      { n: 1 },
      { n: 1 },
      { n: 0 },
    ]);
    const [savedRun] = await withOrgTx(destination, (tx) =>
      tx.execute<{ created_at: Date }>(sql`
    SELECT created_at FROM print_runs WHERE org_id=${destination}`),
    ).then((r) => r.rows);
    expect(new Date(savedRun!.created_at).toISOString()).toBe("2024-01-02T03:04:05.000Z");
    const stale = await call(destination, "/apply", "POST", { archive, previewId: draft.previewId });
    expect(stale.status).toBe(409);
    await withOrgTx(destination, tx => tx.execute(sql`DELETE FROM print_queue_items
      WHERE org_id=${destination} AND id=${exported.queue[0]!.id}::uuid`));
    const restore = (await (await call(destination, "/preview", "POST", { archive: exported })).json()) as Preview;
    expect(restore.items.find(item => item.kind === "queue")?.status).toBe("ready");
    const restored = await call(destination, "/apply", "POST", { archive: exported, previewId: restore.previewId });
    expect(restored.status).toBe(200);
    const restoredSpool = await withOrgTx(destination, tx => tx.execute<{ filament_id: string }>(sql`
      SELECT filament_id FROM print_queue_items WHERE org_id=${destination}`));
    expect(restoredSpool.rows[0]?.filament_id).toBe(exported.spools[0]!.id);
  });
  it("omits bulk stock instead of converting it to a spool", async () => {
    const bulk = randomUUID();
    await withOrgTx(source, (tx) => tx.execute(sql`INSERT INTO filaments
      (id,org_id,kind,brand,material,color_name,color_hex,remaining_grams)
      VALUES (${bulk},${source},'bulk','Sample','PLA','Red','#aa0000',500)`));
    const exported = (await (await call(source, "/export")).json()) as WorkshopTransfer;
    expect(exported.spools.some((item) => item.id === bulk)).toBe(false);
  });
  it("keeps the original manual print facts after a file changes or disappears", async () => {
    const firstHash = "a".repeat(64), oldFile = randomUUID(), remoteSpool = randomUUID(), print = randomUUID();
    await withOrgTx(source, async tx => {
      await tx.execute(sql`WITH store AS (
        INSERT INTO storage_sources(org_id,name,kind,is_managed_inbox)
        VALUES (${source},'original','local_rw',true) RETURNING id)
        INSERT INTO file_entries(id,org_id,storage_source_id,relative_path,filename,format,category,sha256)
        SELECT ${oldFile},${source},id,'original.3mf','original.3mf','3mf','mesh',${firstHash} FROM store`);
      await tx.execute(sql`INSERT INTO filaments
        (id,org_id,brand,material,color_name,color_hex,inventory_provider,spoolman_source,spoolman_id)
        VALUES (${remoteSpool},${source},'Sample','ASA','Grey','#aaaaaa','spoolman','remote',7)`);
      await tx.execute(sql`INSERT INTO print_runs(id,org_id,file_entry_id,filament_id,status,notes)
        VALUES (${print},${source},${oldFile},${remoteSpool},'succeeded','Original part')`);
      await tx.execute(sql`UPDATE file_entries SET sha256=${hash}, filename='changed.3mf'
        WHERE org_id=${source} AND id=${oldFile}`);
    });
    const snapshot = { filename: "original.3mf", revision: firstHash, material: "ASA" };
    async function recover(org: string, linked: boolean) {
      const saved = await (await call(source, "/export")).json() as WorkshopTransfer;
      expect(saved.runs).toMatchObject([{ id: print, fileId: linked ? oldFile : null, spoolId: null, snapshot }]);
      const preview = await (await call(org, "/preview", "POST", { archive: saved })).json() as Preview;
      const result = await call(org, "/apply", "POST", { archive: saved, previewId: preview.previewId });
      expect(result.status).toBe(200);
      const restored = await withOrgTx(org, tx => readRuns(tx, org));
      expect(restored.filter(r => r.originalNotes === "Original part")).toMatchObject([snapshot]);
      const copy = await (await call(org, "/export")).json() as WorkshopTransfer;
      expect(copy.runs.find(r => r.notes === "Original part")).toMatchObject({ snapshot, spoolId: null });
    }
    await recover(destination, true);
    await withOrgTx(source, tx => tx.execute(sql`DELETE FROM file_entries WHERE org_id=${source} AND id=${oldFile}`));
    await recover(next, false);
  });
  it("round-trips all material labels from a finished 64-spool attempt", async () => {
    const project = randomUUID(), build = randomUUID(), attempt = randomUUID();
    const spools = Array.from({ length: 64 }, (_, i) => ({
      filamentId: null, name: String(i).padEnd(120, "M"), grams: 1, pricePerKg: null,
    }));
    const material = spools.map(s => s.name).join(", ");
    await withOrgTx(source, async tx => {
      await tx.execute(sql`INSERT INTO model_sets(id,org_id,name) VALUES (${project},${source},'Materials')`);
      await tx.execute(sql`INSERT INTO named_builds(org_id,model_set_id,id,revision,plan)
        VALUES (${source},${project},${build},1,'{"name":"Many colors"}')`);
      await tx.execute(sql`INSERT INTO build_attempts
        (org_id,model_set_id,build_id,id,queue_id,file_id,plate,copies,outputs,status,materials)
        VALUES (${source},${project},${build},${attempt},gen_random_uuid(),gen_random_uuid(),'Plate',1,'[]','done',
        ${JSON.stringify({ currency: null, spools })}::jsonb)`);
    });
    const exported = await call(source, "/export");
    expect(exported.status).toBe(200);
    const saved = await exported.json() as WorkshopTransfer;
    expect(saved.history.find(h => h.id === attempt)?.material).toBe(material);
    const preview = await (await call(destination, "/preview", "POST", { archive: saved })).json() as Preview;
    expect((await call(destination, "/apply", "POST", { archive: saved, previewId: preview.previewId })).status).toBe(200);
    const copy = await (await call(destination, "/export")).json() as WorkshopTransfer;
    expect(copy.history.find(h => h.id === attempt)?.material).toBe(material);
  });
  it("reports ambiguous files and rejects a changed preview", async () => {
    const changed = { ...archive, source: randomUUID(), files: [{ ...archive.files[0]!, sha256: "e".repeat(64) }] };
    const draft = (await (await call(destination, "/preview", "POST", { archive: changed })).json()) as Preview;
    expect(draft.counts.blocked).toBe(3);
    expect(
      (await call(destination, "/apply", "POST", { archive: { ...changed, runs: [] }, previewId: draft.previewId }))
        .status,
    ).toBe(409);
    const foreign = await call(source, "/apply", "POST", { archive: changed, previewId: draft.previewId });
    expect(foreign.status).toBe(409);
    const withControl = { ...archive, queue: [{ ...archive.queue[0]!, dispatchState: "started" }] };
    const rejected = await call(destination, "/preview", "POST", { archive: withControl });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ issues: [{ unsupported: ["dispatchState"] }] });
    const matched = { ...archive, source: randomUUID() };
    const ready = (await (await call(destination, "/preview", "POST", { archive: matched })).json()) as Preview;
    await withOrgTx(destination, (tx) =>
      tx.execute(sql`UPDATE file_entries SET sha256=${"f".repeat(64)}
    WHERE org_id=${destination} AND id=${destFile}`),
    );
    expect((await call(destination, "/apply", "POST", { archive: matched, previewId: ready.previewId })).status).toBe(
      409,
    );
  });
});
