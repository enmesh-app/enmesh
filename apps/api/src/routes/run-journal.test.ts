import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { BuildPlanSchema, journalTotals, type Journal, type MaintenanceBoard, type PlatePlan } from "@enmesh/shared";
import { createApp } from "../app.js";
import { config } from "../config.js";
import { buildAttempts, db, memberships, modelSets, namedBuilds, organizations, platePlans, pool, printerJobs,
  filaments, printQueueItems, printRuns, users, withOrgTx, workspacePrinters } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";

const app = createApp();
const orgId = randomUUID(), other = randomUUID(), owner = randomUUID(), outsider = randomUUID(), viewer = randomUUID();
const printerId = randomUUID(), modelSetId = randomUUID(), fileId = randomUUID(), buildId = randomUUID(), part = randomUUID();
const email = (id: string) => `journal-${id}@example.test`;
const journal = "/run-journal", service = "/workshop/maintenance";
const guide = `/model-sets/${modelSetId}/guide/${buildId}`;
const proxy = config.trustedProxyHeaders;
const plan: PlatePlan = { printerId, sourceId: fileId, sourceSha256: "a".repeat(64), plateIndex: 1, sliceId: null,
  sliceSha256: null, slicePlate: null, process: "Fine", material: "PLA", nozzle: "0.4 mm", printerProfile: "Core",
  slicer: "cura", minutes: 55, grams: 21, costPerKg: 20, hold: false, slots: [], layout: null,
  prerequisite: null, startAfter: null, startBefore: null };

function request(path: string, method = "GET", data?: object, user = owner) {
  const headers = new Headers({ "Remote-Email": email(user), "X-Enmesh-Org-Id": user === outsider ? other : orgId });
  if (!(data instanceof FormData)) headers.set("Content-Type", "application/json");
  return app.request("/api/v1" + path, { method, headers, body: data instanceof FormData ? data : data && JSON.stringify(data) });
}
async function call<T = unknown>(path: string, method = "GET", data?: object) {
  const response = await request(path, method, data);
  const result = await response.json();
  expect(response.ok, path + " " + JSON.stringify(result)).toBe(true);
  return result as T;
}

async function queuePlate(quantity: number, copies = 1) {
  const queueId = randomUUID();
  await withOrgTx(orgId, async tx => {
    await tx.insert(printQueueItems).values({ id: queueId, orgId, fileEntryId: fileId, quantity: copies });
    await tx.insert(buildAttempts).values({ orgId, modelSetId, buildId, queueId, fileId, plate: "Clips",
      copies, status: "queued", outputs: [{ part, name: "Clip", quantity }] });
    await tx.insert(platePlans).values({ orgId, queueId, sourceId: fileId, plateIndex: 1, position: 1, plan });
  });
  return queueId;
}

