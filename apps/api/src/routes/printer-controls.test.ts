import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrinterCheck, PrinterDirectory, PrinterStatus } from "@enmesh/shared";
import { createApp } from "../app.js";
import { config } from "../config.js";
import { db, memberships, organizations, pool, printerActions, users, withOrgTx, workspacePrinters } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import { printerAdapters } from "../integrations/printers.js";
import * as prusa from "../integrations/prusalink.js";
import { pollPrinterObservations } from "../jobs/printer-observations.js";

const org = randomUUID(), otherOrg = randomUUID();
const people = (["owner", "admin", "member", "viewer", "owner"] as const).map((role, index) => ({
  id: randomUUID(), role, email: `print-${org}-${index}@example.test`, orgId: index === 4 ? otherOrg : org,
}));
const original = { trustedProxyHeaders: config.trustedProxyHeaders, printerOrigins: config.printerOrigins, dispatchOrigins: config.dispatchOrigins };
const origin = "http://192.168.44.21", other = "http://192.168.44.22";
const input = { name: "Custom Core", kind: "prusalink", origin };
const app = createApp();
const job: PrinterStatus = { state: "printing", jobId: "17", filename: "housing.gcode" };
let current: PrinterStatus, id: string, version: string;
const send = vi.fn<typeof prusa.controlPrusaJob>();
function call(path: string, data?: object, actor = 0, method = data ? "POST" : "GET") {
  const user = people[actor]!;
  return app.request("/api/v1/printers" + path, { method, headers: {
    "Remote-Email": user.email, "X-Enmesh-Org-Id": user.orgId, "Content-Type": "application/json",
  }, body: data && JSON.stringify(data) });
}
const device = (path: string, body?: object, actor = 0) => call("/" + id + "/" + path, body, actor);
async function checked() {
  const response = await device("check");
  expect(response.status).toBe(200);
  return await response.json() as PrinterCheck;
}
const pause = (check: PrinterCheck) => ({ version: check.version, checkedAt: check.checkedAt, confirm: true,
  action: "pause", jobId: "17", state: "printing" });
const grant = async () => {
  const res = await device("grants", { version, grants: { owner: ["pause", "resume", "cancel"], admin: [] } });
  expect(res.status).toBe(200);
  version = (await res.json() as { version: string }).version;
};
const directory = async () => (await (await call("")).json() as PrinterDirectory).items;

