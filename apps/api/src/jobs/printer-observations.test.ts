import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { config } from "../config.js";
import { db, organizations, pool, withOrgTx, workspacePrinters } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import { printerAdapters } from "../integrations/printers.js";
import { pollPrinterObservations as poll } from "./printer-observations.js";

const orgId = randomUUID();
// Do not claim another test workspace’s readings during a parallel suite.
const pollPrinterObservations = () => poll(orgId);
const origin = "http://192.168.19.23";
const savedOrigins = config.printerOrigins;
const printerId = randomUUID();
type State = "printing" | "idle" | "offline";
let reading: State = "printing";
let filename = "plate-ten.gcode";
let history: { jobId: string; filename: string; state: "printing" | "complete" | "interrupted";
  startedAt: string; endedAt?: string }[] = [];

describe.skipIf(process.env.ENMESH_REQUIRE_DB_TESTS !== "1")("read-only printer observations", () => {
  beforeAll(async () => {
    await runMigrations();
    await db.insert(organizations).values({ id: orgId, name: "Observation test", slug: "observation-" + orgId });
    vi.spyOn(printerAdapters.moonraker, "status").mockImplementation(async () => ({
      state: reading, filename: reading === "printing" ? filename : undefined,
    }));
    vi.spyOn(printerAdapters.moonraker, "history").mockImplementation(async () => history);
  });
  beforeEach(async () => {
    reading = "idle";
    history = [];
    filename = "plate-ten.gcode";
    await withOrgTx(orgId, tx => tx.delete(workspacePrinters).where(eq(workspacePrinters.orgId, orgId)));
    await withOrgTx(orgId, tx => tx.insert(workspacePrinters).values({
      id: printerId, orgId, kind: "moonraker", name: "Test printer", origin,
    }));
    config.printerOrigins = orgId + "=" + origin;
  });
  afterAll(async () => {
    config.printerOrigins = savedOrigins;
    vi.restoreAllMocks();
    await db.delete(organizations).where(eq(organizations.id, orgId));
    await pool.end();
  });
  async function due() {
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE printer_observations
      SET next_poll_at = now() - interval '1 second'
      WHERE org_id = ${orgId}::uuid AND printer_id = ${printerId}::uuid`));
  }
  async function rows() {
    return withOrgTx(orgId, async tx => {
      const jobs = await tx.execute<{ deviceKey: string; state: string; outcome: string | null }>(sql`
        SELECT device_key AS "deviceKey", state, outcome FROM printer_jobs
        WHERE org_id = ${orgId}::uuid AND printer_id = ${printerId}::uuid
        ORDER BY started_at, id`);
      const observation = await tx.execute<{ status: { state: string }; lastGood: { state: string };
        lastGoodAt: Date; activeJobId: string | null }>(sql`
        SELECT status, last_good AS "lastGood", last_good_at AS "lastGoodAt",
          active_job_id AS "activeJobId" FROM printer_observations
        WHERE org_id = ${orgId}::uuid AND printer_id = ${printerId}::uuid`);
      return { jobs: jobs.rows, observation: observation.rows[0]! };
    });
  }

  it("links one runout and one completion to the same attempt across a disconnect and history replay", async () => {
    const startedAt = new Date(Date.now() - 6000).toISOString();
    const live = { jobId: "42", filename, startedAt, state: "printing" as const };
    const previous = { jobId: "41", state: "complete" as const, filename,
      startedAt: "2020-01-01T01:00:00Z", endedAt: "2020-01-01T02:00:00Z" };
    const paused = { state: "paused" as const, filename, runout: true };
    const printing = { state: "printing" as const, filename };
    const offline = { state: "offline" as const };
    const complete = { state: "complete" as const };
    history = [live, previous];
    for (const status of [printing, paused, paused, offline, offline, paused, printing, complete, complete]) {
      if (status === complete) history = [{ ...live, state: "complete", endedAt: new Date().toISOString() }, previous];
      vi.mocked(printerAdapters.moonraker.status).mockResolvedValueOnce(status);
      await due();
      await pollPrinterObservations();
    }
    const { rows: events } = await withOrgTx(orgId, tx => tx.execute<{ kind: string; job: string; alert: string | null }>(sql`
      SELECT e.kind, j.device_key AS job, e.incident_id AS alert FROM printer_events e
        JOIN printer_jobs j ON j.id = e.job_id AND j.org_id = e.org_id
        WHERE e.org_id = ${orgId}::uuid AND e.printer_id = ${printerId}::uuid ORDER BY e.happened_at, e.poll_order`));
    expect(events.map(e => e.kind)).toEqual(["started", "runout", "offline", "reconnected", "resumed", "complete"]);
    expect(events.filter(e => e.alert).map(e => e.kind)).toEqual(["runout", "offline", "complete"]);
    expect([...new Set(events.map(e => e.job))]).toEqual(["native:42:" + startedAt]);
    const outbox = await withOrgTx(orgId, tx => tx.execute(sql`
      SELECT 1 FROM alert_delivery_outbox WHERE org_id = ${orgId}::uuid`));
    expect(outbox.rows).toHaveLength(0);
  });

  it("does not assign an unidentifiable finish after an outage to the previous job", async () => {
    for (const state of ["printing", "offline", "complete", "complete"] as const) {
      vi.mocked(printerAdapters.moonraker.status).mockResolvedValueOnce({ state, filename });
      await due();
      await pollPrinterObservations();
    }
    const events = await withOrgTx(orgId, tx => tx.execute(sql`
      SELECT kind FROM printer_events WHERE org_id = ${orgId}::uuid AND printer_id = ${printerId}::uuid
      ORDER BY happened_at, poll_order`));
    expect(events.rows.map(row => row.kind)).toEqual(["started", "offline", "reconnected", "unknown"]);
    expect((await rows()).jobs).toMatchObject([{ state: "uncertain" }]);
  });

  it("groups concurrent outages and excludes quiet devices and printer exceptions", async () => {
    const ids = [printerId, ...Array.from({ length: 5 }, () => randomUUID())];
    const settings = { defaults: { events: [], channels: [] }, quiet: null, rules: [
      { scope: "group", target: "Garage", events: ["offline"], channels: [] },
      { scope: "printer", target: ids[2], events: [], channels: [] },
    ] };
    await withOrgTx(orgId, async tx => {
      await tx.execute(sql`INSERT INTO printer_alert_settings (org_id, settings)
        VALUES (${orgId}::uuid, ${JSON.stringify(settings)}::jsonb)`);
      await tx.update(workspacePrinters).set({ workshop: { group: "Garage" } }).where(eq(workspacePrinters.id, printerId));
      const modes = ["normal", "normal", "stored", "off", "repair"] as const;
      for (const [i, mode] of modes.entries()) {
        const address = "http://192.168.19." + (50 + i);
        config.printerOrigins += "," + orgId + "=" + address;
        await tx.insert(workspacePrinters).values({ id: ids[i + 1]!, orgId, kind: "moonraker", name: "Printer " + i,
          origin: address, workshop: { group: "Garage", mode } });
      }
    });
    reading = "printing";
    await pollPrinterObservations();
    reading = "offline";
    for (let i = 0; i < 2; i++) {
      await withOrgTx(orgId, tx => tx.execute(sql`UPDATE printer_observations SET next_poll_at = now()
        WHERE org_id = ${orgId}::uuid`));
      await pollPrinterObservations();
    }
    const events = await withOrgTx(orgId, tx => tx.execute<{ printer: string; alert: string | null }>(sql`
      SELECT printer_id AS printer, incident_id AS alert FROM printer_events
      WHERE kind = 'offline' AND org_id = ${orgId}::uuid AND job_id IS NOT NULL`));
    expect(events.rows).toHaveLength(6);
    const sent = events.rows.filter(e => e.alert);
    expect(sent.map(e => e.printer).sort()).toEqual(ids.slice(0, 2).sort());
    expect(sent[0]?.alert).toBe(sent[1]?.alert);
    await withOrgTx(orgId, tx => tx.execute(sql`DELETE FROM printer_alert_settings WHERE org_id = ${orgId}::uuid`));
  });

  it("keeps an interrupted print open and never infers completion from idle", async () => {
    reading = "printing";
    await pollPrinterObservations();
    let result = await rows();
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.state).toBe("printing");
    expect(result.observation.lastGood.state).toBe("printing");
    reading = "offline";
    await due();
    await pollPrinterObservations();
    result = await rows();
    expect(result.observation.status.state).toBe("offline");
    expect(result.observation.lastGood.state).toBe("printing");
    expect(result.jobs[0]?.state).toBe("uncertain");
    expect(Number.isFinite(Date.parse(String(result.observation.lastGoodAt)))).toBe(true);
    reading = "idle";
    await due();
    await pollPrinterObservations();
    result = await rows();
    expect(result.jobs[0]?.state).toBe("uncertain");
    expect(result.jobs[0]?.outcome).toBeNull();
    expect(result.observation.activeJobId).toBeNull();
  });

  it("keeps one job across a brief gap in progress but separates a restarted file", async () => {
    for (const progress of [0.57, null, 0.59, null, 0.02]) {
      vi.mocked(printerAdapters.moonraker.status).mockResolvedValueOnce(progress === null
        ? { state: "offline" } : { state: "printing", progress, filename });
      await due();
      await pollPrinterObservations();
      if (progress === 0.59) expect((await rows()).jobs).toMatchObject([{ state: "printing" }]);
    }
    expect((await rows()).jobs.map(job => job.state)).toEqual(["uncertain", "printing"]);
  });

  it.each(["progress", "layer"] as const)("splits an ID-less reprint after a %s reset between live readings", async field => {
    for (const [index, value] of [98, 2].entries()) {
      await withOrgTx(orgId, tx => tx.update(workspacePrinters)
        .set({ workshop: { nozzle: index ? "0.4 mm" : "0.6 mm" } }).where(eq(workspacePrinters.id, printerId)));
      vi.mocked(printerAdapters.moonraker.status).mockResolvedValueOnce({
        state: "printing", filename, [field]: field === "progress" ? value / 100 : value,
      });
      await due();
      await pollPrinterObservations();
    }
    const result = await withOrgTx(orgId, tx => tx.execute(sql`
      SELECT state, setup FROM printer_jobs WHERE org_id = ${orgId}::uuid
        AND printer_id = ${printerId}::uuid ORDER BY state DESC`));
    expect(result.rows).toEqual([
      { state: "uncertain", setup: { nozzle: "0.6 mm" } },
      { state: "printing", setup: { nozzle: "0.4 mm" } },
    ]);
  });

  it("captures setup only on the first confirmed reading of a job found in history", async () => {
    history = [{ jobId: "already-running", filename, state: "printing", startedAt: new Date().toISOString() }];
    const setup = async () => withOrgTx(orgId, async tx => (await tx.execute(sql`
      SELECT setup, observed_live FROM printer_jobs WHERE org_id = ${orgId}::uuid
        AND printer_id = ${printerId}::uuid`)).rows);
    reading = "offline";
    await pollPrinterObservations();
    expect(await setup()).toEqual([{ setup: {}, observed_live: false }]);
    reading = "printing";
    for (const nozzle of ["0.6 mm", "0.4 mm"]) {
      await withOrgTx(orgId, tx => tx.update(workspacePrinters).set({ workshop: { nozzle } })
        .where(eq(workspacePrinters.id, printerId)));
      await due();
      await pollPrinterObservations();
      expect(await setup()).toEqual([{ setup: { nozzle: "0.6 mm" }, observed_live: true }]);
    }
  });

  it.each(["printing", "idle"] as const)("reconciles a late native start while %s without a second job", async next => {
    reading = "printing";
    await pollPrinterObservations();
    const first = (await rows()).observation.activeJobId;
    expect(first).toBeTruthy();
    reading = next;
    if (next === "idle") { await due(); await pollPrinterObservations(); }
    const startedAt = new Date(Date.now() - 7_200_000).toISOString();
    history = [{ jobId: "late", filename, state: "printing", startedAt }];
    if (reading === "printing") {
      await due(); await pollPrinterObservations();
      expect((await rows()).observation.activeJobId).toBe(first);
      expect((await rows()).jobs).toHaveLength(1);
    }
    history = [{ ...history[0]!, state: "complete", endedAt: new Date().toISOString() }];
    for (let replay = 0; replay < 2; replay++) {
      await due(); await pollPrinterObservations();
      const result = await rows();
      expect(result.observation.activeJobId).toBeNull();
      expect(result.jobs).toEqual([{ deviceKey: "native:late:" + startedAt, state: "complete", outcome: null }]);
      reading = "idle";
    }
  });

  it("replays native history without duplicate jobs or queue outcomes", async () => {
    history = [{
      jobId: "printer-job-100", filename: "plate-ten.gcode", state: "interrupted",
      startedAt: new Date(Date.now() - 10_000).toISOString(), endedAt: new Date().toISOString(),
    }];
    await due();
    await pollPrinterObservations();
    const first = await rows();
    await due();
    await pollPrinterObservations();
    const second = await rows();
    expect(second.jobs).toEqual(first.jobs);
    expect(second.jobs.every(job => job.outcome === null)).toBe(true);
  });

  it("fills in a late filename without replacing an existing print or clearing it on the next miss", async () => {
    for (const name of [undefined, filename, undefined]) {
      vi.mocked(printerAdapters.moonraker.status).mockResolvedValueOnce({ state: "printing", jobId: "42", filename: name });
      await due();
      await pollPrinterObservations();
    }
    const names = await withOrgTx(orgId, tx => tx.execute(sql`
      SELECT filename FROM printer_jobs WHERE org_id = ${orgId}::uuid AND printer_id = ${printerId}::uuid`));
    expect(names.rows).toEqual([{ filename }]);
  });

  it("records only the native result if a first sighting finishes between status and history", async () => {
    reading = "printing";
    vi.mocked(printerAdapters.moonraker.history!).mockImplementationOnce(async () => {
      history = [{ jobId: "finished", filename, state: "complete",
        startedAt: new Date(Date.now() - 120_000).toISOString(), endedAt: new Date().toISOString() }];
      return history;
    });
    await pollPrinterObservations();
    expect((await rows()).observation.activeJobId).toBeNull();
    reading = "idle";
    await due(); await pollPrinterObservations();
    expect((await rows()).jobs).toMatchObject([{ state: "complete", outcome: null }]);
  });

  it("does not hide a new print of the same file as an earlier completion", async () => {
    reading = "printing";
    history = [{ jobId: "earlier", filename, state: "complete",
      startedAt: new Date(Date.now() - 120_000).toISOString(), endedAt: new Date(Date.now() - 60_000).toISOString() }];
    await pollPrinterObservations();
    expect((await rows()).jobs.map(job => job.state)).toEqual(["complete", "printing"]);
  });

  it("keeps same-name jobs with distinct device IDs separate", async () => {
    history = [
      { jobId: "printer-job-100", filename: "plate-ten.gcode", state: "interrupted",
        startedAt: new Date(Date.now() - 60_000).toISOString(), endedAt: new Date(Date.now() - 40_000).toISOString() },
      { jobId: "printer-job-101", filename: "plate-ten.gcode", state: "complete",
        startedAt: new Date(Date.now() - 20_000).toISOString(), endedAt: new Date().toISOString() },
    ];
    await due();
    await pollPrinterObservations();
    const result = await rows();
    expect(result.jobs.filter(job => job.deviceKey.startsWith("native:"))).toHaveLength(2);
    expect(result.jobs.some(job => job.state === "uncertain")).toBe(true);
    expect(result.jobs.every(job => job.outcome === null)).toBe(true);
  });
  it("uses one row for a current native job and keeps replay time fixed", async () => {
    const startedAt = new Date(Date.now() - 8_000).toISOString();
    history = [{ jobId: "native-active-7", filename: "plate-ten.gcode",
      state: "complete", startedAt, endedAt: new Date().toISOString() }];
    reading = "idle";
    await due(); await pollPrinterObservations();
    const before = await rows();
    history = [{ jobId: "native-active-7", filename: "plate-ten.gcode",
      state: "complete", startedAt, endedAt: history[0]!.endedAt }];
    await due(); await pollPrinterObservations();
    const after = await rows();
    expect(after.jobs).toEqual(before.jobs);
    history = [{ jobId: "native-active-8", filename: "plate-ten.gcode",
      state: "printing", startedAt: new Date().toISOString() }];
    reading = "printing";
    await due(); await pollPrinterObservations();
    const current = await rows();
    expect(current.jobs.filter(job => job.deviceKey.startsWith("poll:"))).toHaveLength(0);
    expect(current.jobs.filter(job => job.deviceKey.startsWith("native:native-active-8"))).toHaveLength(1);
  });
  it("polls more than one page of configured printers in a cycle", async () => {
    const others = Array.from({ length: 13 }, (_, i) => ({
      id: randomUUID(), orgId, kind: "moonraker" as const,
      name: "Mixed printer " + i, origin: "http://192.168.20." + (i + 20),
    }));
    await withOrgTx(orgId, tx => tx.insert(workspacePrinters).values(others));
    config.printerOrigins = [origin, ...others.map(p => p.origin)].map(value => orgId + "=" + value).join(",");
    history = [];
    reading = "idle";
    await due();
    await pollPrinterObservations();
    const count = await withOrgTx(orgId, tx => tx.execute<{ count: string }>(sql`
      SELECT count(*) FROM printer_observations WHERE org_id = ${orgId}::uuid
        AND polled_at IS NOT NULL
    `));
    expect(Number(count.rows[0]?.count)).toBe(14);
  });
  it("separates changed files without a lost-contact event", async () => {
    const target = randomUUID();
    await withOrgTx(orgId, tx => tx.insert(workspacePrinters).values({
      id: target, orgId, kind: "moonraker", name: "Change test", origin: "http://192.168.20.90",
    }));
    config.printerOrigins += "," + orgId + "=http://192.168.20.90";
    history = [];
    filename = "first-plate.gcode";
    reading = "printing";
    await pollPrinterObservations();
    filename = "second-plate.gcode";
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE printer_observations
      SET next_poll_at = now() - interval '1 second' WHERE printer_id = ${target}::uuid`));
    await pollPrinterObservations();
    const jobs = await withOrgTx(orgId, tx => tx.execute<{ state: string; filename: string }>(sql`
      SELECT state, filename FROM printer_jobs WHERE org_id = ${orgId}::uuid
        AND printer_id = ${target}::uuid ORDER BY started_at, id`));
    expect(jobs.rows).toHaveLength(2);
    expect(jobs.rows.map(job => job.filename)).toEqual(["first-plate.gcode", "second-plate.gcode"]);
    expect(jobs.rows[0]?.state).toBe("uncertain");
  });
  it("changes the active job when the device starts the same file again during a gap", async () => {
    reading = "printing";
    history = [{ jobId: "first", filename, state: "printing", startedAt: new Date(Date.now() - 60_000).toISOString() }];
    await pollPrinterObservations();
    history = [{ jobId: "second", filename, state: "printing", startedAt: new Date().toISOString() }];
    await due();
    await pollPrinterObservations();
    expect((await rows()).jobs.map(job => job.state)).toEqual(["uncertain", "printing"]);
  });

  it("does not reopen a print on stale in-progress history after losing contact", async () => {
    reading = "printing";
    history = [{ jobId: "stale", filename, state: "printing", startedAt: new Date(Date.now() - 60_000).toISOString() }];
    await pollPrinterObservations();
    for (const next of ["offline", "idle", "idle"] as const) {
      reading = next;
      await due();
      await pollPrinterObservations();
      expect((await rows()).jobs).toMatchObject([{ state: "uncertain", outcome: null }]);
    }
  });

  it("takes the current setup once and leaves review intact on history replay", async () => {
    const target = randomUUID();
    const targetOrigin = "http://192.168.20.91";
    await withOrgTx(orgId, async tx => {
      await tx.insert(workspacePrinters).values({
        id: target, orgId, kind: "moonraker", name: "Native test", origin: targetOrigin,
        workshop: { nozzle: "0.6 mm" },
      });
    });
    config.printerOrigins += "," + orgId + "=" + targetOrigin;
    filename = "native-plate.gcode";
    reading = "printing";
    const startedAt = new Date(Date.now() - 4_000).toISOString();
    history = [{ jobId: "native-current", filename, state: "printing", startedAt }];
    await pollPrinterObservations();
    const before = await withOrgTx(orgId, tx => tx.execute<{ id: string; setup: unknown; lastSeenAt: string }>(sql`
      SELECT id, setup, last_seen_at AS "lastSeenAt" FROM printer_jobs
      WHERE org_id = ${orgId}::uuid AND printer_id = ${target}::uuid`));
    expect(before.rows).toHaveLength(1);
    expect(before.rows[0]?.setup).toEqual({ nozzle: "0.6 mm" });
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE printer_jobs SET reviewed_at = now(), outcome = 'ignored'
      WHERE org_id = ${orgId}::uuid AND id = ${before.rows[0]!.id}::uuid`));
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE printer_observations
      SET next_poll_at = now() - interval '1 second' WHERE printer_id = ${target}::uuid`));
    await pollPrinterObservations();
    const after = await withOrgTx(orgId, tx => tx.execute<{ id: string; setup: unknown; lastSeenAt: string; outcome: string }>(sql`
      SELECT id, setup, last_seen_at AS "lastSeenAt", outcome FROM printer_jobs
      WHERE org_id = ${orgId}::uuid AND printer_id = ${target}::uuid`));
    expect(after.rows).toHaveLength(1);
    expect(after.rows[0]?.setup).toEqual({ nozzle: "0.6 mm" });
    expect(after.rows[0]?.outcome).toBe("ignored");
  });
});
