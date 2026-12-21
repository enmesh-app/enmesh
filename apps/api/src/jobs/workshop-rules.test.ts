import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { config } from "../config.js";
import { db, pool, withOrgTx, workspacePrinters } from "../db/index.js";
import { applySpools } from "../integrations/spoolman.js";
import { runMigrations } from "../db/migrate.js";
import { ruleRoutes } from "../routes/workshop-rules.js";
import { runWorkshopRulesOnce } from "./workshop-rules.js";

const org = randomUUID(), user = randomUUID(), foreign = randomUUID();
const printer = randomUUID(), stored = randomUUID(), spool = randomUUID();
const app = new Hono();
app.route("/api/v1/workshop-rules", ruleRoutes);
const headers = { "Remote-Email": "rules-" + user + "@example.test", "X-Enmesh-Org-Id": org, "Content-Type": "application/json" };
async function request(path: string, method = "GET", body?: object) {
  return app.request("/api/v1/workshop-rules" + (path === "/" ? "" : path), { method, headers, body: body && JSON.stringify(body) });
}
async function call(path: string, method = "GET", body?: object) {
  const result = await request(path, method, body);
  const value = JSON.parse(await result.text().then(text => { if (!text.startsWith("{")) throw Error(path + " " + result.status + " " + text); return text; }));
  expect(result.ok, JSON.stringify(value)).toBe(true);
  return value as any;
}
const old = config.trustedProxyHeaders;
describe.skipIf(process.env.ENMESH_REQUIRE_DB_TESTS !== "1")("workshop rules", () => {
  beforeAll(async () => {
    await runMigrations();
    config.trustedProxyHeaders = true;
    await db.execute(sql`INSERT INTO organizations(id,name,slug) VALUES (${org}::uuid,'Rules',${org}::text),(${foreign}::uuid,'Other',${foreign}::text)`);
    await db.execute(sql`INSERT INTO users(id,name,email) VALUES (${user},'Maker',${headers["Remote-Email"]})`);
    await db.execute(sql`INSERT INTO memberships(org_id,user_id,role) VALUES (${org}::uuid,${user},'owner')`);
    await withOrgTx(org, async tx => {
      await tx.execute(sql`INSERT INTO workspace_printers(id,org_id,kind,name,origin,workshop)
        VALUES (${printer}::uuid,${org}::uuid,'moonraker','Desk','https://desk.test','{"group":"Personal","mode":"normal"}'),
        (${stored}::uuid,${org}::uuid,'moonraker','Stored','https://stored.test','{"group":"Personal","mode":"stored"}')`);
      await tx.execute(sql`INSERT INTO filaments(id,org_id,brand,material,color_name,color_hex,remaining_grams)
        VALUES (${spool}::uuid,${org}::uuid,'Sample','PLA','Blue','#0000ff',120)`);
    });
  });
  afterAll(async () => {
    config.trustedProxyHeaders = old;
    await db.execute(sql`DELETE FROM organizations WHERE id IN (${org}::uuid,${foreign}::uuid)`);
    await db.execute(sql`DELETE FROM users WHERE id=${user}`);
    await pool.end();
  });
  it("previews group exclusions, turns off together, and emits one effect for a threshold crossing", async () => {
    const initial = await call("/");
    expect(initial.enabled).toBe(false);
    const bed = await call("/", "POST", { name: "Cool bed", kind: "bed-cooled", group: "Personal", threshold: 40 });
    const preview = await call("/" + bed.id + "/preview", "POST");
    expect(preview.affected.map((r: any) => r.id)).toEqual([printer]);
    expect(preview.excluded).toMatchObject([{ id: stored, reason: "Stored" }]);
    const all = await call("/", "POST", { name: "All beds", kind: "bed-cooled", group: null, threshold: 20 });
    expect((await call("/" + all.id + "/preview", "POST")).affected.map((r: any) => r.id)).toEqual([printer]);
    const low = await call("/", "POST", { name: "Buy filament", kind: "low-stock", group: null, threshold: 100 });
    await withOrgTx(org, tx => tx.execute(sql`INSERT INTO printer_observations(printer_id,org_id,status,polled_at)
      VALUES (${printer}::uuid,${org}::uuid,'{"state":"printing","bedC":60}',clock_timestamp())`));
    await call("/settings", "PUT", { enabled: true });
    expect(await runWorkshopRulesOnce(org)).toBe(0);
    await withOrgTx(org, tx => tx.execute(sql`UPDATE printer_observations SET status='{"state":"idle","bedC":30}',
      polled_at=clock_timestamp() WHERE org_id=${org}::uuid AND printer_id=${printer}::uuid`));
    await withOrgTx(org, tx => tx.execute(sql`UPDATE filaments SET remaining_grams=80,stock_version=gen_random_uuid()
      WHERE org_id=${org}::uuid AND id=${spool}::uuid`));
    expect(await runWorkshopRulesOnce(org)).toBe(2);
    expect(await runWorkshopRulesOnce(org)).toBe(0);
    const board = await call("/");
    expect(board.results.map((r: any) => r.kind).sort()).toEqual(["bed-cooled","low-stock"]);
    await withOrgTx(org, tx => tx.execute(sql`UPDATE printer_observations
      SET status='{"state":"idle","bedC":15}',polled_at=now()-interval '10 minutes'
      WHERE org_id=${org}::uuid AND printer_id=${printer}::uuid`));
    expect(await runWorkshopRulesOnce(org)).toBe(0);
    await call("/results/" + board.results[0].seq + "/complete", "POST");
    await call("/settings", "PUT", { enabled: false });
    await withOrgTx(org, tx => tx.execute(sql`UPDATE filaments SET remaining_grams=130,stock_version=gen_random_uuid()
      WHERE org_id=${org}::uuid AND id=${spool}::uuid`));
    expect(await runWorkshopRulesOnce(org)).toBe(0);
    await call("/settings", "PUT", { enabled: true });
    expect(await runWorkshopRulesOnce(org)).toBe(0);
    await call("/" + low.id, "DELETE");
    expect((await call("/")).results).toHaveLength(2);
    expect((await request("/" + low.id + "/preview", "POST", undefined)).status).toBe(404);
    await call("/" + bed.id, "DELETE");
    await call("/" + all.id, "DELETE");
    await call("/settings", "PUT", { enabled: false });
  });

  it("excludes OctoPrint job status from cooling reminders", async () => {
    const id = randomUUID();
    await withOrgTx(org, tx => tx.execute(sql`INSERT INTO workspace_printers(id,org_id,kind,name,origin)
      VALUES (${id}::uuid,${org}::uuid,'octoprint','Bench','https://bench.test')`));
    const rule = await call("/", "POST", { name: "All printers", kind: "bed-cooled", group: null, threshold: 35 });
    const preview = await call("/" + rule.id + "/preview", "POST");
    expect(preview.excluded).toContainEqual(expect.objectContaining({ id, reason: "No bed temperature in job status" }));
    await call("/" + rule.id, "DELETE");
    await withOrgTx(org, tx => tx.execute(sql`DELETE FROM workspace_printers WHERE org_id=${org}::uuid AND id=${id}::uuid`));
  });

  it.each(["spoolman", "filaman"] as const)("detects repeated crossings from %s snapshots", async kind => {
    const [source] = await withOrgTx(org, tx => tx.insert(workspacePrinters).values({
      orgId: org, name: kind, kind, origin: "https://" + kind + ".test",
    }).returning());
    const rule = await call("/", "POST", { name: kind, kind: "low-stock", group: null, threshold: 100 });
    await call("/settings", "PUT", { enabled: true });
    let revision = source!.syncRevision;
    async function sync(grams: number | null) {
      const spools = grams === null ? [] : [{ id: 7, filament: { material: "PETG" }, remaining_weight: grams }];
      expect(await applySpools({ ...source!, syncRevision: revision++ }, spools)).toEqual({ synced: spools.length });
      return runWorkshopRulesOnce(org);
    }
    expect(await sync(150)).toBe(0);
    expect(await sync(80)).toBe(1);
    const version = () => withOrgTx(org, async tx => (await tx.execute<{ stock_version: string }>(sql`
      SELECT stock_version FROM filaments WHERE org_id=${org}::uuid AND inventory_provider=${kind} AND spoolman_id=7
    `)).rows[0]!.stock_version);
    const beforeRepeat = await version();
    expect(await sync(80)).toBe(0);
    expect(await version()).toBe(beforeRepeat);
    expect(await sync(150)).toBe(0);
    expect(await sync(80)).toBe(1);
    expect(await sync(150)).toBe(0);
    expect(await sync(null)).toBe(0);
    expect(await sync(80)).toBe(0);
    await call("/" + rule.id, "DELETE");
    await call("/settings", "PUT", { enabled: false });
  });

  it("starts fresh after an outage, even if the evaluator missed the gap", async () => {
    const rule = await call("/", "POST", { name: "Desk bed", kind: "bed-cooled", group: "Personal", threshold: 40 });
    await call("/settings", "PUT", { enabled: true });
    async function read(state: string, bedC: number, ageSeconds = 0) {
      await withOrgTx(org, tx => tx.execute(sql`
        INSERT INTO printer_observations(printer_id,org_id,status,polled_at)
        VALUES (${printer}::uuid,${org}::uuid,${JSON.stringify({ state, bedC })}::jsonb,
          clock_timestamp() - ${ageSeconds} * interval '1 second')
        ON CONFLICT (printer_id) DO UPDATE SET status=excluded.status, polled_at=excluded.polled_at`));
      return runWorkshopRulesOnce(org);
    }
    expect(await read("printing", 60)).toBe(0);
    expect(await read("printing", 60, 180)).toBe(0);
    expect(await read("idle", 30)).toBe(0);
    expect(await read("printing", 60)).toBe(0);
    expect(await read("offline", 60)).toBe(0);
    expect(await read("idle", 30)).toBe(0);
    expect(await read("printing", 60)).toBe(0);
    await withOrgTx(org, tx => tx.execute(sql`UPDATE workshop_rule_samples SET sample_at=now()-interval '1 day'
      WHERE org_id=${org}::uuid AND rule_id=${rule.id}::uuid`));
    expect(await read("idle", 30)).toBe(0);
    expect(await read("printing", 60)).toBe(0);
    expect(await read("printing", 30)).toBe(0);
    expect(await read("idle", 30)).toBe(1);
    expect(await runWorkshopRulesOnce(org)).toBe(0);
    await call("/" + rule.id, "DELETE");
    await call("/settings", "PUT", { enabled: false });
  });
});