describe.skipIf(process.env.ENMESH_REQUIRE_DB_TESTS !== "1")("printer identity and command boundaries", () => {
  beforeAll(async () => {
    await runMigrations();
    config.trustedProxyHeaders = true;
    await db.insert(organizations).values([org, otherOrg].map(id => ({ id, name: "Fixture", slug: "control-" + id })));
    await db.insert(users).values(people.map(({ id, email }) => ({ id, email, name: "Maker" })));
    await db.insert(memberships).values(people.map(({ id, orgId, role }) => ({ userId: id, orgId, role })));
    vi.spyOn(printerAdapters.prusalink, "status").mockImplementation(async () => current);
    vi.spyOn(printerAdapters.octoprint, "status").mockResolvedValue({ state: "idle" });
    vi.spyOn(prusa, "controlPrusaJob").mockImplementation(send);
  });
  beforeEach(async () => {
    await withOrgTx(org, tx => tx.delete(workspacePrinters).where(eq(workspacePrinters.orgId, org)));
    current = job;
    send.mockReset().mockResolvedValue("acknowledged");
    config.printerOrigins = config.dispatchOrigins = org + "=" + origin + "," + org + "=" + other;
    const response = await call("", input);
    expect(response.status).toBe(201);
    ({ id, version } = await response.json() as { id: string; version: string });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    Object.assign(config, original);
    await db.delete(organizations).where(inArray(organizations.id, [org, otherOrg]));
    await db.delete(users).where(inArray(users.id, people.map(p => p.id)));
    await pool.end();
  });

  it("starts read only, rejects role and workspace mismatches and requires both allowlists", async () => {
    const [printer] = await directory();
    expect(printer?.control?.allowed).toEqual([]);
    expect(printer?.dispatchOrigin).toBeUndefined();
    expect((await device("control", pause(await checked()))).status).toBe(403);
    expect((await device("grants", { version, grants: { owner: ["start"], admin: [] } })).status).toBe(400);
    expect((await device("grants", { version, grants: { owner: [], admin: ["pause"] } }, 1)).status).toBe(403);
    await grant();
    const command = pause(await checked());
    for (const actor of [1, 2, 3, 4]) expect((await device("control", command, actor)).status).toBe(403);
    expect((await device("check", undefined, 4)).status).toBe(404);
    expect((await device("check", undefined, 3)).status).toBe(403);
    config.dispatchOrigins = "";
    expect((await device("control", command)).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects old readings, a different native job with the same filename, and state changes", async () => {
    await grant();
    const command = pause(await checked());
    const old = new Date(Date.now() - 65_000).toISOString();
    await withOrgTx(org, tx => tx.update(workspacePrinters).set({ inspection: {
      checkedAt: old, userId: people[0]!.id, status: job,
    } }).where(eq(workspacePrinters.id, id)));
    expect((await device("control", { ...command, checkedAt: old })).status).toBe(409);
    expect((await device("control", { ...command, checkedAt: new Date().toISOString() })).status).toBe(409);
    const fresh = pause(await checked());
    for (current of [{ ...job, jobId: "18" }, { ...job, state: "paused" }, { state: "offline" }] as PrinterStatus[]) {
      expect((await device("control", fresh)).status).toBe(409);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("records one acknowledgment for concurrent confirmations and never replays a check", async () => {
    await grant();
    const command = pause(await checked());
    const responses = await Promise.all([device("control", command), device("control", command)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await device("control", command)).status).toBe(409);
    expect(send).toHaveBeenCalledOnce();
    expect((await checked()).history).toMatchObject([{ action: "pause", jobId: "17", outcome: "acknowledged" }]);
  });

  it("keeps a lost response exclusive until an operator checks the device and verifies the current job", async () => {
    await grant();
    send.mockRejectedValueOnce(new Error("lost response"));
    expect((await device("control", pause(await checked()))).status).toBe(502);
    const check = await checked();
    const requestId = check.history[0]!.id;
    expect(check.history[0]).toMatchObject({ outcome: "unknown", recoverable: true });
    expect((await device("control", pause(check))).status).toBe(409);
    const input = { version, requestId, checkedAt: check.checkedAt, confirm: true };
    expect((await device("reconcile", input, 3)).status).toBe(403);
    current = { state: "offline" };
    expect((await device("reconcile", input)).status).toBe(409);
    current = { ...job, jobId: "19" };
    expect((await device("reconcile", input)).status).toBe(409);
    expect((await device("reconcile", { ...input, checkedAt: (await checked()).checkedAt })).status).toBe(409);
    current = { ...job, filename: "replacement.gcode" };
    expect((await device("reconcile", { ...input, checkedAt: (await checked()).checkedAt })).status).toBe(409);
    current = { ...job, state: "paused" };
    expect((await device("reconcile", { ...input, checkedAt: (await checked()).checkedAt })).status).toBe(200);
    expect((await checked()).history[0]?.outcome).toBe("checked");
    const [record] = await withOrgTx(org, tx => tx.select().from(printerActions).where(eq(printerActions.id, requestId)));
    expect(record).toMatchObject({ outcome: "unknown", checkedBy: people[0]!.id });
    expect(send).toHaveBeenCalledOnce();
  });

  it("holds abandoned requests until the send window expires and never retries them", async () => {
    const requestId = randomUUID();
    await withOrgTx(org, tx => tx.insert(printerActions).values({
      id: requestId, orgId: org, printerId: id, connectionVersion: version,
      actorId: people[0]!.id, jobId: "17", action: "pause",
    }));
    const first = await checked();
    expect(first.history[0]?.recoverable).toBe(false);
    expect((await device("reconcile", { requestId, version, checkedAt: first.checkedAt, confirm: true })).status).toBe(409);
    expect((await call("/" + id, undefined, 0, "DELETE")).status).toBe(409);
    await withOrgTx(org, tx => tx.update(printerActions).set({ requestedAt: new Date(Date.now() - 180_000) })
      .where(eq(printerActions.id, requestId)));
    const second = await checked();
    expect(second.history[0]?.recoverable).toBe(true);
    expect((await device("reconcile", { requestId, version, checkedAt: second.checkedAt, confirm: true })).status).toBe(200);
    expect((await checked()).history[0]?.outcome).toBe("checked");
    expect(send).not.toHaveBeenCalled();
  });

  it("requires explicit identity confirmation and preserves notes and jobs across controller changes", async () => {
    await grant();
    const prior = pause(await checked());
    await withOrgTx(org, async tx => {
      await tx.execute(sql`UPDATE workspace_printers SET workshop='{"notes":"custom rails"}'::jsonb WHERE org_id=${org} AND id=${id}`);
      await tx.execute(sql`INSERT INTO printer_jobs (org_id,printer_id,device_key,state,started_at,last_seen_at)
        VALUES (${org},${id},'poll:original','printing',now(),now())`);
    });
    const connection = { name: "New name", kind: "octoprint", origin: other };
    expect((await call("/test", connection)).status).toBe(200);
    expect(await directory()).toHaveLength(1);
    expect((await device("reconnect", { version, connection })).status).toBe(400);
    expect((await device("reconnect", { version, connection, confirmSamePrinter: true })).status).toBe(200);
    expect((await device("control", prior)).status).toBe(403);
    const [saved] = await directory();
    expect(saved).toMatchObject({ id, name: "New name", kind: "octoprint", control: { supported: [], allowed: [] } });
    const updated = saved!.control!.version;
    expect((await device("grants", { version: updated, grants: { owner: ["cancel"], admin: [] } })).status).toBe(409);
    await pollPrinterObservations(org);
    const read = await withOrgTx(org, tx => tx.execute(sql`SELECT p.workshop->>'notes' AS notes, j.state, o.status->>'state' AS reading
      FROM workspace_printers p JOIN printer_jobs j ON p.id=j.printer_id AND p.org_id=j.org_id
      JOIN printer_observations o ON o.printer_id=p.id AND o.org_id=p.org_id WHERE p.org_id=${org} AND p.id=${id}`));
    expect(read.rows[0]).toMatchObject({ notes: "custom rails", state: "uncertain", reading: "idle" });
    expect((await call("/" + id, undefined, 0, "DELETE")).status).toBe(200);
    expect((await device("status")).status).toBe(404);
    const [disconnected] = await directory();
    expect(disconnected?.control?.disconnected).toBe(true);
    expect((await device("reconnect", { version: disconnected!.control!.version, connection, confirmSamePrinter: true })).status).toBe(200);
    expect((await directory())[0]?.id).toBe(id);
    expect(send).not.toHaveBeenCalled();
  });
});
