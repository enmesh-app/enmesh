import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { layoutMatch, plateEvidence, type PlatePlan } from "@enmesh/shared";
import { createApp } from "../app.js";
import { config } from "../config.js";
import { db, memberships, organizations, pool, users, withOrgTx } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";

const org = randomUUID(), foreignOrg = randomUUID(), owner = randomUUID(), outsider = randomUUID();
const printerA = randomUUID(), printerB = randomUUID(), source = randomUUID(), sliced = randomUUID();
const spoolA = randomUUID(), spoolB = randomUUID(), queueA = randomUUID(), queueB = randomUUID();
const ownerEmail = `planner-${owner}@example.test`, outsiderEmail = `planner-${outsider}@example.test`;
const hash = "a".repeat(64), sliceHash = "b".repeat(64);
const profileA = { mode: "normal" as const, nozzle: "0.4 mm", material: "PETG", firmware: "1", bed: { x: 200, y: 200, z: 200 } };
const profileB = { mode: "normal" as const, nozzle: "0.6 mm", material: "PLA", firmware: "2", bed: { x: 250, y: 250, z: 250 } };
const app = createApp();
const oldProxy = config.trustedProxyHeaders;
const endpoint = "/api/v1/plate-plans";

function request(path = "", data?: object, method = "GET", foreign = false) {
  return app.request(endpoint + path, { method, headers: {
    "Remote-Email": foreign ? outsiderEmail : ownerEmail,
    "X-Enmesh-Org-Id": foreign ? foreignOrg : org,
    "Content-Type": "application/json",
  }, body: data && JSON.stringify(data) });
}
function plan(printerId: string, plateIndex: number, filamentId: string): PlatePlan {
  return {
    sourceId: source, sourceSha256: hash, plateIndex, sliceId: sliced, sliceSha256: sliceHash, slicePlate: plateIndex - 1,
    printerId, nozzle: printerId === printerA ? "0.4 mm" : "0.6 mm", material: "PETG", process: "standard",
    printerProfile: "quality", slicer: "prusaslicer", costPerKg: 25, slots: [{ slot: 0, filamentId }],
    layout: null, minutes: 40, grams: 12, hold: false, startAfter: null, startBefore: null, prerequisite: null,
  };
}
function evidence(p: PlatePlan) {
  return plateEvidence(p, { quantity: 1, filamentId: null }, [
    { id: printerA, profile: profileA }, { id: printerB, profile: profileB },
  ], [
    { id: spoolA, brand: "Test", material: "PETG", colorName: "red", colorHex: "#ff0000", remainingGrams: 400 },
    { id: spoolB, brand: "Test", material: "PLA", colorName: "blue", colorHex: "#0000ff", remainingGrams: 600 },
  ]);
}
async function board() { return (await (await request()).json()) as {
  items: { id: string; version: string; queueId: string; plan: PlatePlan; reviewed: boolean; reasons: string[] }[];
  presets: { name: string }[];
}; }