describe.skipIf(process.env.ENMESH_REQUIRE_DB_TESTS !== "1")("print history and service", () => {
  beforeAll(async () => {
    await runMigrations();
    config.trustedProxyHeaders = true;
    await db.insert(organizations).values([orgId, other].map(id => ({ id, name: "Workshop", slug: "journal-" + id })));
    await db.insert(users).values([owner, outsider, viewer].map(id => ({ id, name: "Maker", email: email(id) })));
    await db.insert(memberships).values([{ orgId, userId: owner, role: "owner" }, { orgId, userId: viewer, role: "viewer" },
      { orgId: other, userId: outsider, role: "owner" }]);
    await withOrgTx(orgId, async tx => {
      await tx.execute(sql`WITH store AS (INSERT INTO storage_sources(org_id,name,kind,is_managed_inbox)
        VALUES (${orgId},'fixture','local_rw',true) RETURNING id)
        INSERT INTO file_entries(id,org_id,storage_source_id,relative_path,filename,format,category,sha256,plate_count)
        SELECT ${fileId},${orgId},id,'clips.3mf','clips.3mf','3mf','mesh',${plan.sourceSha256},1 FROM store`);
      await tx.insert(workspacePrinters).values({ orgId, id: printerId, kind: "moonraker", name: "Workbench",
        origin: "https://journal.example.test", workshop: { firmware: "v1", nozzle: "0.4 mm", mode: "experimental" } });
      await tx.insert(modelSets).values({ id: modelSetId, name: "Clips", orgId });
      await tx.insert(namedBuilds).values({ orgId, id: buildId, modelSetId, revision: 1, plan: BuildPlanSchema.parse({
        name: "Clips", baseline: 0, requirements: [{ id: part, name: "Clip", kind: "part", quantity: 2, have: 0 }],
      }) });
    });
  });
  afterAll(async () => {
    config.trustedProxyHeaders = proxy;
    for (const id of [orgId, other]) await db.delete(organizations).where(eq(organizations.id, id));
    for (const id of [owner, viewer, outsider]) await db.delete(users).where(eq(users.id, id));
    await pool.end();
  });

  it("counts a failure, partial print and reviewed retry once across service and a rebuild", async () => {
    const schedule = { printerId, name: "Check nozzle", intervalDays: 7, printHours: 2, materialGrams: 30,
      warningKind: "error", checklist: ["Check flow"], parts: ["Nozzle"], consumables: ["Brush"] };
    const { id: scheduleId } = await call<{ id: string }>(service + "/schedules", "POST", schedule);
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE printer_service_schedules SET created_at=now()-interval '8 days'
      WHERE org_id=${orgId} AND id=${scheduleId}`));
    const queue = await queuePlate(1, 2);
    const start = (id: string) => call<{ dispatchVersion: string }>("/print-queue/" + id, "PATCH", { status: "printing" });
    const pause = service + "/printers/" + printerId + "/pause";
    const record = async (id: string, grams: number, wasteGrams: number) => {
      await call(guide + "/materials", "POST", { attemptId: id, currency: "USD",
        spools: [{ filamentId: null, name: "PLA Blue", grams, wasteGrams, pricePerKg: 20, source: "manual" }] });
    };
    for (const status of ["failed", "partial"]) {
      if (status === "partial") await call("/print-queue/" + queue, "PATCH", { status: "queued" });
      await start(queue);
      const [attempt] = await withOrgTx(orgId, tx => tx.select().from(buildAttempts).where(eq(buildAttempts.orgId, orgId))
        .orderBy(sql`number DESC`));
      if (status === "partial") await call(pause, "PUT", { paused: true });
      await call(guide + "/outcome", "POST", { status, attemptId: attempt!.id,
        usable: status === "partial" ? [{ part, quantity: 1 }] : undefined });
      await record(attempt!.id, status === "partial" ? 20 : 10, 10);
    }
    await withOrgTx(orgId, async tx => {
      await tx.execute(sql`UPDATE build_attempts SET run_started_at=now()-(4-number)*interval '1 hour',
        run_ended_at=now()-(3-number)*interval '1 hour' WHERE org_id=${orgId}`);
      await tx.execute(sql`INSERT INTO printer_events(org_id,printer_id,kind,happened_at,event_key)
        VALUES (${orgId},${printerId},'error',now(),'nozzle')`);
    });
    const due = await call<MaintenanceBoard>(service);
    expect(due.dueCount).toBe(1);
    expect(due.schedules[0]).toMatchObject({ hoursSinceService: 2, gramsSinceService: 30 });
    expect(due.schedules[0]!.reasons).toHaveLength(4);
    const retry = await queuePlate(1);
    expect((await request("/print-queue/" + retry, "PATCH", { status: "printing" })).status).toBe(409);
    const log = { printerId, scheduleId, at: new Date().toISOString(), kind: "service", notes: "Cleaned", details: {} };
    expect((await request(service + "/logs", "POST", { ...log, completed: [] })).status).toBe(409);
    await call(service + "/logs", "POST", { ...log, completed: ["Check flow"] });
    expect((await call<MaintenanceBoard>(service)).dueCount).toBe(0);
    await call(pause, "PUT", { paused: false });
    const { dispatchVersion } = await start(retry);
    const now = new Date();
    const [job] = await withOrgTx(orgId, tx => tx.insert(printerJobs).values({ orgId, printerId, deviceKey: randomUUID(),
      filename: "clips.gcode", state: "complete", startedAt: now, lastSeenAt: now, endedAt: new Date(+now + 900000),
      setup: { nozzle: "0.4 mm", firmware: "v2" } }).returning());
    await call("/workshop/jobs/" + job!.id + "/review", "POST", { queueId: retry, version: dispatchVersion,
      expectedLastSeenAt: now.toISOString(), outcome: "done" });
    const [attempt] = await withOrgTx(orgId, tx => tx.select().from(buildAttempts).where(eq(buildAttempts.queueId, retry)));
    await record(attempt!.id, 10, 0);
    await withOrgTx(orgId, async tx => {
      await tx.update(workspacePrinters).set({ disconnected: true, workshop: { nozzle: "0.8 mm" } })
        .where(eq(workspacePrinters.orgId, orgId));
      await tx.execute(sql`UPDATE file_entries SET sha256=${"b".repeat(64)} WHERE org_id=${orgId}`);
    });
    const history = await call<Journal>(journal);
    expect(history.items.map(item => item.outcome)).toEqual(["done", "partial", "failed"]);
    expect(history.items[0]).toMatchObject({ revision: plan.sourceSha256, setup: { firmware: "v2" }, plan, seconds: 900 });
    expect(history.items[2]).toMatchObject({ estimatedGrams: 42, estimatedSeconds: 6600, grams: 10 });
    expect(history.items[1]?.setup?.firmware).toBe("v1");
    expect(journalTotals(history.items)).toMatchObject({ count: 3, successes: 1, parts: { value: 2 }, grams: { value: 40 },
      seconds: { value: 8100 }, waste: { value: 20 }, perPart: 0.4 });
    expect((await call<MaintenanceBoard>(service)).schedules[0]).toMatchObject({ due: false, gramsSinceService: 10 });
    // Reviews recorded before these migrations still refer to their exact
    // queue item. Simulate the missing link on upgrade.
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE printer_jobs SET attempt_id=NULL, file_snapshot=NULL
      WHERE org_id=${orgId} AND id=${job!.id}`));
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE build_attempts SET run_snapshot=NULL
      WHERE org_id=${orgId} AND status='failed'`));
    const upgraded = (await call<Journal>(journal)).items;
    expect(upgraded.map(r => r.key)).toEqual(history.items.map(r => r.key));
    expect(upgraded[0]).toMatchObject({ printerName: "Workbench" });
    expect(upgraded[2]).toMatchObject({ filename: "clips.3mf", revision: null, setup: null, plan: null });
    await call(service + "/schedules/" + scheduleId, "DELETE", {});
    const retained = await call<MaintenanceBoard>(service);
    expect(retained.schedules).toHaveLength(0);
    expect(retained.logs[0]).toMatchObject({ completed: ["Check flow"], notes: "Cleaned" });
    await withOrgTx(orgId, async tx => {
      await tx.execute(sql`UPDATE printer_jobs SET attempt_id=${attempt!.id} WHERE org_id=${orgId} AND id=${job!.id}`);
      await tx.delete(buildAttempts).where(eq(buildAttempts.id, attempt!.id));
    });
    const surviving = (await call<Journal>(journal)).items;
    expect(surviving).toHaveLength(3);
    const key = "job:" + job!.id;
    expect(surviving.find(r => r.key === key)).toMatchObject({ seconds: 900, printerId });
    const path = journal + "/" + encodeURIComponent(key);
    await call(path, "PUT", { version: null, note: { tags: [], failure: "", fix: "", notes: "Kept",
      energyKwh: null, energySource: "measured" } });
    const body = new FormData();
    const png = await sharp({ create: { width: 6, height: 6, channels: 3, background: "red" } }).png().toBuffer();
    body.set("photo", new Blob([new Uint8Array(png)], { type: "image/png" }), "kept.png");
    await call(path + "/photos", "POST", body);
    const saved = (await call<Journal>(journal)).items.find(r => r.key === key);
    expect(saved?.note.notes).toBe("Kept");
    expect(saved?.photos).toHaveLength(1);
  });

  it("corrects a manual run and preserves the material after removing the spool", async () => {
    const [spool] = await withOrgTx(orgId, tx => tx.insert(filaments).values({
      orgId, brand: "Sample", material: "PETG", colorName: "Blue", colorHex: "#0000ff",
    }).returning());
    const { id } = await call<{ id: string }>("/print-runs", "POST", { fileEntryId: fileId, printerName: "A", status: "failed" });
    const read = async () => (await call<Journal>(journal)).items.find(r => r.key === "run:" + id);
    const original = await read();
    expect(original?.revision).toMatch(/^[ab]{64}$/);
    const legacy = await call<{ id: string }>("/print-runs", "POST", { fileEntryId: fileId, filamentId: spool!.id, status: "succeeded" });
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE print_runs SET run_snapshot=NULL WHERE org_id=${orgId} AND id=${legacy.id}`));
    expect((await call<Journal>(journal)).items.find(r => r.key === "run:" + legacy.id))
      .toMatchObject({ filename: "clips.3mf", material: "PETG", revision: null, setup: null });
    await call("/print-runs/" + id, "PATCH", { printerName: "B", filamentId: spool!.id });
    await withOrgTx(orgId, tx => tx.delete(filaments).where(eq(filaments.id, spool!.id)));
    expect(await read()).toMatchObject({ printerName: "B", material: "PETG", revision: original!.revision });
    await call("/print-runs/" + id, "PATCH", { printerName: null, filamentId: null });
    expect(await read()).toMatchObject({ printerName: null, material: null });
  });

  it("keeps standalone retries after queue removal and merges a review only into its own run", async () => {
    const [item] = await withOrgTx(orgId, tx => tx.insert(printQueueItems).values({
      orgId, fileEntryId: fileId, notes: "Separate retry",
    }).returning());
    const path = "/print-queue/" + item!.id;
    for (const status of ["printing", "failed", "queued"]) await call(path, "PATCH", { status });
    const { dispatchVersion } = await call<{ dispatchVersion: string }>(path, "PATCH", { status: "printing" });
    const now = new Date();
    const [job] = await withOrgTx(orgId, tx => tx.insert(printerJobs).values({ orgId, printerId, deviceKey: randomUUID(),
      filename: "clips.gcode", state: "complete", startedAt: now, lastSeenAt: now, endedAt: now,
      setup: { nozzle: "0.5 mm" } }).returning());
    await call("/workshop/jobs/" + job!.id + "/review", "POST", { queueId: item!.id, version: dispatchVersion,
      expectedLastSeenAt: now.toISOString(), outcome: "done" });
    await call(path, "DELETE");
    const { items } = await call<Journal>(journal);
    const standalone = items.filter(i => i.originalNotes === "Separate retry");
    expect(standalone).toHaveLength(2);
    expect(standalone.find(i => i.outcome === "done")).toMatchObject({ printerId, setup: { nozzle: "0.5 mm" } });
    expect(standalone.find(i => i.outcome === "failed")).toMatchObject({ printerId: null });
    expect(items.some(i => i.key === "job:" + job!.id)).toBe(false);
  });

  it("isolates notes and photos, checks versions and bounds image uploads", async () => {
    const [run] = await withOrgTx(orgId, tx => tx.insert(printRuns).values({ orgId, status: "failed",
      fileEntryId: fileId, printerName: "Workbench", durationSeconds: 360, notes: "First layer" }).returning());
    const key = "run:" + run!.id;
    const path = journal + "/" + encodeURIComponent(key);
    const edit = { version: null, note: { tags: ["experiment"], failure: "Lift", fix: "Relevel",
      notes: "Corner", energyKwh: 0.2, energySource: "measured" } };
    expect((await request(path, "PUT", edit, viewer)).status).toBe(403);
    expect((await request(path, "PUT", edit, outsider)).status).toBe(404);
    expect((await request(service + "/printers/" + printerId + "/pause", "PUT", { paused: true }, viewer)).status).toBe(403);
    await call(path, "PUT", edit);
    expect((await request(path, "PUT", edit)).status).toBe(409);
    const photos = path + "/photos";
    const upload = (bytes: Uint8Array<ArrayBuffer>) => {
      const body = new FormData();
      body.set("photo", new Blob([bytes], { type: "image/png" }), "print.png");
      return request(photos, "POST", body);
    };
    expect((await upload(new Uint8Array([1,2,3]))).status).toBe(400);
    const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: "blue" } }).png().toBuffer();
    const results = await Promise.all(Array.from({ length: 5 }, () => upload(new Uint8Array(png))));
    expect(results.map(r => r.status).sort()).toEqual([201,201,201,201,409]);
    const item = (await call<Journal>(journal)).items.find(r => r.key === key)!;
    expect(item).toMatchObject({ note: edit.note, filename: "clips.3mf", printerId: null, seconds: 360 });
    expect(item.photos).toHaveLength(4);
    const photo = photos + "/" + item.photos[0];
    expect((await request(photo, "GET", undefined, outsider)).status).toBe(404);
    expect((await request(photo, "DELETE", {}, outsider)).status).toBe(404);
    expect((await request(photo, "GET", undefined, viewer)).headers.get("Content-Type")).toBe("image/jpeg");
    await call(photo, "DELETE", {});
    await call(path, "PUT", { ...edit, version: item.version });
    expect((await request(path, "PUT", { ...edit, version: item.version })).status).toBe(409);
  });
});