describe.skipIf(process.env.ENMESH_REQUIRE_DB_TESTS !== "1")("plate plan isolation and review", () => {
  beforeAll(async () => {
    await runMigrations();
    config.trustedProxyHeaders = true;
  });
  beforeEach(async () => {
    await db.insert(organizations).values([
      { id: org, name: "Plate fixture", slug: `plate-${org}` },
      { id: foreignOrg, name: "Other fixture", slug: `plate-${foreignOrg}` },
    ]);
    await db.insert(users).values([
      { id: owner, email: ownerEmail, name: "Maker" },
      { id: outsider, email: outsiderEmail, name: "Other" },
    ]);
    await db.insert(memberships).values([
      { orgId: org, userId: owner, role: "owner" },
      { orgId: foreignOrg, userId: outsider, role: "owner" },
    ]);
    await withOrgTx(org, tx => tx.execute(sql`
      WITH store AS (INSERT INTO storage_sources(org_id,name,kind,is_managed_inbox) VALUES
        (${org},'fixture','local_rw',true) RETURNING id)
      INSERT INTO file_entries(id,org_id,storage_source_id,relative_path,filename,format,category,sha256,plate_count,extracted_meta_json)
      SELECT ${source},${org},id,'sample.3mf','sample.3mf','3mf','mesh',${hash},2,
        '{"plates":[{"index":1,"name":"Left"},{"index":2,"name":"Right"}]}'::jsonb FROM store`));
    await withOrgTx(org, async tx => {
      const { rows: [store] } = await tx.execute<{ id: string }>(sql`SELECT id FROM storage_sources WHERE org_id=${org}`);
      await tx.execute(sql`INSERT INTO file_entries(id,org_id,storage_source_id,relative_path,filename,format,category,sha256,extracted_meta_json)
        VALUES(${sliced},${org},${store!.id},'slice.gcode','slice.gcode','gcode','gcode',${sliceHash},
          ${JSON.stringify({ gcode: { sha256: sliceHash, layerCount: 2, plates: [{}, {}] } })}::jsonb)`);
      for (const [id, setup, name, origin] of [[printerA,profileA,"Alpha","http://192.168.1.1"], [printerB,profileB,"Beta","http://192.168.1.2"]] as const)
        await tx.execute(sql`INSERT INTO workspace_printers(id,org_id,name,kind,origin,workshop)
          VALUES(${id},${org},${name},'moonraker',${origin},${JSON.stringify(setup)}::jsonb)`);
      for (const [id,material,color,hex,weight] of [[spoolA,"PETG","red","#ff0000",400],[spoolB,"PLA","blue","#0000ff",600]] as const)
        await tx.execute(sql`INSERT INTO filaments(id,org_id,brand,material,color_name,color_hex,remaining_grams)
          VALUES(${id},${org},'Test',${material},${color},${hex},${weight})`);
      for (const id of [queueA,queueB]) await tx.execute(sql`INSERT INTO print_queue_items(id,org_id,file_entry_id)
        VALUES(${id},${org},${source})`);
    });
    const a = plan(printerA, 1, spoolA), b = plan(printerB, 2, spoolB);
    expect((await request("", { queueId: queueA, version: null, plan: a, review: evidence(a) }, "PUT")).status).toBe(200);
    expect((await request("", { queueId: queueB, version: null, plan: b, review: evidence(b) }, "PUT")).status).toBe(200);
  });
  afterEach(async () => {
    await db.delete(organizations).where(eq(organizations.id, org));
    await db.delete(organizations).where(eq(organizations.id, foreignOrg));
    await db.delete(users).where(eq(users.id, owner));
    await db.delete(users).where(eq(users.id, outsider));
  });
  afterAll(async () => {
    config.trustedProxyHeaders = oldProxy;
    await pool.end();
  });

  it("blocks new assignments and keeps a reviewed plate available during and after service", async () => {
    const pause = (paused: boolean) => app.request("/api/v1/workshop/maintenance/printers/" + printerA + "/pause", {
      method: "PUT", headers: { "Remote-Email": ownerEmail, "X-Enmesh-Org-Id": org, "Content-Type": "application/json" },
      body: JSON.stringify({ paused }),
    });
    expect((await pause(true)).status).toBe(200);
    const [a, b] = (await board()).items;
    expect(a!.reasons).toContain("New assignments are paused for maintenance.");
    expect(a!.reviewed).toBe(true);
    expect(b!.reviewed).toBe(true);
    const next = plan(printerA, 2, spoolA);
    const assign = () => request("", { queueId: queueB, version: b!.version, plan: next, review: evidence(next) }, "PUT");
    expect((await assign()).status).toBe(409);
    expect((await pause(false)).status).toBe(200);
    expect((await board()).items[0]!.reviewed).toBe(true);
    expect((await assign()).status).toBe(200);
  });

  it("reviews two plates and invalidates only affected evidence", async () => {
    expect((await board()).items.map(r => r.reviewed)).toEqual([true,true]);
    await withOrgTx(org, tx => tx.execute(sql`UPDATE workspace_printers SET workshop=jsonb_set(workshop,'{nozzle}','"0.8 mm"')
      WHERE org_id=${org} AND id=${printerA}`));
    expect((await board()).items.map(r => r.reviewed)).toEqual([false,true]);
    await withOrgTx(org, tx => tx.execute(sql`DELETE FROM filaments WHERE org_id=${org} AND id=${spoolB}`));
    const rows = (await board()).items;
    expect(rows[0]!.reasons).toContain("Printer nozzle changed.");
    expect(rows[1]!.reasons).toContain("Spool missing from slot 1.");
  });

  it("keeps shopping notes independent and requests a fresh review after a physical move", async () => {
    await withOrgTx(org, tx => tx.execute(sql`UPDATE filaments SET shopping=true, stock_version=gen_random_uuid()
      WHERE org_id=${org} AND id=${spoolA}`));
    expect((await board()).items.map(r => r.reviewed)).toEqual([true, true]);
    await withOrgTx(org, tx => tx.execute(sql`UPDATE filaments SET storage='Dry box' WHERE org_id=${org} AND id=${spoolA}`));
    const rows = (await board()).items;
    expect(rows.map(r => r.reviewed)).toEqual([false, true]);
    expect(rows[0]!.reasons).toContain("Stock changed for slot 1.");
  });

  it("requires a new layout check for each edited plate and returned slice", async () => {
    const row = (await board()).items.find(r => r.queueId === queueA)!;
    const layout = { items: [{ id: randomUUID(), sourceIndex: 0, name: "Base", dimensions: { x: 10, y: 20, z: 3 },
      x: 30, y: 30, scale: 1, rotationDegrees: 0 }] };
    const edited = { ...row.plan, layout };
    const payload = { queueId: queueA, version: row.version, plan: edited, review: evidence(edited) };
    const match = layoutMatch(edited);
    for (const proof of [undefined, { ...match, slicePlate: 1 }, { ...match, sliceSha256: hash },
      { ...match, layout: { items: [{ ...layout.items[0]!, scale: 2 }] } }]) {
      expect((await request("", { ...payload, layoutMatch: proof }, "PUT")).status).toBe(409);
    }
    expect((await request("", { ...payload, layoutMatch: match }, "PUT")).status).toBe(200);
    const saved = (await board()).items.find(r => r.queueId === queueA)!;
    expect(saved.reviewed).toBe(true);
    expect((await request("", { ...payload, version: saved.version, review: null }, "PUT")).status).toBe(200);
  });

  it("rejects stale versions and foreign workspace access", async () => {
    const current = (await board()).items[0]!;
    expect((await request("", { queueId: queueA, version: randomUUID(), plan: current.plan, review: null }, "PUT")).status).toBe(409);
    expect((await request("", { queueId: queueA, version: null, plan: current.plan, review: null }, "PUT", true)).status).toBe(409);
    expect(((await (await request("", undefined, "GET", true)).json()) as { items: unknown[] }).items).toEqual([]);
  });

  it("holds, reorders and saves presets without dispatch", async () => {
    let rows = (await board()).items;
    expect((await request("/order", { id: rows[1]!.id, version: rows[1]!.version, action: "up" }, "POST")).status).toBe(200);
    rows = (await board()).items;
    expect(rows[0]!.queueId).toBe(queueB);
    expect((await request("/order", { id: rows[0]!.id, version: rows[0]!.version, action: "hold" }, "POST")).status).toBe(200);
    expect((await board()).items[0]!.plan.hold).toBe(true);
    const p = plan(printerA, 1, spoolA);
    expect((await request("/presets", { name: "PETG test", setup: { printerId: p.printerId, nozzle: p.nozzle,
      material: p.material, process: p.process, printerProfile: p.printerProfile, slicer: p.slicer,
      costPerKg: p.costPerKg, slots: [] } }, "PUT")).status).toBe(200);
    expect((await board()).presets.map(v => v.name)).toContain("PETG test");
  });

  it("records the exact selected setup when confirming a successful job", async () => {
    const current = (await board()).items.find(row => row.queueId === queueA)!;
    const setup = { ...current.plan, process: "Precision" };
    const fresh = evidence(setup);
    expect((await request("", { queueId: queueA, version: current.version, plan: setup, review: fresh }, "PUT")).status).toBe(200);
    const reviewed = (await board()).items.find(row => row.queueId === queueA)!;
    expect(reviewed.reviewed).toBe(true);
    const job = randomUUID();
    const lastSeen = new Date("2026-12-20T12:30:00.000Z");
    const { rows: [item] } = await withOrgTx(org, tx => tx.execute<{ dispatch_version: string }>(sql`
      UPDATE print_queue_items SET status='printing' WHERE id=${queueA} AND org_id=${org}
      RETURNING dispatch_version`));
    await withOrgTx(org, tx => tx.execute(sql`
      INSERT INTO printer_jobs(id,org_id,printer_id,device_key,state,started_at,last_seen_at)
      VALUES (${job},${org},${printerA},${"test-" + job},'complete',${lastSeen},${lastSeen})`));
    const review = (version: string) => app.request(`/api/v1/workshop/jobs/${job}/review`, {
      method: "POST", headers: { "Remote-Email": ownerEmail, "X-Enmesh-Org-Id": org,
        "Content-Type": "application/json" },
      body: JSON.stringify({ outcome: "done", queueId: queueA, version: item!.dispatch_version,
        plateVersion: version, expectedLastSeenAt: lastSeen.toISOString() }),
    });
    expect((await review(randomUUID())).status).toBe(409);
    expect((await review(reviewed.version)).status).toBe(200);
    const last = await request(`/last/${source}/1`);
    expect(last.status).toBe(200);
    const body = await last.json() as { last: { printerId: string; plan: PlatePlan } };
    expect(body.last.printerId).toBe(printerA);
    expect(body.last.plan.sliceSha256).toBe(sliceHash);
    expect(body.last.plan.process).toBe("Precision");
  });

  it("rejects a saved review after its assigned spool disappears", async () => {
    await withOrgTx(org, tx => tx.execute(sql`DELETE FROM filaments WHERE org_id=${org} AND id=${spoolB}`));
    const saved = (await board()).items.find(row => row.queueId === queueB)!;
    expect(saved.reviewed).toBe(false);
    const job = randomUUID();
    const seen = new Date("2026-12-20T13:00:00.000Z");
    const { rows: [item] } = await withOrgTx(org, tx => tx.execute<{ dispatch_version: string }>(sql`
      UPDATE print_queue_items SET status='printing' WHERE id=${queueB} AND org_id=${org}
      RETURNING dispatch_version`));
    await withOrgTx(org, tx => tx.execute(sql`
      INSERT INTO printer_jobs(id,org_id,printer_id,device_key,state,started_at,last_seen_at)
      VALUES (${job},${org},${printerB},${"test-" + job},'complete',${seen},${seen})`));
    const result = await app.request(`/api/v1/workshop/jobs/${job}/review`, {
      method: "POST", headers: { "Remote-Email": ownerEmail, "X-Enmesh-Org-Id": org,
        "Content-Type": "application/json" },
      body: JSON.stringify({ outcome: "done", queueId: queueB, version: item!.dispatch_version,
        plateVersion: saved.version, expectedLastSeenAt: seen.toISOString() }),
    });
    expect(result.status).toBe(409);
  });

  it("rejects wrong slice plate and unindexed slice when saving a reviewed setup", async () => {
    const current = (await board()).items.find(row => row.queueId === queueA)!;
    const reviewedPlan = { ...current.plan, slicePlate: 2 };
    const fresh = evidence(reviewedPlan);
    expect((await request("", { queueId: queueA, version: current.version, plan: reviewedPlan,
      review: fresh }, "PUT")).status).toBe(409);
    await withOrgTx(org, tx => tx.execute(sql`UPDATE file_entries SET extracted_meta_json='{}'::jsonb
      WHERE id=${sliced} AND org_id=${org}`));
    const refreshed = (await board()).items.find(row => row.queueId === queueA)!;
    expect(refreshed.reviewed).toBe(false);
    expect((await request("", { queueId: queueA, version: refreshed.version, plan: refreshed.plan,
      review: fresh }, "PUT")).status).toBe(409);
  });

  it("rejects stale review inputs, cycles and simultaneous edits without changing the queue", async () => {
    const [a, b] = (await board()).items;
    const save = (row: NonNullable<typeof a>, prerequisite: string | null, review = evidence(row.plan)) =>
      request("", { queueId: row.queueId, version: row.version, plan: { ...row.plan, prerequisite }, review }, "PUT");
    expect((await save(a!, null, { ...evidence(a!.plan), quantity: 9 })).status).toBe(409);
    const results = await Promise.all([save(a!, queueB), save(a!, queueB)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await save(b!, queueA)).status).toBe(409);
    const rows = await withOrgTx(org, tx => tx.execute(sql`SELECT status, dispatch_state FROM print_queue_items
      WHERE org_id=${org}`));
    expect(rows.rows).toEqual(Array(2).fill({ status: "queued", dispatch_state: null }));
  });

  it("invalidates a changed source and an out-of-range plate in a single-plate slice", async () => {
    await withOrgTx(org, async tx => {
      await tx.execute(sql`UPDATE file_entries SET extracted_meta_json=jsonb_set(extracted_meta_json,'{gcode,plates}','[{}]')
        WHERE id=${sliced} AND org_id=${org}`);
    });
    expect((await board()).items.map(r => r.reviewed)).toEqual([true, false]);
    await withOrgTx(org, tx => tx.execute(sql`UPDATE file_entries SET sha256=${"c".repeat(64)}
      WHERE id=${source} AND org_id=${org}`));
    expect((await board()).items.every(r => r.reasons.includes("Source version changed."))).toBe(true);
  });

  it("does not confirm success for a print still reported as active", async () => {
    const job = randomUUID();
    const seen = new Date("2026-12-20T13:30:00.000Z");
    await withOrgTx(org, tx => tx.execute(sql`
      INSERT INTO printer_jobs(id,org_id,printer_id,device_key,state,started_at,last_seen_at)
      VALUES (${job},${org},${printerA},${"test-" + job},'printing',${seen},${seen})`));
    const result = await app.request(`/api/v1/workshop/jobs/${job}/review`, {
      method: "POST", headers: { "Remote-Email": ownerEmail, "X-Enmesh-Org-Id": org,
        "Content-Type": "application/json" },
      body: JSON.stringify({ outcome: "done", expectedLastSeenAt: seen.toISOString() }),
    });
    expect(result.status).toBe(409);
  });
});
