import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RERANK_SHORTLIST_LIMIT, type FetchLike, type SystemOneRequestBody } from "../ai/typesafe.js";
import { licensePdf } from "../test/license-pdf.js";
import * as inventory from "../integrations/spoolman.js";
import { printerAdapters } from "../integrations/printers.js";
import { createApp } from "../app.js";
import { generateApiKey } from "../auth/better-auth.js";
import { config } from "../config.js";
import { BuildPlanSchema, PACK_ROLE_PAGE_SIZE, type PackRolePage } from "@enmesh/shared";
import {
  apiKeys,
  buildAttempts,
  collections,
  creatorLinks,
  creators,
  db,
  fileEntries,
  gcodeRevisions,
  namedBuilds,
  filaments,
  jobs,
  memberships,
  modelSets,
  modelSetItems,
  organizations,
  pool,
  printBatches,
  printQueueItems,
  storageSources,
  users,
  withOrgTx,
  workspaceSettings,
  workspaceProviderKeys,
  workspacePrinters,
  aiEnrichments,
} from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import { runNextWorkspaceCaptionJob } from "../jobs/workspace-captions.js";

function makeBinaryStl() {
  const buf = Buffer.alloc(84 + 50);
  buf.write("core_rls_stl", 0, "ascii");
  buf.writeUInt32LE(1, 80);
  buf.writeFloatLE(0, 84);
  buf.writeFloatLE(0, 88);
  buf.writeFloatLE(1, 92);
  buf.writeFloatLE(0, 96);
  buf.writeFloatLE(0, 100);
  buf.writeFloatLE(0, 104);
  buf.writeFloatLE(10, 108);
  buf.writeFloatLE(0, 112);
  buf.writeFloatLE(0, 116);
  buf.writeFloatLE(0, 120);
  buf.writeFloatLE(10, 124);
  buf.writeFloatLE(0, 128);
  return buf;
}

async function checkDbReachable(): Promise<boolean> {
  const probe = new pg.Pool({
    connectionString: config.databaseUrl,
    connectionTimeoutMillis: 1500,
  });
  try {
    await probe.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await probe.end().catch(() => undefined);
  }
}

const dbAvailable = !!process.env.DATABASE_URL?.trim() && await checkDbReachable();
if (!dbAvailable && process.env.ENMESH_REQUIRE_DB_TESTS === "1") {
  throw new Error("ENMESH_REQUIRE_DB_TESTS=1 is set, but PostgreSQL is not reachable");
}

describe.skipIf(!dbAvailable)("Core API, Setup Wizard, Storage, Model Sets & PostgreSQL RLS (#37)", () => {
  const app = createApp();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const tempDirs: string[] = [];

  let orgAId = "";
  let orgBId = "";
  let userAId = "";
  let userBId = "";
  let orgAInboxSourceId = "";
  let orgARoSourceId = "";
  let orgAInboxDir = "";
  let orgARoDir = "";
  let orgBInboxDir = "";
  let orgAFullKey = "";
  let orgAReadKey = "";
  let orgBFullKey = "";
  let uploadedFileId = "";

  beforeAll(async () => {
    await runMigrations();

    // First verify Setup Wizard lifecycle cleanly when the database starts empty (CI).
    const [existingUsers] = await db.select({ total: count() }).from(users);
    if ((existingUsers?.total ?? 0) === 0) {
      const preStatusRes = await app.request("/api/v1/setup/status");
      expect(preStatusRes.status).toBe(200);
      const preStatus = (await preStatusRes.json()) as { initialized: boolean };
      expect(preStatus.initialized).toBe(false);

      const badSetupRes = await app.request("/api/v1/setup/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          adminName: "Disallowed NAS Admin",
          adminEmail: `setup-bad-${crypto.randomUUID().slice(0, 8)}@example.test`,
          adminPassword: "StrongPassword123!",
          organizationName: "Bad Setup Workshop",
          nasLibraryPath: "/etc/outside-allowed-library-roots",
        }),
      });
      expect(badSetupRes.status).toBe(400);

      const setupRes = await app.request("/api/v1/setup/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          adminName: "Initial CI Admin",
          adminEmail: `setup-admin-${crypto.randomUUID().slice(0, 8)}@example.test`,
          adminPassword: "StrongPassword123!",
          organizationName: "CI Bootstrap Workshop",
        }),
      });
      expect(setupRes.status).toBe(201);
      const setupJson = (await setupRes.json()) as {
        initialized: boolean;
        user: { id: string; isInstanceAdmin: boolean };
        organization: { id: string };
        storageSources: { kind: string; isManagedInbox: boolean }[];
      };
      expect(setupJson.initialized).toBe(true);
      expect(setupJson.user.isInstanceAdmin).toBe(true);
      expect(setupJson.storageSources.some((s) => s.kind === "local_rw" && s.isManagedInbox)).toBe(true);
      expect(setupRes.headers.get("set-cookie")).toBeTruthy();

      createdUserIds.push(setupJson.user.id);
      createdOrgIds.push(setupJson.organization.id);
    }

    const suffix = crypto.randomUUID().slice(0, 8);
    orgAInboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-core-inbox-a-"));
    orgARoDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-core-ro-a-"));
    orgBInboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-core-inbox-b-"));
    tempDirs.push(orgAInboxDir, orgARoDir, orgBInboxDir);

    userAId = `core-user-a-${suffix}`;
    userBId = `core-user-b-${suffix}`;
    createdUserIds.push(userAId, userBId);

    await db.insert(users).values([
      {
        id: userAId,
        name: "Workspace Alpha Owner",
        email: `alpha-${suffix}@example.test`,
        emailVerified: true,
      },
      {
        id: userBId,
        name: "Workspace Beta Owner",
        email: `beta-${suffix}@example.test`,
        emailVerified: true,
      },
    ]);

    const [orgA] = await db
      .insert(organizations)
      .values({
        name: `Core Org Alpha ${suffix}`,
        slug: `core-org-alpha-${suffix}`,
        isPersonal: false,
      })
      .returning();
    const [orgB] = await db
      .insert(organizations)
      .values({
        name: `Core Org Beta ${suffix}`,
        slug: `core-org-beta-${suffix}`,
        isPersonal: false,
      })
      .returning();

    orgAId = orgA!.id;
    orgBId = orgB!.id;
    createdOrgIds.push(orgAId, orgBId);

    await withOrgTx(orgAId, async (tx) => {
      await tx.insert(memberships).values({ orgId: orgAId, userId: userAId, role: "owner" });
      const inserted = await tx
        .insert(storageSources)
        .values([
          {
            orgId: orgAId,
            name: "Alpha Managed Inbox",
            kind: "local_rw",
            isManagedInbox: true,
            configJson: { rootPath: orgAInboxDir },
          },
          {
            orgId: orgAId,
            name: "Alpha Read-Only NAS",
            kind: "local_ro",
            isManagedInbox: false,
            configJson: { rootPath: orgARoDir },
          },
        ])
        .returning();
      orgAInboxSourceId = inserted.find((s) => s.isManagedInbox)!.id;
      orgARoSourceId = inserted.find((s) => s.kind === "local_ro")!.id;
    });

    await withOrgTx(orgBId, async (tx) => {
      await tx.insert(memberships).values({ orgId: orgBId, userId: userBId, role: "owner" });
      await tx.insert(storageSources).values({
        orgId: orgBId,
        name: "Beta Managed Inbox",
        kind: "local_rw",
        isManagedInbox: true,
        configJson: { rootPath: orgBInboxDir },
      });
    });

    const kAFull = generateApiKey();
    const kARead = generateApiKey();
    const kBFull = generateApiKey();
    orgAFullKey = kAFull.rawKey;
    orgAReadKey = kARead.rawKey;
    orgBFullKey = kBFull.rawKey;

    await withOrgTx(orgAId, (tx) =>
      tx.insert(apiKeys).values([
        {
          orgId: orgAId,
          userId: userAId,
          name: "Alpha Full Key",
          keyPrefix: kAFull.prefix,
          keyHash: kAFull.hash,
          scopes: ["read", "write", "upload"],
        },
        {
          orgId: orgAId,
          userId: userAId,
          name: "Alpha Read Key",
          keyPrefix: kARead.prefix,
          keyHash: kARead.hash,
          scopes: ["read"],
        },
      ]),
    );

    await withOrgTx(orgBId, (tx) =>
      tx.insert(apiKeys).values({
        orgId: orgBId,
        userId: userBId,
        name: "Beta Full Key",
        keyPrefix: kBFull.prefix,
        keyHash: kBFull.hash,
        scopes: ["read", "write", "upload"],
      }),
    );
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db.delete(organizations).where(inArray(organizations.id, createdOrgIds)).catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => undefined);
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it("reports initialized=true and blocks duplicate /api/v1/setup/init calls with 409", async () => {
    const statusRes = await app.request("/api/v1/setup/status");
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as { initialized: boolean; allowedLibraryRoots: string[] };
    expect(status.initialized).toBe(true);
    expect(Array.isArray(status.allowedLibraryRoots)).toBe(true);

    const dupInit = await app.request("/api/v1/setup/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        adminName: "Second Admin",
        adminEmail: "second@example.test",
        adminPassword: "StrongPassword123!",
        organizationName: "Duplicate Workshop",
      }),
    });
    expect(dupInit.status).toBe(409);
  });

  it("opens the exact print from a private alert and leaves it unresolved on acknowledgement", async () => {
    const { printerJobs } = await import("../db/index.js");
    const { recordPrinterEvents } = await import("../jobs/printer-alerts.js");
    const orgId = orgAId;
    const call = (path: string, key = orgAFullKey, method = "GET", body?: object) =>
      app.request("/api/v1/workshop" + path, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined });
    const settings = { defaults: { events: ["offline"], channels: [] }, rules: [], quiet: null };
    const save = (data: object, key = orgAFullKey) => call("/alerts/settings", key, "PUT", data);
    expect((await save(settings, orgAReadKey)).status).toBe(403);
    expect((await save({ ...settings, quiet: { start: "22:00", end: "06:00", timeZone: "bad/zone" } })).status).toBe(400);
    expect((await save(settings)).status).toBe(200);
    const { id, jobId } = await withOrgTx(orgId, async tx => {
      const [machine] = await tx.insert(workspacePrinters).values({ orgId, name: "Finch", kind: "moonraker",
        origin: "https://fixture.example.org" }).returning();
      const printer = machine!;
      const now = new Date();
      const filename = "pin.gcode";
      const jobs = await tx.insert(printerJobs).values(["old", "latest"].map(deviceKey => ({
        orgId, printerId: printer.id, deviceKey, filename, state: "uncertain" as const, startedAt: now, lastSeenAt: now,
      }))).returning();
      const jobId = jobs[0]!.id;
      const status = { state: "printing" as const, filename };
      await recordPrinterEvents(tx, { ...printer, setup: {} }, { activeJobId: jobId, status, lastGood: status },
        { state: "offline" }, jobId, [], now);
      return { id: printer.id, jobId };
    });
    try {
      const inbox = await (await call("/alerts", orgAReadKey)).json() as import("@enmesh/shared").WorkshopAlerts;
      expect(inbox).toMatchObject({ settings, incidents: [{ kind: "offline", events: [{ jobId, printerId: id, name: "Finch" }] }] });
      const alert = "/alerts/" + inbox.incidents[0]!.id;
      const timeline = "/printers/" + id + "/timeline";
      const exact = "/printers/" + id + "/jobs/" + jobId;
      expect((await call(alert, orgBFullKey)).status).toBe(404);
      expect((await call(exact, orgBFullKey)).status).toBe(404);
      expect((await call(exact.replace(id, crypto.randomUUID()))).status).toBe(404);
      expect(await (await call(timeline, orgBFullKey)).json()).toEqual({ items: [] });
      expect(await (await call(timeline)).json()).toMatchObject({ items: [{ kind: "offline", jobId }] });
      const act = (action: string, key = orgAFullKey) => call(alert, key, "POST", { action });
      expect((await act("mute", orgAReadKey)).status).toBe(403);
      expect((await act("mute", orgBFullKey)).status).toBe(404);
      expect((await act("mute")).status).toBe(200);
      expect(await (await call(alert)).json()).toMatchObject({ mutedUntil: expect.any(String) });
      expect((await act("unmute")).status).toBe(200);
      expect((await act("acknowledge")).status).toBe(200);
      expect(await (await call("/alerts")).json()).toMatchObject({ incidents: [] });
      expect(await (await call(alert)).json()).toMatchObject({ acknowledgedAt: expect.any(String), mutedUntil: null });
      expect(await (await call(exact, orgAReadKey)).json()).toMatchObject({ id: jobId, state: "uncertain", reviewedAt: null });
    } finally {
      await withOrgTx(orgId, async tx => {
        await tx.delete(workspacePrinters).where(eq(workspacePrinters.id, id));
        await tx.execute(sql`DELETE FROM printer_alert_settings WHERE org_id = ${orgId}::uuid`);
      });
    }
  });

  it("keeps plate 10 open after a lost reading and counts only one confirmed result across retries", async () => {
    const { printerJobs, printerObservations } = await import("../db/index.js");
    const orgId = orgAId;
    const call = (path: string, method = "GET", body?: object, key = orgAFullKey) =>
      app.request("/api/v1/workshop" + path, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined });
    const seeded = await withOrgTx(orgId, async tx => {
      const fleet = await tx.insert(workspacePrinters).values(Array.from({ length: 12 }, (_, i) => ({
        orgId, name: i < 2 ? "Core XY" : "Machine " + i, origin: "https://test-" + i + ".example.org",
        kind: (["moonraker", "bambu", "prusalink"] as const)[i % 3]!,
        workshop: { nickname: "Bench " + i, nozzle: i ? "0.4 mm" : "0.6 mm" },
      }))).returning();
      const printerId = fleet[0]!.id;
      const [item] = await tx.insert(printQueueItems).values({ orgId, notes: "Plate 10", status: "printing",
        dispatchPrinterId: printerId, dispatchState: "started" }).returning();
      const modelSetId = crypto.randomUUID(), buildId = crypto.randomUUID(), part = crypto.randomUUID();
      await tx.insert(modelSets).values({ orgId, id: modelSetId, name: "Rover" });
      await tx.insert(namedBuilds).values({ orgId, modelSetId, id: buildId, revision: 1,
        plan: BuildPlanSchema.parse({ name: "Chassis", baseline: 0,
          requirements: [{ id: part, name: "Mount", kind: "part", have: 9, quantity: 20 }] }) });
      await tx.insert(buildAttempts).values({ orgId, modelSetId, buildId, queueId: item!.id,
        plate: "Plate 10 of 20", copies: 1, fileId: crypto.randomUUID(), status: "printing",
        outputs: [{ part, name: "Mount", quantity: 1 }] });
      const now = new Date();
      await tx.insert(printerObservations).values({ orgId, printerId, status: { state: "idle" }, polledAt: now,
        lastGood: { state: "idle" }, lastGoodAt: now });
      const jobs = await tx.insert(printerJobs).values(["first", "second"].map(deviceKey => ({
        orgId, printerId, filename: "plate10.gcode", deviceKey, startedAt: now, lastSeenAt: now,
        state: "uncertain" as const, setup: { nozzle: "0.6 mm" },
      }))).returning();
      await tx.insert(printerJobs).values([true, false].map(observedLive => ({
        orgId, printerId: fleet[1]!.id, filename: "external.gcode", deviceKey: String(observedLive),
        startedAt: now, lastSeenAt: now, state: "complete" as const, observedLive,
      })));
      return { fleet, printerId, item: item!, jobs, now, modelSetId, buildId };
    });
    const { fleet, printerId, item, jobs, now } = seeded;
    try {
      const patch = { ids: fleet.map(p => p.id), patch: { group: "Garage", labels: ["Test"] } };
      expect((await call("/printers", "PATCH", patch, orgAReadKey)).status).toBe(403);
      expect((await call("/printers", "PATCH", patch, orgBFullKey)).status).toBe(404);
      expect((await call("/printers", "PATCH", { ...patch, patch: { origin: "other" } })).status).toBe(400);
      expect((await call("/printers", "PATCH", patch)).status).toBe(200);
      const prefs = { pins: [printerId], views: [{ search: "0.6 mm", mode: "all", name: "Large nozzles" }] };
      expect((await call("/views", "PUT", prefs)).status).toBe(200);
      const snapshot = await (await call("")).json() as import("@enmesh/shared").WorkshopSnapshot;
      expect(snapshot.preferences).toEqual(prefs);
      expect(snapshot.printers.find(p => p.id === fleet[1]!.id)?.openJobs).toBe(1);
      expect(snapshot.printers.find(p => p.id === printerId)).toMatchObject({ openJobs: 2,
        profile: { group: "Garage", nozzle: "0.6 mm" }, status: { state: "idle" } });
      expect(JSON.stringify(snapshot)).not.toContain("test-0.example.org");
      const history = "/printers/" + printerId + "/jobs";
      expect(await (await call(history, "GET", undefined, orgBFullKey)).json()).toMatchObject({ items: [] });
      const review = (index: number) => "/jobs/" + jobs[index]!.id + "/review";
      const input = { outcome: "done", expectedLastSeenAt: now.toISOString(), queueId: item.id, version: item.dispatchVersion };
      expect((await call(review(0), "POST", input, orgAReadKey)).status).toBe(403);
      expect((await call(review(0), "POST", input, orgBFullKey)).status).toBe(404);
      expect((await call(review(0), "POST", { ...input, version: crypto.randomUUID() })).status).toBe(409);
      const readItem = () => withOrgTx(orgId, tx => tx.select().from(printQueueItems).where(eq(printQueueItems.id, item.id)));
      expect((await readItem())[0]).toMatchObject({ status: "printing", completedCount: 0 });
      const replies = await Promise.all([call(review(0), "POST", input), call(review(0), "POST", input)]);
      expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
      expect((await call(review(1), "POST", input)).status).toBe(409);
      expect((await readItem())[0]).toMatchObject({ status: "done", completedCount: 1, dispatchState: null });
      const updated = await (await call("")).json() as import("@enmesh/shared").WorkshopSnapshot;
      expect(updated.printers.find(p => p.id === printerId)).toMatchObject({ openJobs: 1,
        lastSuccess: { id: jobs[0]!.id, setup: { nozzle: "0.6 mm" },
          build: { buildId: seeded.buildId, name: "Chassis", plate: "Plate 10 of 20" } } });
      const attempts = await withOrgTx(orgId, tx => tx.select().from(buildAttempts)
        .where(eq(buildAttempts.queueId, item.id)));
      expect(attempts).toMatchObject([{ status: "done", copies: 1, number: 1 }]);
    } finally {
      await withOrgTx(orgId, async tx => {
        await tx.delete(printQueueItems).where(eq(printQueueItems.id, item.id));
        await tx.delete(modelSets).where(eq(modelSets.id, seeded.modelSetId));
        await tx.delete(workspacePrinters).where(inArray(workspacePrinters.id, fleet.map(p => p.id)));
      });
    }
  });

  it("relinks only verified copies across read-only mounts and keeps builds, notes and slice references through undo", async () => {
    const orgId = orgAId;
    const dirs = await Promise.all(["old", "new"].map(name => fs.mkdtemp(path.join(os.tmpdir(), "enmesh-" + name))));
    const old = dirs[0]!, dest = dirs[1]!;
    tempDirs.push(...dirs);
    const digest = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
    const sha256 = digest("plate");
    const call = (route: string, body?: unknown, key = orgAFullKey, method = body ? "POST" : "GET") =>
      app.request("/api/v1/" + route, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined });
    const { from, to, fileId, modelSetId, sliceId } = await withOrgTx(orgId, async tx => {
      const [a, b] = await tx.insert(storageSources).values(dirs.map(rootPath => ({
        orgId, name: path.basename(rootPath), kind: "local_ro" as const, configJson: { rootPath },
      }))).returning();
      const from = a!.id, to = b!.id;
      const record = (storageSourceId: string, relativePath: string, hash = sha256) => ({
        storageSourceId, relativePath, orgId, filename: path.basename(relativePath), sha256: hash,
        format: "3mf", category: "mesh", sizeBytes: 5,
      });
      const [original, slice] = await tx.insert(fileEntries).values([
        record(from, "job/plate.3mf"),
        { ...record(from, "out.gcode", digest("slice")), format: "gcode" },
        record(to, "plate.3mf", digest("other")), record(to, "renamed.3mf"), record(to, "copy.3mf"),
      ]).returning();
      const fileId = original!.id, sliceId = slice!.id;
      const [project] = await tx.insert(modelSets).values({ orgId, name: "Relink", notes: "Use the blue roll" }).returning();
      const modelSetId = project!.id;
      await tx.insert(modelSetItems).values({ modelSetId, fileEntryId: fileId });
      await tx.insert(gcodeRevisions).values({ orgId, modelSetId, version: 1, fileEntryId: sliceId,
        sourceFileEntryId: fileId, sha256: digest("slice"), sourceSha256: sha256 });
      return { from, to, fileId, modelSetId, sliceId };
    });
    const guide = "model-sets/" + modelSetId + "/guide";
    const plan = { name: "Bench", baseline: 0, requirements: [
      { name: "Ring", id: crypto.randomUUID(), kind: "part", quantity: 4, have: 2, fileId },
    ] };
    expect((await call(guide + "/builds", { id: crypto.randomUUID(), revision: 0, plan }, orgAFullKey, "PUT")).status).toBe(201);
    const mapping = { from, to, oldFolder: "job", newFolder: "" };
    const preview = (key = orgAFullKey) => call("relinks/preview", mapping, key);
    expect((await preview(orgAReadKey)).status).toBe(403);
    expect((await preview(orgBFullKey)).status).toBe(409);
    expect((await preview()).status).toBe(409);
    expect((await call("relinks/preview", { ...mapping, to: orgAInboxSourceId })).status).toBe(409);
    expect((await call("relinks/preview", { ...mapping, newFolder: ".." })).status).toBe(400);
    await fs.writeFile(path.join(dest, "plate.3mf"), "other", { mode: 0o444 });
    await fs.writeFile(path.join(dest, "copy.3mf"), "plate", { mode: 0o444 });
    const renamed = path.join(dest, "renamed.3mf");
    await fs.writeFile(renamed, "plate");
    const page = await (await preview()).json() as import("@enmesh/shared").RelinkPage;
    expect(page.sourceOffline).toBe(true);
    expect(page.rows).toMatchObject([{ id: fileId, changed: true, choices: [{ destination: "copy.3mf" }, { destination: "renamed.3mf" }] }]);
    const choices = [page.rows[0]!.choices[1]!];
    const apply = () => call("relinks/apply", { mapping, choices });
    await fs.writeFile(renamed, "stale");
    expect((await apply()).status).toBe(409);
    await fs.writeFile(renamed, "plate");
    await fs.chmod(renamed, 0o444);
    for (const dir of dirs) await fs.chmod(dir, 0o555);
    const snapshot = async () => Promise.all(dirs.map(async dir =>
      Promise.all((await fs.readdir(dir)).map(async name => [name, await fs.readFile(path.join(dir, name), "utf8")]))));
    const before = await snapshot();
    const history = async (key = orgAFullKey) => (await call("relinks", undefined, key)).json() as Promise<{ id: string }[]>;
    const retained = async (library: string, relativePath: string) => withOrgTx(orgId, async tx => {
      expect(await tx.select().from(fileEntries).where(eq(fileEntries.id, fileId))).toMatchObject([{ storageSourceId: library, relativePath }]);
      expect(await tx.select().from(modelSets).where(eq(modelSets.id, modelSetId))).toMatchObject([{ notes: "Use the blue roll" }]);
      expect(await tx.select().from(namedBuilds).where(eq(namedBuilds.modelSetId, modelSetId))).toMatchObject([{ plan }]);
      expect(await tx.select().from(gcodeRevisions).where(eq(gcodeRevisions.modelSetId, modelSetId)))
        .toMatchObject([{ fileEntryId: sliceId, sourceFileEntryId: fileId, sourceSha256: sha256 }]);
    });
    try {
      expect((await apply()).status).toBe(200);
      expect((await apply()).status).toBe(409);
      await retained(to, "renamed.3mf");
      const counts = await withOrgTx(orgId, tx => tx.select().from(storageSources).where(inArray(storageSources.id, [from, to])));
      expect(counts.find(row => row.id === from)?.fileCount).toBe(1);
      expect(counts.find(row => row.id === to)?.fileCount).toBe(3);
      expect(await (await call(guide)).json()).toMatchObject({ files: [{ id: fileId, filename: "renamed.3mf" }] });
      expect(await history(orgBFullKey)).toEqual([]);
      const undo = "relinks/" + (await history())[0]!.id;
      expect((await call(undo, undefined, orgBFullKey, "DELETE")).status).toBe(409);
      expect((await call(undo, undefined, orgAFullKey, "DELETE")).status).toBe(200);
      await retained(from, "job/plate.3mf");
      await withOrgTx(orgId, tx => tx.insert(modelSetItems).values({ modelSetId, fileEntryId: choices[0]!.target }));
      expect((await apply()).status).toBe(409);
      expect(await (await preview()).json()).toMatchObject({ rows: [{ inUse: true, choices: [{ destination: "copy.3mf" }] }] });
      expect(await history()).toEqual([]);
      expect(await snapshot()).toEqual(before);
    } finally {
      for (const dir of dirs) await fs.chmod(dir, 0o755);
    }
  });

  it("reviews catalog hashes in one library and never applies reported rights to a Hub file", async () => {
    const library = orgARoSourceId;
    const sha256 = "c".repeat(64);
    const [file, hidden] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values(
      ["Drive/part.stl", "hidden.stl"].map((relativePath, i) => ({
        orgId: orgAId, storageSourceId: library, filename: "part.stl", relativePath,
        format: "stl", category: "mesh", sha256, sizeBytes: 42, isHidden: !!i,
        usageRights: "personal_only", rightsHolder: "Local holder", licenseSpdx: "MIT",
      }))).returning());
    const call = (key: string, route: string, body?: unknown, method = body ? "POST" : "GET") =>
      app.request("/api/v1/" + route, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined });
    try {
      const lookup = { library, hashes: [sha256] };
      expect((await call(orgAReadKey, "printventory/preview", lookup)).status).toBe(403);
      expect((await call(orgAFullKey, "printventory/preview", { library, hashes: ["short"] })).status).toBe(400);
      expect(await (await call(orgBFullKey, "printventory/preview", lookup)).json()).toEqual([]);
      const matches = await (await call(orgAFullKey, "printventory/preview", lookup)).json() as import("@enmesh/shared").ImportMatch[];
      expect(matches).toMatchObject([{ id: file!.id, sha256, imported: false }]);
      for (const format of ["printstash", "manyfold", "csv"]) {
        const sourceFile = {
          format, path: format === "printstash" ? "original.stl" : "part.stl",
          sha256: format === "manyfold" ? undefined : sha256,
          revision: "B", rightsHolder: "Reported holder", usageRights: "owned", licenseSpdx: "CC0-1.0",
        };
        const apply = (evidence: object, overrides = {}) => call(orgAFullKey, "printventory/apply", {
          format, library, rows: [{ ...matches[0], ...overrides, record: { sourceFile: evidence } }],
        });
        expect((await apply({ ...sourceFile, sha256: "d".repeat(64) })).status).toBe(400);
        if (format === "printstash") expect((await apply({ ...sourceFile, sha256: null })).status).toBe(400);
        else expect((await apply({ ...sourceFile, path: "mismatch.stl" })).status).toBe(400);
        expect((await apply(sourceFile, { size: 54 })).status).toBe(409);
        expect(await (await apply(sourceFile)).json()).toEqual({ added: 1, skipped: 0 });
        expect(await (await apply(sourceFile)).json()).toEqual({ added: 0, skipped: 1 });
        const detail = await (await call(orgAReadKey, "files/" + file!.id)).json();
        expect(detail).toMatchObject({
          entry: { usageRights: "personal_only", rightsHolder: "Local holder", licenseSpdx: "MIT", sha256 },
          printventory: { sourceFile: { format, revision: "B", rightsHolder: "Reported holder", licenseSpdx: "CC0-1.0" } },
        });
        const batches = await (await call(orgAFullKey, "printventory/batches")).json() as { id: string; format: string }[];
        const batch = batches.find(b => b.format === format)!;
        const undo = (key: string) => call(key, "printventory/batches/" + batch.id, undefined, "DELETE");
        expect(await (await undo(orgBFullKey)).json()).toEqual({ removed: 0 });
        expect(await (await undo(orgAFullKey)).json()).toEqual({ removed: 1 });
      }
    } finally {
      await withOrgTx(orgAId, tx => tx.delete(fileEntries).where(inArray(fileEntries.id, [file!.id, hidden!.id])));
    }
  });

  it("imports reviewed Printventory records once and undoes only those records", async () => {
    const request = (key: string, route: string, body?: unknown, method = body ? "POST" : "GET") =>
      app.request("/api/v1/" + route, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined });
    const library = orgARoSourceId;
    const common = { orgId: orgAId, storageSourceId: library, format: "stl", category: "mesh", sizeBytes: 20 };
    const [file, hidden] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values([
      { ...common, filename: "a.stl", relativePath: "PV/a.stl" },
      { ...common, filename: "b.stl", relativePath: "PV/b.stl", isHidden: true },
    ]).returning());
    const paths = [file!, hidden!].map(f => ({ path: f.relativePath, member: null }));
    const preview = { library, paths };
    const matches = await request(orgAFullKey, "printventory/preview", preview);
    expect(matches.status).toBe(200);
    const rows = await matches.json() as import("@enmesh/shared").ImportMatch[];
    expect(rows).toEqual([{ ...paths[0], id: file!.id, size: 20, sha256: null, imported: false }]);
    expect(await (await request(orgBFullKey, "printventory/preview", preview)).json()).toEqual([]);
    expect((await request(orgAFullKey, "printventory/preview", { library, paths: [{ path: "../a", member: null }] })).status).toBe(400);
    const attempt = { outcome: "printed", quantity: 2 };
    const record = { tags: ["pvgear"], notes: "pvnote", license: "MIT", printEvents: [attempt, attempt], settings: "private" };
    const input = { library, format: "backup", rows: [{ ...rows[0]!, record }] };
    const apply = (key: string, body = input) => request(key, "printventory/apply", body);
    expect((await apply(orgAReadKey)).status).toBe(403);
    expect((await apply(orgBFullKey)).status).toBe(409);
    expect((await apply(orgAFullKey, { ...input, rows: [...input.rows, { ...input.rows[0]!, id: hidden!.id }] })).status).toBe(409);
    expect((await apply(orgAFullKey, { ...input, rows: [{ ...input.rows[0]!, sha256: "stale" }] })).status).toBe(409);
    const runs = await Promise.all([apply(orgAFullKey), apply(orgAFullKey)]);
    expect((await Promise.all(runs.map(r => r.json() as Promise<{ added: number }>))).map(r => r.added).sort()).toEqual([0, 1]);
    expect(await (await apply(orgAFullKey, { ...input, format: "json" })).json()).toEqual({ added: 0, skipped: 1 });
    const detail = async () => (await request(orgAReadKey, "files/" + file!.id)).json() as Promise<{
      entry: { usageRights: string; rightsHolder: string };
      printventory?: import("@enmesh/shared").PrintventoryRecord;
    }>;
    const imported = await detail();
    expect(imported.printventory?.printEvents).toEqual([attempt, attempt]);
    expect(imported.printventory).not.toHaveProperty("settings");
    expect(imported.entry.usageRights).toBe("unverified");
    for (const term of ["tag:pvgear", "pvnote"]) {
      const response = await request(orgAReadKey, "files?q=" + term);
      expect((await response.json() as { items: { id: string }[] }).items.map(i => i.id)).toEqual([file!.id]);
    }
    const batches = "printventory/batches";
    const [batch] = await (await request(orgAFullKey, batches)).json() as [import("@enmesh/shared").ImportBatch];
    expect(batch.count).toBe(1);
    expect(await (await request(orgBFullKey, batches)).json()).toEqual([]);
    await withOrgTx(orgAId, tx => tx.update(fileEntries).set({ rightsHolder: "Later edit" }).where(eq(fileEntries.id, file!.id)));
    const undo = (key: string) => request(key, batches + "/" + batch.id, undefined, "DELETE");
    expect((await undo(orgAReadKey)).status).toBe(403);
    expect(await (await undo(orgBFullKey)).json()).toEqual({ removed: 0 });
    expect(await (await undo(orgAFullKey)).json()).toEqual({ removed: 1 });
    const after = await detail();
    expect(after.printventory).toBeUndefined();
    expect(after.entry.rightsHolder).toBe("Later edit");
    await withOrgTx(orgAId, tx => tx.delete(fileEntries).where(inArray(fileEntries.id, [file!.id, hidden!.id])));
  });

  it("isolates workshop imports, preserves linked balances and removes only unchanged searches", async () => {
    const url = "/api/v1/printventory/workshop";
    const call = (key: string, rows?: unknown, id?: string) => app.request(id ? url + "/" + id : url, {
      method: id ? "DELETE" : rows ? "POST" : "GET",
      headers: { "X-API-Key": key, "Content-Type": "application/json" },
      body: rows ? JSON.stringify(rows) : undefined,
    });
    const directory = async (key = orgAFullKey) => (await call(key)).json() as Promise<import("@enmesh/shared").WorkshopDirectory>;
    const sources = await withOrgTx(orgAId, tx => tx.insert(workspacePrinters).values(
      ["FilaMan bridge", "Spoolman"].map((name, i) => ({
        orgId: orgAId, name, kind: "spoolman" as const, origin: `https://private-${i}.invalid`,
      })),
    ).returning());
    const [spool, other] = await withOrgTx(orgAId, tx => tx.insert(filaments).values(sources.map(source => ({
      orgId: orgAId, material: "PLA", brand: "Sample", colorHex: "#ff0000", colorName: "Cherry",
      spoolmanId: 9, spoolmanSource: inventory.spoolmanSourceId(orgAId, source.origin), remainingGrams: 400,
    }))).returning());
    const [printer] = await withOrgTx(orgAId, tx => tx.insert(workspacePrinters).values({
      orgId: orgAId, name: "Test", kind: "moonraker", origin: "https://private.invalid", encryptedKey: "secret",
    }).returning());
    const filter = { record: { kind: "search", name: "Drive spares", query: '"gear"' }, link: null };
    const balance = { record: { kind: "spool", name: "Lagoon", remainingGrams: 759, pricePerKg: 25 }, link: spool!.id };
    const service = { record: { kind: "service", name: "Belt", date: "2026-12-10", printer: "Old" }, link: printer!.id };
    const stock = { record: { kind: "part", name: "Insert", quantity: 16 }, link: null };
    const rows = [filter, balance, service, stock];
    expect((await call(orgAReadKey, rows)).status).toBe(403);
    expect((await call(orgBFullKey, rows)).status).toBe(409);
    expect((await directory(orgBFullKey)).entries).toEqual([]);
    expect((await call(orgAFullKey, [{ ...balance, link: printer!.id }])).status).toBe(409);
    expect((await call(orgAFullKey, [{ record: { ...service.record, host: "private" }, link: null }])).status).toBe(400);
    expect(await (await call(orgAFullKey, rows)).json()).toEqual({ added: 4, skipped: 0 });
    expect(await (await call(orgAFullKey, rows)).json()).toEqual({ added: 0, skipped: 4 });
    const saved = await directory();
    expect(saved.entries).toHaveLength(4);
    expect(saved.entries.find(e => e.record.kind === "spool")?.link).toBe(spool!.id);
    expect(saved.targets.find(t => t.id === spool!.id)?.label).toContain("FilaMan bridge #9");
    expect(saved.targets.find(t => t.id === other!.id)?.label).toContain("Spoolman #9");
    expect(saved.targets.some(t => sources.some(source => source.id === t.id))).toBe(false);
    expect(saved.entries.find(e => e.record.kind === "service")?.link).toBe(printer!.id);
    expect(JSON.stringify(saved)).not.toMatch(/private|secret/);
    expect(saved.collections).toContain("Drive spares");
    const first = saved.entries[0]!.id;
    expect(await (await call(orgBFullKey, undefined, first)).json()).toEqual({ removed: false });
    for (const row of saved.entries) expect(await (await call(orgAFullKey, undefined, row.id)).json()).toEqual({ removed: true });
    expect((await directory()).collections).not.toContain("Drive spares");
    await call(orgAFullKey, [filter]);
    const [again] = (await directory()).entries;
    await withOrgTx(orgAId, tx => tx.update(collections).set({ name: "Revised spares" })
      .where(and(eq(collections.orgId, orgAId), eq(collections.name, filter.record.name))));
    await call(orgAFullKey, undefined, again!.id);
    expect((await directory()).collections).toContain("Revised spares");
    await withOrgTx(orgAId, async tx => {
      const [current] = await tx.select().from(filaments).where(eq(filaments.id, spool!.id));
      expect(current?.remainingGrams).toBe(400);
      await tx.delete(filaments).where(inArray(filaments.id, [spool!.id, other!.id]));
      await tx.delete(workspacePrinters).where(inArray(workspacePrinters.id, sources.map(s => s.id)));
      await tx.delete(workspacePrinters).where(eq(workspacePrinters.id, printer!.id));
      await tx.delete(collections).where(and(eq(collections.orgId, orgAId), eq(collections.name, "Revised spares")));
    });
  });

  it("manages API keys with org isolation and revokes access immediately", async () => {
    const createRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${orgAFullKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Temporary Capture Key", scopes: ["read", "upload"] }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; key: string; scopes: string[] };
    expect(created.key.startsWith("enm_")).toBe(true);
    expect(created.scopes).toEqual(["read", "upload"]);

    const useNewKey = await app.request("/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${created.key}` },
    });
    expect(useNewKey.status).toBe(200);
    const me = (await useNewKey.json()) as { activeOrgId: string };
    expect(me.activeOrgId).toBe(orgAId);

    // Org B listing does not include Org A's keys
    const listB = await app.request("/api/v1/api-keys", {
      headers: { Authorization: `Bearer ${orgBFullKey}` },
    });
    expect(listB.status).toBe(200);
    const bKeys = (await listB.json()) as { items: { id: string }[] };
    expect(bKeys.items.some((k) => k.id === created.id)).toBe(false);

    // Org B cannot revoke Org A's key
    const crossRevoke = await app.request(`/api/v1/api-keys/${created.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${orgBFullKey}` },
    });
    expect(crossRevoke.status).toBe(404);

    // Org A revokes key cleanly; subsequent auth fails with 401
    const revokeA = await app.request(`/api/v1/api-keys/${created.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${orgAFullKey}` },
    });
    expect(revokeA.status).toBe(200);

    const revokedUse = await app.request("/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${created.key}` },
    });
    expect(revokedUse.status).toBe(401);
    const revokedLookup = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { Host: "localhost", Authorization: `Bearer ${created.key}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "search_models", arguments: { kind: "model_set", query: "bracket" },
      } }),
    });
    expect(revokedLookup.status).toBe(401);
  });

  it("uploads to Managed Inbox (local_rw), blocks writes to local_ro, and enforces workspace isolation", async () => {
    const stlBytes = makeBinaryStl();
    const roForm = new FormData();
    roForm.set("storageSourceId", orgARoSourceId);
    roForm.set("file", new File([stlBytes], "readonly-blocked.stl", { type: "model/stl" }));

    const roRes = await app.request("/api/v1/storage-sources/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${orgAFullKey}` },
      body: roForm,
    });
    expect(roRes.status).toBe(403);
    expect(await fs.readdir(orgARoDir)).toEqual([]);

    // Now upload to Org A's Managed Inbox (local_rw)
    const rwForm = new FormData();
    rwForm.set("storageSourceId", orgAInboxSourceId);
    rwForm.set("folder", "brackets");
    rwForm.set("file", new File([stlBytes], "sensor-mount.stl", { type: "model/stl" }));

    const rwRes = await app.request("/api/v1/storage-sources/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${orgAFullKey}` },
      body: rwForm,
    });
    expect(rwRes.status).toBe(201);
    const uploaded = (await rwRes.json()) as {
      fileEntry: { id: string; filename: string; storageSourceId: string; orgId: string };
      job: { id: string; jobType: string };
    };
    expect(uploaded.fileEntry.orgId).toBe(orgAId);
    expect(uploaded.fileEntry.storageSourceId).toBe(orgAInboxSourceId);
    expect(uploaded.fileEntry.filename).toBe("sensor-mount.stl");
    expect(uploaded.job.jobType).toBe("process_geometry");
    uploadedFileId = uploaded.fileEntry.id;

    // Storage listing & file catalog are isolated per org
    const storageB = await app.request("/api/v1/storage-sources", {
      headers: { Authorization: `Bearer ${orgBFullKey}` },
    });
    expect(storageB.status).toBe(200);
    const storageBJson = (await storageB.json()) as { items: { id: string }[] };
    expect(storageBJson.items.some((s) => s.id === orgAInboxSourceId)).toBe(false);

    const fileGetB = await app.request(`/api/v1/files/${uploadedFileId}`, {
      headers: { Authorization: `Bearer ${orgBFullKey}` },
    });
    expect(fileGetB.status).toBe(404);

    // Clean up queued job so test fixtures stay tidy
    await withOrgTx(orgAId, (tx) => tx.delete(jobs).where(eq(jobs.orgId, orgAId)));
  });

  it("uses catalog write permissions for project metadata", async () => {
    const [project] = await withOrgTx(orgAId, tx =>
      tx.insert(modelSets).values({ orgId: orgAId, name: "Test assembly", notes: "Original" }).returning(),
    );
    const path = `/api/v1/model-sets/${project!.id}`;
    const edit = (headers: Record<string, string>, notes: string) => app.request(path, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ notes }),
    });
    const previous = config.trustedProxyHeaders;
    config.trustedProxyHeaders = true;
    try {
      const people = (["viewer", "member", "admin", "owner"] as const).map(role => ({
        id: crypto.randomUUID(), role, email: `${role}-${project!.id}@example.test`,
      }));
      createdUserIds.push(...people.map(p => p.id));
      await db.insert(users).values(people.map(({ id, email }) => ({ id, name: "Maker", email })));
      await withOrgTx(orgAId, tx => tx.insert(memberships).values(
        people.map(({ id, role }) => ({ userId: id, orgId: orgAId, role })),
      ));
      expect((await edit({ "X-API-Key": orgAReadKey }, "Read only")).status).toBe(403);
      for (const { email, role } of people) {
        const headers = {
          [config.trustedProxyUserHeader]: email,
          "X-Enmesh-Org-Id": orgAId,
          "X-Enmesh-Proxy-Secret": config.trustedProxySecret ?? "",
        };
        const response = await edit(headers, role);
        expect(response.status).toBe(role === "viewer" ? 403 : 200);
        const result = await app.request(path, { headers });
        expect(result.status).toBe(200);
        expect(await result.json()).toMatchObject({ notes: role === "viewer" ? "Original" : role });
      }
    } finally {
      config.trustedProxyHeaders = previous;
    }
  });

  it("supports Model Set CRUD with three-part rights and strict cross-workspace isolation", async () => {
    const createRes = await app.request("/api/v1/model-sets", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${orgAFullKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Sensor Bracket Pack",
        description: "Multi-part functional mount",
        usageRights: "licensed",
        rightsHolder: "Studio Alpha",
        licenseSpdx: "CC-BY-4.0",
        fileEntryIds: [uploadedFileId],
        tags: ["functional", "mount"],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      id: string;
      orgId: string;
      usageRights: string;
      rightsHolder: string;
      licenseSpdx: string;
    };
    expect(created.orgId).toBe(orgAId);
    expect(created.usageRights).toBe("licensed");
    expect(created.rightsHolder).toBe("Studio Alpha");
    expect(created.licenseSpdx).toBe("CC-BY-4.0");

    // Org A can list and retrieve full detail with tags & attached file
    const getARes = await app.request(`/api/v1/model-sets/${created.id}`, {
      headers: { Authorization: `Bearer ${orgAReadKey}` },
    });
    expect(getARes.status).toBe(200);
    const detailA = (await getARes.json()) as {
      id: string;
      usageRights: string;
      rightsHolder: string;
      licenseSpdx: string;
      tags: { name: string }[];
      files: { id: string }[];
    };
    expect(detailA.tags.map((t) => t.name).sort()).toEqual(["functional", "mount"]);
    expect(detailA.files.map((f) => f.id)).toEqual([uploadedFileId]);

    // Org B cannot read, patch, or delete Org A's Model Set
    const listBRes = await app.request("/api/v1/model-sets", {
      headers: { Authorization: `Bearer ${orgBFullKey}` },
    });
    expect(listBRes.status).toBe(200);
    const listB = (await listBRes.json()) as { items: { id: string }[] };
    expect(listB.items.some((m) => m.id === created.id)).toBe(false);

    const getBRes = await app.request(`/api/v1/model-sets/${created.id}`, {
      headers: { Authorization: `Bearer ${orgBFullKey}` },
    });
    expect(getBRes.status).toBe(404);

    const patchBRes = await app.request(`/api/v1/model-sets/${created.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${orgBFullKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Hijacked Set" }),
    });
    expect(patchBRes.status).toBe(404);

    const deleteBRes = await app.request(`/api/v1/model-sets/${created.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${orgBFullKey}` },
    });
    expect(deleteBRes.status).toBe(404);

    // Org A PATCH keeps three-part rights distinct & DELETE cleans up
    const patchARes = await app.request(`/api/v1/model-sets/${created.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${orgAFullKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        usageRights: "third_party_exclusive",
        rightsHolder: "Client Robotics LLC",
        licenseSpdx: "PROPRIETARY",
      }),
    });
    expect(patchARes.status).toBe(200);
    const patched = (await patchARes.json()) as {
      usageRights: string;
      rightsHolder: string;
      licenseSpdx: string;
      commercialPrintsAllowed: boolean;
    };
    expect(patched.usageRights).toBe("third_party_exclusive");
    expect(patched.rightsHolder).toBe("Client Robotics LLC");
    expect(patched.licenseSpdx).toBe("PROPRIETARY");
    expect(patched.commercialPrintsAllowed).toBe(false);

    const delARes = await app.request(`/api/v1/model-sets/${created.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${orgAFullKey}` },
    });
    expect(delARes.status).toBe(200);
  });

  it("enforces PostgreSQL tenant_isolation RLS policies under a NOBYPASSRLS database role", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const probeRole = `enmesh_rls_probe_${suffix}`;

    // Seed one Model Set inside Org A and one inside Org B
    const [setA] = await withOrgTx(orgAId, (tx) =>
      tx
        .insert(modelSets)
        .values({ orgId: orgAId, name: "RLS Probe Set A", usageRights: "owned", licenseSpdx: "MIT" })
        .returning(),
    );
    const [setB] = await withOrgTx(orgBId, (tx) =>
      tx
        .insert(modelSets)
        .values({ orgId: orgBId, name: "RLS Probe Set B", usageRights: "owned", licenseSpdx: "MIT" })
        .returning(),
    );

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`CREATE ROLE ${probeRole} NOLOGIN NOBYPASSRLS`);
      await client.query(`GRANT USAGE ON SCHEMA public TO ${probeRole}`);
      await client.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON model_sets, file_entries, storage_sources, api_keys TO ${probeRole}`,
      );
      await client.query(`SET LOCAL ROLE ${probeRole}`);

      // Bind tenant context to Org A
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);

      // Unfiltered SELECTs must return ONLY Org A rows and NEVER Org B rows
      const visibleSets = await client.query<{ id: string; org_id: string }>(
        "SELECT id, org_id FROM model_sets",
      );
      expect(visibleSets.rows.some((r) => r.id === setA!.id)).toBe(true);
      expect(visibleSets.rows.some((r) => r.id === setB!.id)).toBe(false);
      expect(visibleSets.rows.every((r) => r.org_id === orgAId)).toBe(true);

      const visibleFiles = await client.query<{ id: string; org_id: string }>(
        "SELECT id, org_id FROM file_entries",
      );
      expect(visibleFiles.rows.some((r) => r.id === uploadedFileId)).toBe(true);
      expect(visibleFiles.rows.every((r) => r.org_id === orgAId)).toBe(true);

      const visibleSources = await client.query<{ org_id: string }>(
        "SELECT org_id FROM storage_sources",
      );
      expect(visibleSources.rows.length).toBeGreaterThanOrEqual(2);
      expect(visibleSources.rows.every((r) => r.org_id === orgAId)).toBe(true);

      const visibleKeys = await client.query<{ org_id: string }>("SELECT org_id FROM api_keys");
      expect(visibleKeys.rows.length).toBeGreaterThanOrEqual(2);
      expect(visibleKeys.rows.every((r) => r.org_id === orgAId)).toBe(true);

      // Attempting a cross-tenant INSERT for Org B inside Org A's transaction must fail RLS CHECK
      await expect(
        client.query("INSERT INTO model_sets (org_id, name) VALUES ($1, 'Cross-Tenant Bypass')", [
          orgBId,
        ]),
      ).rejects.toThrow(/row-level security/i);

      await client.query("ROLLBACK");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
      // Remove probe model sets inside their own org transactions
      await withOrgTx(orgAId, (tx) => tx.delete(modelSets).where(eq(modelSets.id, setA!.id)));
      await withOrgTx(orgBId, (tx) => tx.delete(modelSets).where(eq(modelSets.id, setB!.id)));
    }
  });
  it("evaluates saved collection rules dynamically and rejects foreign or read-only bulk edits", async () => {
    const request = (url: string, key: string, method = "GET", payload?: object) =>
      app.request(`/api/v1${url}`, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: payload ? JSON.stringify(payload) : undefined });
    const [item] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values({
      orgId: orgAId, storageSourceId: orgARoSourceId, filename: "bulk-enclosure.stl",
      relativePath: "bulk-enclosure.stl", format: "stl", category: "mesh",
    }).returning());
    const creatorResult = await request("/creators", orgAFullKey, "POST", { name: "Case Maker" });
    expect(creatorResult.status).toBe(201);
    const creator = await creatorResult.json() as { id: string };
    const collection = await request("/collections", orgAFullKey, "POST", {
      name: "Cases", isSmart: true,
      filterQuery: 'format:stl tag:case -tag:broken rights:owned creator:"Case Maker"',
    });
    expect(collection.status).toBe(201);
    const saved = await collection.json() as { id: string };
    const query = `/files?collectionId=${saved.id}`;
    const matches = async () => (await (await request(query, orgAFullKey)).json() as { total: number }).total;
    expect(await matches()).toBe(0);
    const edit = { fileIds: [item!.id], creatorId: creator.id, addTags: ["Case"], usageRights: "owned",
      rightsHolder: "Case Maker", licenseSpdx: "ORIGINAL-OWNED" };
    expect((await request("/files/bulk", orgAReadKey, "PATCH", edit)).status).toBe(403);
    expect((await request("/files/bulk", orgBFullKey, "PATCH", edit)).status).toBe(404);
    expect((await request(query, orgBFullKey)).status).toBe(404);
    expect((await request("/files/bulk", orgAFullKey, "PATCH", { ...edit, fileIds: [item!.id, crypto.randomUUID()] })).status).toBe(404);
    expect(await matches()).toBe(0);
    expect((await request("/files/bulk", orgAFullKey, "PATCH", edit)).status).toBe(200);
    expect(await matches()).toBe(1);
    const [updated] = await withOrgTx(orgAId, tx => tx.select().from(fileEntries).where(eq(fileEntries.id, item!.id)));
    expect(updated).toMatchObject({ usageRights: "owned", rightsHolder: "Case Maker", licenseSpdx: "ORIGINAL-OWNED" });
    expect((await request("/files/bulk", orgAFullKey, "PATCH", { fileIds: [item!.id], addTags: ["broken"] })).status).toBe(200);
    expect(await matches()).toBe(0);
    expect((await request("/files/bulk", orgAFullKey, "PATCH", { fileIds: [item!.id], removeTags: ["broken"] })).status).toBe(200);
    expect(await matches()).toBe(1);
  });

  it.each(["md", "pdf"])("requires consent, isolates %s evidence, and leaves saved rights alone (#55)", async format => {
    const name = `terms55.${format}`;
    const clause = "Personal use only. Do not sell prints.";
    const bytes = format === "pdf" ? licensePdf(clause) : Buffer.from(clause);
    const digest = crypto.createHash("sha256").update(bytes).digest("hex");
    await fs.writeFile(path.join(orgAInboxDir, name), bytes);
    const [doc] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values({
      orgId: orgAId, storageSourceId: orgAInboxSourceId, relativePath: name, filename: name,
      category: "document", format, sha256: digest, rightsHolder: "Maker", usageRights: "unverified",
    }).returning());
    // ZIP with a single pack/README.txt member containing the same clause.
    const zip = Buffer.from("UEsDBBQAAAAAADBcjF1cQRgOJgAAACYAAAAPAAAAcGFjay9SRUFETUUudHh0UGVyc29uYWwgdXNlIG9ubHkuIERvIG5vdCBzZWxsIHByaW50cy5QSwECFAMUAAAAAAAwXIxdXEEYDiYAAAAmAAAADwAAAAAAAAAAAAAAgAEAAAAAcGFjay9SRUFETUUudHh0UEsFBgAAAAABAAEAPQAAAFMAAAAAAA==", "base64");
    const zipPath = path.join(orgAInboxDir, "terms55.zip");
    await fs.writeFile(zipPath, zip);
    const [parent, member] = await withOrgTx(orgAId, async tx => {
      const base = { orgId: orgAId, storageSourceId: orgAInboxSourceId, relativePath: "terms55.zip" };
      const [archive] = await tx.insert(fileEntries).values({
        ...base, filename: "terms55.zip", category: "archive", format: "zip",
      }).returning();
      const [child] = await tx.insert(fileEntries).values({
        ...base, filename: "README.txt", category: "document", format: "txt",
        parentArchiveId: archive!.id, innerPath: "pack/README.txt",
      }).returning();
      return [archive!, child!] as const;
    });
    const request = (key = orgAFullKey, id = doc!.id) => app.request(`/api/v1/files/${id}/license-review`, {
      method: "POST", headers: { "X-API-Key": key },
    });
    const configure = async (aiEnabled: boolean, jevLicenseTriageEnabled: boolean, key = orgAFullKey) => {
      const response = await app.request("/api/v1/settings/workspace", {
        method: "PATCH", headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ aiEnabled, jevLicenseTriageEnabled }),
      });
      expect(response.status).toBe(200);
    };
    const choice = (choice: string) => ({ type: "choice", choice, confidence: 0.97, probabilities: { [choice]: 0.97 } });
    const no = { type: "noul", noul: 0.01 };
    const answers = {
      has_license_terms: { type: "noul", noul: 0.99 }, license_spdx: choice("PROPRIETARY-PERSONAL"),
      allows_commercial_prints: no, requires_merchant_tier: no, forbids_file_redistribution: no,
      requires_attribution: no, conflicting_terms: no, cite_terms: choice("p1"), cite_contrary: choice("none"),
      cite_redistribution: choice("none"), cite_attribution: choice("none"), cite_merchant: choice("none"),
    };
    const mock = vi.fn<FetchLike>(async () => Response.json({ answers }));
    const previous = { ...config.typesafe };
    Object.assign(config.typesafe, { apiKey: "fixture-55", licenseTriageEnabled: true });
    vi.stubGlobal("fetch", mock);
    try {
      await configure(true, false);
      expect((await request()).status).toBe(403);
      await configure(false, true);
      expect((await request()).status).toBe(403);
      await configure(true, true);
      await configure(true, true, orgBFullKey);
      const unrelated = await app.request("/api/v1/settings/workspace", {
        method: "PATCH", headers: { "X-API-Key": orgAFullKey, "Content-Type": "application/json" },
        body: JSON.stringify({ description: "Workshop" }),
      });
      expect(await unrelated.json()).toMatchObject({
        settings: { aiEnabled: true, aiLicenseTriageEnabled: true, jevLicenseTriageEnabled: true },
      });
      expect((await request(orgAReadKey)).status).toBe(403);
      expect((await request(orgBFullKey)).status).toBe(404);
      expect(mock).not.toHaveBeenCalled();
      const detail = await app.request(`/api/v1/files/${doc!.id}`, { headers: { "X-API-Key": orgAFullKey } });
      expect(await detail.json()).toMatchObject({ licenseDocuments: [{ id: doc!.id, path: name }] });
      const response = await request();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ usageRights: "personal_only", document: { path: name },
        evidence: [{ excerpt: clause }] });
      expect(mock).toHaveBeenCalledTimes(1);
      if (format === "pdf") {
        const payload = JSON.parse(String(mock.mock.calls[0]![1]!.body)) as SystemOneRequestBody;
        expect(payload.assets).toBeUndefined();
        expect(payload.state.document_text).toEqual({ p1: clause });
        expect(await fs.readFile(path.join(orgAInboxDir, name))).toEqual(bytes);
        await withOrgTx(orgAId, tx => tx.update(fileEntries).set({ sha256: null }).where(eq(fileEntries.id, doc!.id)));
        await fs.writeFile(path.join(orgAInboxDir, name), licensePdf(""));
        expect((await request()).status).toBe(422);
        expect(mock).toHaveBeenCalledTimes(1);
        await fs.writeFile(path.join(orgAInboxDir, name), bytes);
      }
      const zipped = await request(orgAFullKey, member.id);
      expect(await zipped.json()).toMatchObject({ document: { path: "terms55.zip / pack/README.txt" },
        evidence: [{ excerpt: clause }] });
      expect(await fs.readFile(zipPath)).toEqual(zip);
      await withOrgTx(orgAId, tx => tx.update(fileEntries).set({ isHidden: true }).where(eq(fileEntries.id, parent.id)));
      expect((await request(orgAFullKey, member.id)).status).toBe(404);
      expect(mock).toHaveBeenCalledTimes(2);
      mock.mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect((await request()).status).toBe(502);
      mock.mockImplementationOnce(async () => {
        await configure(false, false);
        return Response.json({ answers });
      });
      expect((await request()).status).toBe(409);
      const rows = await withOrgTx(orgAId, tx => tx.select().from(aiEnrichments).where(eq(aiEnrichments.fileEntryId, doc!.id)));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.licenseReview).toMatchObject({ document: { path: name }, sha256: digest, answers,
        requestPayload: { state: { document_text: { p1: clause } } } });
      expect(JSON.stringify(rows)).not.toContain("fixture-55");
      const [saved] = await withOrgTx(orgAId, tx => tx.select().from(fileEntries).where(eq(fileEntries.id, doc!.id)));
      expect(saved).toMatchObject({ usageRights: "unverified", licenseSpdx: "UNKNOWN", rightsHolder: "Maker" });
    } finally {
      vi.unstubAllGlobals();
      Object.assign(config.typesafe, previous);
      await withOrgTx(orgAId, tx => tx.delete(fileEntries).where(inArray(fileEntries.id, [doc!.id, member.id, parent.id])));
      for (const orgId of [orgAId, orgBId]) {
        await withOrgTx(orgId, tx => tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgId)));
      }
    }
  });

  it("links creators only for authorized workspaces and verified profiles, and keeps manual search links available", async () => {
    const [primary, alias, other] = await withOrgTx(orgAId, tx => tx.insert(creators).values([
      { orgId: orgAId, name: "Match Fixture Forge", websiteUrl: "https://www.printables.com/@FixtureForge/?token=private-fixture", notes: "Private fixture notes" },
      { orgId: orgAId, name: "MatchFixtureForge", websiteUrl: "https://printables.com/@FixtureForge#about" },
      { orgId: orgAId, name: "Match Fixture Forge Studio", websiteUrl: "https://printables.com/@DifferentStudio", commercialTierName: "Unshared fixture tier" },
    ]).returning());
    const pair = [primary!.id, alias!.id];
    const otherPair = [alias!.id, other!.id];
    const [file, assigned, fallback] = await withOrgTx(orgAId, async tx => {
      const [sourceSet] = await tx.insert(modelSets).values({ orgId: orgAId, name: "Creator match fixture", creatorId: alias!.id }).returning();
      const files = await tx.insert(fileEntries).values([
        { filename: "linked-fixture-a.stl", creatorId: primary!.id, rightsHolder: "Original attribution" },
        { filename: "linked-fixture-b.stl", creatorId: alias!.id, rightsHolder: "Alias attribution" },
        { filename: "linked-fixture-c.stl", creatorId: null, rightsHolder: "Model Set attribution" },
      ].map(row => ({ ...row, orgId: orgAId, storageSourceId: orgARoSourceId, relativePath: row.filename,
        format: "stl", category: "mesh", usageRights: "personal_only" }))).returning();
      await tx.insert(modelSetItems).values({ modelSetId: sourceSet!.id, fileEntryId: files[2]!.id });
      return files;
    });
    const request = (path: string, method: string, body?: unknown, key = orgAFullKey) => app.request(`/api/v1${path}`, {
      method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const configure = (enabled: boolean, key = orgAFullKey) => request("/settings/workspace", "PATCH", {
      aiEnabled: enabled, aiCreatorMatchingEnabled: enabled,
    }, key);
    const compare = (selected = pair, key = orgAFullKey) => request("/creators/match", "POST", selected, key);
    const link = (selected: string[], linked: boolean, key = orgAFullKey) =>
      request("/creators/links", "PUT", { pair: selected, linked }, key);
    const search = async () => {
      const q = new URLSearchParams({ q: 'creator:"Match Fixture Forge" format:stl' });
      const res = await request(`/files?${q}`, "GET");
      expect(res.status).toBe(200);
      return res.json() as Promise<{ items: { id: string; rightsHolder: string; usageRights: string }[]; total: number }>;
    };
    const answer = { answers: {
      relationship: { type: "score", score: 1.9, confidence: 0.95 },
      same_name: { type: "noul", noul: 0.9 },
      same_account: { type: "noul", noul: 0.98 },
      same_brand: { type: "noul", noul: 0.97 },
    } };
    const mock = vi.fn<FetchLike>(async (url, init) => {
      const body = JSON.parse(String(init?.body)) as SystemOneRequestBody;
      expect(url).toBe("https://api.typesafe.ai/v1/systemone");
      expect(new Headers(init?.headers).has("TypeSafe-Danger-Zone-Images")).toBe(false);
      expect(body.assets).toBeUndefined();
      expect(body.state.creator_a).toMatchObject({ profile: { host: "printables.com", handle: "FixtureForge" } });
      expect(JSON.stringify(body.state)).not.toMatch(/private-fixture|fixture notes|fixture tier/);
      expect(Object.keys(body.questions)).toEqual(["relationship", "same_name", "same_account", "same_brand"]);
      return Response.json(answer);
    });
    const previous = { ...config.typesafe };
    Object.assign(config.typesafe, { apiKey: "synthetic-key", baseUrl: "https://api.typesafe.ai" });
    vi.stubGlobal("fetch", mock);
    try {
      expect((await compare()).status).toBe(403);
      expect((await link(pair, true, orgAReadKey)).status).toBe(403);
      expect(await search()).toMatchObject({ items: [{ id: file!.id }], total: 1 });
      expect((await configure(true)).status).toBe(200);
      expect((await configure(true, orgBFullKey)).status).toBe(200);
      expect((await compare(pair, orgBFullKey)).status).toBe(404);
      expect((await link(pair, true, orgBFullKey)).status).toBe(404);
      expect((await compare([pair[0]!, pair[0]!])).status).toBe(400);
      expect(mock).not.toHaveBeenCalled();
      expect(await (await compare(otherPair)).json()).toMatchObject({ pair: otherPair, sameProfile: false, recommendation: "manual_review" });
      expect(await withOrgTx(orgAId, tx => tx.select().from(creatorLinks))).toHaveLength(0);
      mock.mockImplementationOnce(async () => {
        await request(`/creators/${alias!.id}`, "PATCH", { websiteUrl: "https://printables.com/@ChangedAccount" });
        return Response.json(answer);
      });
      expect((await compare()).status).toBe(409);
      expect(await withOrgTx(orgAId, tx => tx.select().from(creatorLinks))).toHaveLength(0);
      await request(`/creators/${alias!.id}`, "PATCH", { websiteUrl: alias!.websiteUrl });
      expect(await (await compare([...pair].reverse())).json()).toMatchObject({ sameProfile: true, recommendation: "linked" });
      expect(await withOrgTx(orgAId, tx => tx.select().from(creatorLinks))).toMatchObject([{ source: "jev" }]);
      const found = await search();
      expect(found.items.map(row => row.id).sort()).toEqual([file!.id, assigned!.id, fallback!.id].sort());
      expect(found.items.map(row => row.rightsHolder).sort()).toEqual(["Alias attribution", "Model Set attribution", "Original attribution"]);
      expect(found.items.every(row => row.usageRights === "personal_only")).toBe(true);
      mock.mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect(await (await compare(otherPair)).json()).toMatchObject({ status: "unavailable" });
      expect((await configure(false)).status).toBe(200);
      expect((await link(pair, false)).status).toBe(200);
      expect((await search()).total).toBe(1);
      expect((await link(pair, true)).status).toBe(200);
      expect((await search()).total).toBe(3);
      expect(await withOrgTx(orgAId, tx => tx.select().from(creatorLinks))).toMatchObject([{ source: "manual" }]);
      expect((await compare()).status).toBe(403);
    } finally {
      vi.unstubAllGlobals();
      Object.assign(config.typesafe, previous);
      await withOrgTx(orgAId, tx => tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgAId)));
      await withOrgTx(orgBId, tx => tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgBId)));
    }
  });

  it("suggests pack roles locally, gates model suggestions, and applies only reviewed current members", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-pack-roles-"));
    const previous = { derivativesDir: config.derivativesDir, typesafe: { ...config.typesafe } };
    config.derivativesDir = root;
    Object.assign(config.typesafe, { apiKey: "fixture-key", baseUrl: "https://api.typesafe.ai" });
    const id = crypto.randomUUID();
    const preview = crypto.randomUUID();
    const key = `thumbnails/${orgAId}/${preview}.webp`;
    const common = { orgId: orgAId, storageSourceId: orgARoSourceId, category: "mesh", format: "stl", sha256: "fixture-sha" };
    const inputs = [
      { filename: "main.stl", relativePath: "main.stl" },
      { filename: "body.stl", relativePath: "pack.zip", innerPath: "no supports/body.stl" },
      { filename: "body_pre-supported.stl", relativePath: "body_pre-supported.stl" },
      { filename: "gear.stl", relativePath: "components/gear.stl" },
      { filename: "license.pdf", relativePath: "license.pdf", category: "document", format: "pdf" },
      { filename: "render.png", relativePath: "render.png", category: "media", format: "png" },
      { filename: "build.3mf", relativePath: "build.3mf", format: "3mf", extractedMetaJson: { slicerName: "OrcaSlicer" } },
      { filename: "X012.stl", relativePath: "private-root/a/b/c/d/X012.stl", id: preview, thumbnailKey: key },
      { filename: "legacy.stl", relativePath: "legacy.stl" },
      { filename: "hidden.stl", relativePath: "hidden.stl", isHidden: true },
      ...Array.from({ length: 20 }, (_, i) => ({ filename: `raw-${i}.stl`, relativePath: `raw-${i}.stl` })),
    ];
    const request = (suffix = "", method = "GET", body?: unknown, token = orgAFullKey) =>
      app.request(`/api/v1/model-sets/${id}/pack-roles${suffix}`, {
        method, headers: { "X-API-Key": token, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const enable = () => withOrgTx(orgAId, tx => tx.insert(workspaceSettings).values({
      orgId: orgAId, settingsJson: { aiEnabled: true, jevPackClassificationEnabled: true },
    }));
    const mock = vi.fn<FetchLike>(async (url, init) => {
      expect(url).toBe("https://api.typesafe.ai/v1/systemone");
      expect(new Headers(init?.headers).get("TypeSafe-Danger-Zone-Images")).toBe("true");
      const body = JSON.parse(String(init?.body)) as SystemOneRequestBody;
      expect(Object.keys(body.assets!)).toHaveLength(1);
      expect(body.questions.file_7).toMatchObject({ type: "choice" });
      expect(body.questions.file_8).toBeUndefined();
      expect(body.questions.file_9).toBeDefined();
      expect(JSON.stringify(body.state)).not.toMatch(/private-root|hidden.stl|raw-19.stl/);
      const bytes = Buffer.from(Object.values(body.assets!)[0]!.data_base64, "base64");
      expect(await sharp(bytes).metadata()).toMatchObject({ format: "jpeg", width: 512, height: 512 });
      return Response.json({ answers: {
        file_7: { type: "choice", choice: "assembly_component", confidence: .9, probabilities: { assembly_component: .92 } },
        file_9: { type: "choice", choice: "printable_primary", confidence: .3, probabilities: { printable_primary: .51 } },
        unexpected: { type: "choice", choice: "presupported_variant", confidence: 1, probabilities: { presupported_variant: 1 } },
      } });
    });
    vi.stubGlobal("fetch", mock);
    try {
      await fs.mkdir(path.dirname(path.join(root, key)), { recursive: true });
      await sharp({ create: { width: 300, height: 300, channels: 3, background: "#334499" } })
        .webp().toFile(path.join(root, key));
      await withOrgTx(orgAId, async tx => {
        const files = await tx.insert(fileEntries).values(inputs.map(row => ({ ...common, ...row }))).returning({ id: fileEntries.id });
        await tx.insert(modelSets).values({ id, orgId: orgAId, name: "Pack classification fixture" });
        await tx.insert(modelSetItems).values(files.map((file, i) => ({
          modelSetId: id, fileEntryId: file.id, role: i === 8 ? "reference" : "part", sortOrder: i,
        })));
      });
      const response = await request();
      expect(response.status).toBe(200);
      const page = await response.json() as PackRolePage;
      expect(page).toMatchObject({ total: inputs.length - 1, canEdit: true, modelEnabled: false, jevEnabled: false });
      expect(page.members).toHaveLength(PACK_ROLE_PAGE_SIZE);
      expect(page.members.slice(0, 7).map(row => row.suggestion?.role)).toEqual([
        "printable_primary", "unsupported_variant", "presupported_variant", "assembly_component",
        "license_or_docs", "render_photo", "slicer_project",
      ]);
      expect(page.members[8]).toMatchObject({ role: "reference", suggestion: null });
      expect((await request("/suggest", "POST")).status).toBe(403);
      expect((await request("", "GET", undefined, orgBFullKey)).status).toBe(404);
      const second = await (await request(`?offset=${PACK_ROLE_PAGE_SIZE}`)).json() as PackRolePage;
      expect(second.members).toHaveLength(inputs.length - 1 - PACK_ROLE_PAGE_SIZE);
      expect(mock).not.toHaveBeenCalled();
      await enable();
      const result = await (await request("/suggest", "POST")).json() as { members: PackRolePage["members"]; status: string };
      expect(result).toMatchObject({ status: "complete" });
      expect(result.members[7]).toMatchObject({ id: preview, role: "part", suggestion: { role: "assembly_component", source: "jev" } });
      expect(result.members[9]?.suggestion).toBeNull();
      expect(mock).toHaveBeenCalledTimes(1);
      mock.mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect(await (await request("/suggest", "POST")).json()).toMatchObject({ status: "unavailable", members: page.members });
      const firstChange = { id: page.members[0]!.id, revision: page.members[0]!.revision, role: "printable_primary" };
      const secondChange = { id: preview, revision: page.members[7]!.revision, role: "assembly_component" };
      expect((await request("", "PUT", [firstChange], orgAReadKey)).status).toBe(403);
      await withOrgTx(orgAId, tx => tx.update(fileEntries).set({ sha256: "new-file-version" }).where(eq(fileEntries.id, preview)));
      expect((await request("", "PUT", [firstChange, secondChange])).status).toBe(409);
      expect((await (await request()).json() as PackRolePage).members[0]!.role).toBe("part");
      expect(await (await request("", "PUT", [firstChange])).json()).toEqual({ saved: 1 });
      const stored = await (await request()).json() as PackRolePage;
      expect(stored.members[0]).toMatchObject({ role: "printable_primary", suggestion: null });
      expect(stored.members[8]).toMatchObject({ role: "reference" });
    } finally {
      vi.unstubAllGlobals();
      config.derivativesDir = previous.derivativesDir;
      Object.assign(config.typesafe, previous.typesafe);
      await withOrgTx(orgAId, async tx => {
        await tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgAId));
        await tx.delete(modelSets).where(eq(modelSets.id, id));
        await tx.delete(fileEntries).where(and(eq(fileEntries.orgId, orgAId), eq(fileEntries.storageSourceId, orgARoSourceId),
          inArray(fileEntries.relativePath, inputs.map(input => input.relativePath))));
      });
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("serves read-only MCP tools through a scoped key for one workspace", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const term = `mcpfixture${suffix}`;
    const file = { orgId: orgAId, storageSourceId: orgARoSourceId, format: "3mf", category: "mesh" };
    const [first, second, hidden, hiddenParent, trashed, replacement] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values([
      { ...file, filename: `${term}-a.3mf`, relativePath: `${term}-a.3mf`, licenseSpdx: "CC-BY-4.0", usageRights: "licensed",
        rightsHolder: "Fixture author", dimensionsMm: { x: 20, y: 15, z: 8 }, plateCount: 2,
        extractedMetaJson: { triangleCount: 48, plates: [{ index: 0, name: "Base", thumbnailKey: "fixture/internal.png" }, { index: 1, objectCount: 2 }] } },
      { ...file, filename: `${term}-b.3mf`, relativePath: `${term}-b.3mf`, dimensionsMm: { x: 40, y: 20, z: 3 } },
      { ...file, filename: `${term}-hidden.3mf`, relativePath: `${term}-hidden.3mf`, isHidden: true },
      { ...file, filename: `${term}-hidden.zip`, relativePath: `${term}-hidden.zip`, format: "zip", category: "archive", isHidden: true },
      { ...file, filename: `${term}-trash.3mf`, relativePath: `${term}-trash.3mf`, trashState: "trashed" },
      { ...file, filename: `${term}-v2.stl`, relativePath: `${term}-v2.stl`, format: "stl", dimensionsMm: { x: 45, y: 20, z: 3 } },
    ]).returning({ id: fileEntries.id }));
    const [hiddenChild] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values({
      ...file, filename: `${term}-member.3mf`, relativePath: `${term}-hidden.zip`, innerPath: `${term}-member.3mf`, parentArchiveId: hiddenParent!.id,
    }).returning({ id: fileEntries.id }));
    const [foreign] = await withOrgTx(orgBId, async tx => {
      const [source] = await tx.select({ id: storageSources.id }).from(storageSources).where(eq(storageSources.orgId, orgBId));
      return tx.insert(fileEntries).values({ ...file, orgId: orgBId, storageSourceId: source!.id,
        filename: `${term}-foreign.3mf`, relativePath: `${term}-foreign.3mf` }).returning({ id: fileEntries.id });
    });
    const [modelSet, revision] = await withOrgTx(orgAId, async tx => {
      const models = await tx.insert(modelSets).values(["v1", "v2"].map(version => ({
        orgId: orgAId, name: `${term} bracket ${version}`, usageRights: "personal_only" as const, rightsHolder: "Pack author", licenseSpdx: "CC-BY-NC-4.0",
      }))).returning({ id: modelSets.id });
      const members = [[first!, second!, hidden!, hiddenChild!, trashed!], [first!, replacement!]];
      await tx.insert(modelSetItems).values(members.flatMap((rows, index) => rows.map((row, sortOrder) => ({
        modelSetId: models[index]!.id, fileEntryId: row.id, sortOrder, role: "printable_primary",
      }))));
      return models;
    });
    const workspaceA = await withOrgTx(orgAId, async tx => {
      const [creatorA, creatorB] = await tx.insert(creators).values([
        { orgId: orgAId, name: `${term} Alpha`, websiteUrl: "https://example.test/creator", notes: "creator private notes" },
        { orgId: orgAId, name: `${term} Beta` },
      ]).returning({ id: creators.id });
      const [collectionA, collectionB] = await tx.insert(collections).values([
        { orgId: orgAId, name: `${term} Manual` },
        { orgId: orgAId, name: `${term} Smart`, isSmart: true, filterAstJson: { terms: [term] } },
      ]).returning({ id: collections.id });
      const [batch] = await tx.insert(printBatches).values({ orgId: orgAId, name: `${term} batch` }).returning({ id: printBatches.id });
      const queue = await tx.insert(printQueueItems).values([
        { orgId: orgAId, modelSetId: modelSet!.id, batchId: batch!.id, quantity: 4, completedCount: 2, status: "printing" },
        { orgId: orgAId, fileEntryId: first!.id, status: "queued", createdAt: new Date(1) },
        { orgId: orgAId, fileEntryId: hidden!.id, status: "queued", createdAt: new Date(2), notes: "queue private notes" },
      ]).returning({ id: printQueueItems.id });
      return { creatorA, creatorB, collectionA, collectionB, batch, queue };
    });
    const workspaceB = await withOrgTx(orgBId, async tx => {
      const [creator] = await tx.insert(creators).values({ orgId: orgBId, name: `${term} Foreign creator` }).returning({ id: creators.id });
      const [collection] = await tx.insert(collections).values({ orgId: orgBId, name: `${term} Foreign collection` }).returning({ id: collections.id });
      const [queued] = await tx.insert(printQueueItems).values({ orgId: orgBId, fileEntryId: foreign!.id, status: "done" }).returning({ id: printQueueItems.id });
      return { creator, collection, queued };
    });
    const writeOnly = generateApiKey();
    const expired = generateApiKey();
    await withOrgTx(orgAId, tx => tx.insert(apiKeys).values([
      { orgId: orgAId, userId: userAId, name: "MCP write fixture", keyPrefix: writeOnly.prefix, keyHash: writeOnly.hash, scopes: ["write"] },
      { orgId: orgAId, userId: userAId, name: "MCP expired fixture", keyPrefix: expired.prefix, keyHash: expired.hash, scopes: ["read"], expiresAt: new Date(0) },
    ]));
    const request = (headers?: Record<string, string>, body = "{}") => app.request("/api/v1/mcp", {
      method: "POST", headers: { Host: "localhost", "Content-Type": "application/json", ...headers }, body,
    });
    expect((await request()).status).toBe(401);
    expect((await request({ Authorization: "Bearer enm_invalid_fixture" })).status).toBe(401);
    expect((await request({ Authorization: `Bearer ${expired.rawKey}` })).status).toBe(401);
    expect((await request({ Authorization: `Bearer ${writeOnly.rawKey}` })).status).toBe(403);
    expect((await request({ "X-API-Key": orgAReadKey, "X-Enmesh-Org-Id": orgBId })).status).toBe(403);
    expect((await request({ "X-API-Key": orgAReadKey, Origin: "https://untrusted.example.test" })).status).toBe(403);
    expect((await request({ "X-API-Key": orgAReadKey, Host: "untrusted.example.test" })).status).toBe(403);
    expect((await request({ "X-API-Key": orgAReadKey }, JSON.stringify({ huge: "x".repeat(33_000) }))).status).toBe(413);
    const workspaceTools = ["list_creators", "list_collections", "get_print_queue_status"];
    for (const name of workspaceTools) {
      const toolCall = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } });
      expect((await request(undefined, toolCall)).status).toBe(401);
      expect((await request({ "X-API-Key": writeOnly.rawKey }, toolCall)).status).toBe(403);
    }

    const listener = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    const modern = new Client({ name: "enmesh-test", version: "1.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    const legacy = new Client({ name: "enmesh-legacy-test", version: "1.0.0" }, { supportedProtocolVersions: ["2025-11-25"] });
    try {
      await once(listener, "listening");
      const address = listener.address();
      if (!address || typeof address === "string") throw new Error("MCP test server did not start.");
      const url = new URL(`http://127.0.0.1:${address.port}/api/v1/mcp`);
      await modern.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${orgAReadKey}` } } }));
      await legacy.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { "X-API-Key": orgBFullKey } } }));
      for (const client of [modern, legacy]) {
        const { tools } = await client.listTools();
        expect(tools.map(tool => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
          ["search_models", true], ["get_model_details", true],
          ...workspaceTools.map(name => [name, true]),
        ]);
      }
      const search = (client: Client, args: Record<string, string | number>) => client.callTool({ name: "search_models", arguments: args });
      const details = (id: string, kind = "file", limit = 20, offset = 0) => modern.callTool({
        name: "get_model_details", arguments: { id, kind, limit, offset },
      });
      expect(await search(modern, { query: `${term} format:3mf`, limit: 1 })).toMatchObject({
        structuredContent: { items: [{ id: first!.id }], nextOffset: 1 },
      });
      expect(await search(modern, { query: `${term} format:3mf`, limit: 1, offset: 1 })).toMatchObject({
        structuredContent: { items: [{ id: second!.id }], nextOffset: null },
      });
      expect(await search(modern, { query: `${term} rights:licensed` })).toMatchObject({
        structuredContent: { items: [{ id: first!.id }], nextOffset: null },
      });
      expect(await search(legacy, { query: term })).toMatchObject({ structuredContent: { items: [{ id: foreign!.id }], nextOffset: null } });
      const revisions = { query: `${term} bracket`, kind: "model_set" };
      expect(await search(modern, revisions)).toMatchObject({
        structuredContent: { items: [{ id: modelSet!.id }, { id: revision!.id }], nextOffset: null },
      });
      expect(await search(legacy, revisions)).toMatchObject({ structuredContent: { items: [] } });
      expect(await legacy.callTool({ name: "get_model_details", arguments: { id: revision!.id, kind: "model_set" } }))
        .toMatchObject({ isError: true, content: [{ type: "text", text: "Model not found." }] });
      expect(await details(first!.id)).toMatchObject({ structuredContent: {
        usageRights: "licensed", rightsHolder: "Fixture author", licenseSpdx: "CC-BY-4.0", dimensionsMm: { x: 20, y: 15, z: 8 },
        geometry: { triangleCount: 48 }, plateCount: 2, plates: [{ index: 0, name: "Base" }, { index: 1, objectCount: 2 }],
      } });
      const setResult = await details(modelSet!.id, "model_set", 1);
      expect(setResult).toMatchObject({ structuredContent: {
        usageRights: "personal_only", rightsHolder: "Pack author", licenseSpdx: "CC-BY-NC-4.0",
        members: { items: [{ id: first!.id, role: "printable_primary" }], nextOffset: 1 },
      } });
      expect(await details(modelSet!.id, "model_set", 2, 1)).toMatchObject({
        structuredContent: { members: { items: [{ id: second!.id, dimensionsMm: { x: 40, y: 20, z: 3 } }], nextOffset: null } },
      });
      expect(await details(revision!.id, "model_set")).toMatchObject({
        structuredContent: { members: { items: [
          { id: first!.id }, { id: replacement!.id, dimensionsMm: { x: 45, y: 20, z: 3 } },
        ], nextOffset: null } },
      });
      expect(JSON.stringify(await details(first!.id))).not.toContain("fixture/internal.png");
      for (const id of [foreign!.id, hidden!.id, hiddenChild!.id, trashed!.id, crypto.randomUUID()]) {
        expect(await details(id)).toMatchObject({ isError: true, content: [{ type: "text", text: "Model not found." }] });
      }
      const callTool = (client: Client, name: string, args: Record<string, string | number> = {}) => client.callTool({ name, arguments: args });
      const creatorsPage = await callTool(modern, "list_creators", { query: term, limit: 1 });
      expect(creatorsPage).toMatchObject({ structuredContent: { items: [{ id: workspaceA.creatorA!.id, websiteUrl: "https://example.test/creator" }], nextOffset: 1 } });
      expect(JSON.stringify(creatorsPage)).not.toContain("creator private notes");
      expect(await callTool(modern, "list_creators", { query: term, limit: 1, offset: 1 })).toMatchObject({
        structuredContent: { items: [{ id: workspaceA.creatorB!.id }], nextOffset: null },
      });
      expect(await callTool(legacy, "list_creators", { query: term })).toMatchObject({ structuredContent: { items: [{ id: workspaceB.creator!.id }] } });
      expect(await callTool(modern, "list_collections", { query: term })).toMatchObject({ structuredContent: {
        items: [{ id: workspaceA.collectionA!.id, isSmart: false }, { id: workspaceA.collectionB!.id, isSmart: true }], nextOffset: null,
      } });
      expect(await callTool(legacy, "list_collections", { query: term })).toMatchObject({ structuredContent: { items: [{ id: workspaceB.collection!.id }] } });

      const queueCounts = { printing: 1, queued: 2, done: 0, failed: 0 };
      expect(await callTool(modern, "get_print_queue_status", { status: "printing" })).toMatchObject({ structuredContent: {
        counts: queueCounts, items: [{ id: workspaceA.queue[0]!.id, batchName: `${term} batch`, modelSetId: modelSet!.id, quantity: 4, completedCount: 2, status: "printing" }],
      } });
      expect(await callTool(modern, "get_print_queue_status", { status: "queued", limit: 1 })).toMatchObject({ structuredContent: {
        counts: queueCounts, items: [{ id: workspaceA.queue[1]!.id, fileEntryId: first!.id }], nextOffset: 1,
      } });
      const hiddenQueued = await callTool(modern, "get_print_queue_status", { status: "queued", limit: 1, offset: 1 });
      expect(hiddenQueued).toMatchObject({ structuredContent: {
        counts: queueCounts, items: [{ id: workspaceA.queue[2]!.id, fileEntryId: null, filename: null }], nextOffset: null,
      } });
      expect(JSON.stringify(hiddenQueued)).not.toContain("queue private notes");
      expect(await callTool(legacy, "get_print_queue_status")).toMatchObject({ structuredContent: {
        counts: { printing: 0, queued: 0, done: 1, failed: 0 }, items: [{ id: workspaceB.queued!.id, fileEntryId: foreign!.id }], nextOffset: null,
      } });
    } finally {
      await Promise.all([modern.close(), legacy.close()]);
      await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
      await withOrgTx(orgAId, tx => tx.delete(printQueueItems)
        .where(and(eq(printQueueItems.orgId, orgAId), inArray(printQueueItems.id, workspaceA.queue.map(row => row.id)))));
      await withOrgTx(orgBId, tx => tx.delete(printQueueItems)
        .where(and(eq(printQueueItems.orgId, orgBId), eq(printQueueItems.id, workspaceB.queued!.id))));
    }
  });

  it("isolates printer connections and binds encrypted credentials to the saved address", async () => {
    const savedSecret = config.betterAuthSecret;
    const savedOrigins = config.printerOrigins;
    const origin = "http://192.168.7.8:7125";
    const input = { name: "Printer A", kind: "moonraker", origin, apiKey: "fixture-printer-key" };
    const request = (suffix = "", method = "GET", body?: unknown, token = orgAFullKey) =>
      app.request("/api/v1/printers" + suffix, {
        method, headers: { "X-API-Key": token, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const status = vi.spyOn(printerAdapters.moonraker, "status").mockResolvedValue({ state: "idle" });
    try {
      config.printerOrigins = "";
      expect((await request("", "POST", input)).status).toBe(400);
      config.printerOrigins = orgAId + "=" + origin;
      expect((await request("", "POST", input, orgAReadKey)).status).toBe(403);
      expect((await request("", "POST", input, orgBFullKey)).status).toBe(400);
      expect((await request("", "POST", { ...input, apiKey: "line\nbreak" })).status).toBe(400);
      config.betterAuthSecret = "enmesh-dev-secret-change-in-production-32bytes";
      expect((await request("", "POST", input)).status).toBe(409);
      config.betterAuthSecret = crypto.randomBytes(32).toString("hex");
      const res = await request("", "POST", input);
      expect(res.status).toBe(201);
      const created = await res.json() as { id: string };
      expect(created).toEqual({ id: expect.any(String), name: input.name, kind: input.kind });
      expect((await request("", "POST", input)).status).toBe(409);
      const read = await request("", "GET", undefined, orgAReadKey);
      expect(await read.json()).toEqual({ items: [created] });
      expect(read.headers.get("cache-control")).toContain("no-store");
      expect(await (await request("", "GET", undefined, orgBFullKey)).json()).toMatchObject({ items: [], setup: { availableOrigins: [] } });
      const path = "/" + created.id;
      expect((await request(path + "/status", "GET", undefined, orgBFullKey)).status).toBe(404);
      expect((await request(path, "DELETE", undefined, orgBFullKey)).status).toBe(404);
      expect((await request(path, "DELETE", undefined, orgAReadKey)).status).toBe(403);
      expect(status).not.toHaveBeenCalled();
      expect(await (await request(path + "/status", "GET", undefined, orgAReadKey)).json()).toEqual({ state: "idle" });
      expect(status).toHaveBeenCalledWith({ orgId: orgAId, origin, apiKey: input.apiKey });
      await withOrgTx(orgAId, async tx => {
        const filter = and(eq(workspacePrinters.id, created.id), eq(workspacePrinters.orgId, orgAId));
        const [stored] = await tx.select().from(workspacePrinters).where(filter);
        expect(stored?.encryptedKey).toMatch(/^v1:/);
        expect(stored?.encryptedKey).not.toContain(input.apiKey);
        await tx.update(workspacePrinters).set({ origin: "http://192.168.7.9:7125" }).where(filter);
      });
      expect(await (await request(path + "/status")).json()).toEqual({ state: "key_unreadable" });
      expect(status).toHaveBeenCalledTimes(1);
      expect((await request(path, "DELETE")).status).toBe(200);
      expect((await request(path + "/status")).status).toBe(404);
    } finally {
      status.mockRestore();
      config.betterAuthSecret = savedSecret;
      config.printerOrigins = savedOrigins;
    }
  });

  it("requires explicit dispatch consent, reserves both item and printer, and never retries a lost acknowledgement", async () => {
    const original = {
      printerOrigins: config.printerOrigins, dispatchOrigins: config.dispatchOrigins,
      trustedProxyHeaders: config.trustedProxyHeaders, trustedProxySecret: config.trustedProxySecret,
    };
    const origin = "http://192.168.7.7:7125";
    const email = "alpha-" + userAId.slice(-8) + "@example.test";
    const call = (path: string, method = "GET", body?: object, headers: Record<string, string> = {}) =>
      app.request("/api/v1" + path, {
        method, body: body && JSON.stringify(body), headers: {
          [config.trustedProxyUserHeader]: email, "Content-Type": "application/json", ...headers,
        },
      });
    const post = async (path: string, body: object) => {
      const res = await call(path, "POST", body);
      expect(res.status).toBe(201);
      return await res.json() as { id: string; dispatchVersion: string; version: string };
    };
    const bytes = Buffer.from("; simulated job\n");
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    const name = "dispatch-test.gcode";
    const status = vi.spyOn(printerAdapters.moonraker, "status").mockResolvedValue({ state: "idle" });
    const upload = vi.spyOn(printerAdapters.moonraker.dispatch!, "upload").mockResolvedValue("test.gcode");
    const start = vi.spyOn(printerAdapters.moonraker.dispatch!, "start").mockResolvedValue("started");
    try {
      Object.assign(config, { printerOrigins: orgAId + "=" + origin, dispatchOrigins: "",
        trustedProxyHeaders: true, trustedProxySecret: undefined });
      const printer = await post("/printers", { name: "Local printer", kind: "moonraker", origin });
      const dispatchPath = "/printers/" + printer.id + "/dispatch";
      const [file] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values({
        orgId: orgAId, storageSourceId: orgAInboxSourceId, filename: name, relativePath: name,
        category: "gcode", format: "gcode", sha256, sizeBytes: bytes.length,
      }).returning());
      const add = (quantity: number) => post("/print-queue", { quantity, fileEntryId: file!.id });
      const item = await add(1);
      const second = await add(1);
      const multiple = await add(2);
      const itemPath = "/print-queue/" + item.id;
      const read = async () => {
        const data = await (await call("/print-queue")).json() as {
          items: { id: string; dispatchVersion: string; dispatchSha256: string }[];
        };
        return data.items.find(row => row.id === item.id)!;
      };
      const request = { queueItemId: item.id, version: item.dispatchVersion, sha256,
        printerVersion: printer.version, confirmStart: true, bedReady: true };
      const send = async () => call(dispatchPath, "POST", { ...request, version: (await read()).dispatchVersion });
      expect((await read()).dispatchSha256).toBe(sha256);
      expect((await call(dispatchPath, "POST", request)).status).toBe(403);
      config.dispatchOrigins = config.printerOrigins;
      expect((await call(dispatchPath, "POST", request)).status).toBe(403);
      const grant = await call("/printers/" + printer.id + "/grants", "POST", {
        version: printer.version, grants: { owner: ["upload", "start"], admin: [] },
      });
      expect(grant.status).toBe(200);
      const granted = await grant.json() as { version: string };
      request.printerVersion = granted.version;
      const maintenance = "/workshop/maintenance/printers/" + printer.id + "/pause";
      expect((await call(maintenance, "PUT", { paused: true })).status).toBe(200);
      expect((await send()).status).toBe(409);
      expect(status).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
      expect((await call(maintenance, "PUT", { paused: false })).status).toBe(200);
      expect((await call(dispatchPath, "POST", { ...request, confirmStart: false })).status).toBe(400);
      expect((await call(dispatchPath, "POST", { ...request, filename: "untrusted.gcode" })).status).toBe(400);
      for (const key of [orgAReadKey, orgAFullKey, orgBFullKey]) {
        expect((await call(dispatchPath, "POST", request, { "X-API-Key": key })).status).toBe(403);
      }
      expect((await call(dispatchPath, "POST", request, { [config.trustedProxyUserHeader]: "beta-" + userBId.slice(-8) + "@example.test" })).status).toBe(404);
      expect((await call(dispatchPath, "POST", { ...request, queueItemId: multiple.id, version: multiple.dispatchVersion })).status).toBe(409);
      expect((await call(dispatchPath, "POST", { ...request, sha256: "0".repeat(64) })).status).toBe(409);
      await fs.writeFile(path.join(orgAInboxDir, name), Buffer.alloc(bytes.length, 65));
      expect((await send()).status).toBe(409);
      expect(status).not.toHaveBeenCalled();
      await fs.writeFile(path.join(orgAInboxDir, name), bytes);
      const uploadOnly = await call(dispatchPath, "POST", {
        queueItemId: second.id, version: second.dispatchVersion, printerVersion: granted.version,
        sha256, confirmStart: false, confirmUpload: true,
      });
      expect(uploadOnly.status).toBe(200);
      expect(await uploadOnly.json()).toEqual({ uploaded: true });
      expect(start).not.toHaveBeenCalled();
      status.mockClear();
      upload.mockClear();
      status.mockResolvedValueOnce({ state: "printing" });
      expect((await send()).status).toBe(409);
      expect(upload).not.toHaveBeenCalled();
      status.mockResolvedValueOnce({ state: "idle" }).mockResolvedValueOnce({ state: "paused" });
      expect((await send()).status).toBe(409);
      expect(start).not.toHaveBeenCalled();
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      start.mockImplementationOnce(async () => { await gate; throw new Error("lost acknowledgement"); });
      const version = (await read()).dispatchVersion;
      const pending = call(dispatchPath, "POST", { ...request, version });
      await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
      expect((await call(maintenance, "PUT", { paused: true })).status).toBe(409);
      expect((await call(dispatchPath, "POST", { ...request, version })).status).toBe(409);
      expect((await call(dispatchPath, "POST", { ...request, queueItemId: second.id, version: second.dispatchVersion })).status).toBe(409);
      expect((await call(itemPath, "PATCH", { status: "printing" })).status).toBe(409);
      expect((await call(itemPath, "DELETE")).ok).toBe(false);
      expect((await call("/printers/" + printer.id, "DELETE")).status).toBe(409);
      const resolve = "/printers/dispatch/" + item.id + "/resolve";
      expect((await call(resolve, "POST", { version: (await read()).dispatchVersion, outcome: "not_started" })).status).toBe(409);
      release();
      expect((await pending).status).toBe(502);
      const unknown = await read();
      expect(unknown).toMatchObject({ status: "queued", dispatchState: "unknown" });
      expect((await send()).status).toBe(409);
      expect(unknown).toMatchObject({ dispatchRecoverable: true });
      const answer = { version: unknown.dispatchVersion, outcome: "not_started" };
      const started = { ...answer, outcome: "started" };
      status.mockResolvedValueOnce({ state: "printing", filename: "other.gcode" });
      expect((await call(resolve, "POST", started)).status).toBe(409);
      status.mockResolvedValueOnce({ state: "paused" });
      expect((await call(resolve, "POST", started)).status).toBe(409);
      expect((await read()).dispatchVersion).toBe(unknown.dispatchVersion);
      expect((await call(resolve, "POST", answer, { "X-API-Key": orgAFullKey })).status).toBe(403);
      status.mockResolvedValueOnce({ state: "cancelled" });
      expect((await call(resolve, "POST", answer)).status).toBe(200);
      expect((await call(resolve, "POST", answer)).status).toBe(409);
      expect((await call(dispatchPath, "POST", { ...request, version })).status).toBe(409);
      expect(start).toHaveBeenCalledOnce();
      expect((await send()).status).toBe(200);
      expect(await read()).toMatchObject({ status: "printing", dispatchState: "started", dispatchPrinterId: printer.id });
      expect((await send()).status).toBe(409);
      expect(start).toHaveBeenCalledTimes(2);
      expect((await call(itemPath, "PATCH", { status: "done" })).status).toBe(200);
      // Pre-upgrade claims have no action row or recoverable upload name.
      await withOrgTx(orgAId, tx => tx.update(printQueueItems).set({
        dispatchState: "sending", dispatchAt: new Date(Date.now() - 180_000), dispatchPrinterId: printer.id,
        status: "queued",
      }).where(and(eq(printQueueItems.orgId, orgAId), eq(printQueueItems.id, item.id))));
      const interrupted = await read();
      expect(interrupted).toMatchObject({ dispatchRecoverable: true });
      status.mockResolvedValueOnce({ state: "printing", filename: "other.gcode" });
      expect((await call(resolve, "POST", { version: interrupted.dispatchVersion, outcome: "started" })).status).toBe(409);
      const legacy = { state: "printing" as const, filename: "enmesh-" + crypto.randomUUID() + ".gcode" };
      status.mockResolvedValueOnce(legacy);
      const checked = await (await call("/printers/" + printer.id + "/check")).json() as { checkedAt: string };
      const decision = { version: interrupted.dispatchVersion, outcome: "started", checkedAt: checked.checkedAt };
      status.mockResolvedValueOnce({ ...legacy, filename: "unrelated.gcode" });
      expect((await call(resolve, "POST", decision)).status).toBe(409);
      status.mockResolvedValueOnce(legacy);
      expect((await call(resolve, "POST", decision)).status).toBe(200);
      expect(start).toHaveBeenCalledTimes(2);
      expect((await call(itemPath, "PATCH", { status: "done" })).status).toBe(200);
      expect((await call("/printers/" + printer.id, "DELETE")).status).toBe(200);
      for (const row of [item, second, multiple]) await call("/print-queue/" + row.id, "DELETE");
      await withOrgTx(orgAId, tx => tx.delete(fileEntries).where(eq(fileEntries.id, file!.id)));
    } finally {
      Object.assign(config, original);
      status.mockRestore();
      upload.mockRestore();
      start.mockRestore();
    }
  });

  it("tests FilaMan before import and preserves independent spool identities, assignments and sync time", async () => {
    const original = config.spoolmanOrigins;
    const origin = "http://192.168.7.9:8000";
    const input = { name: "Shelf", kind: "filaman", origin };
    const spool = { id: 12, filament: { material: "PLA", name: "Sky" }, remaining_weight: 0 };
    const read = vi.spyOn(inventory, "readSpools").mockResolvedValue({ spools: [spool] });
    const call = (path: string, method = "GET", body?: object, key = orgAFullKey) =>
      app.request("/api/v1" + path, {
        method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      });
    const add = async (path: string, body: object) => {
      const res = await call(path, "POST", body);
      expect(res.status).toBe(201);
      return (await res.json() as { id: string }).id;
    };
    const items = async (path: string, key = orgAFullKey) =>
      (await (await call(path, "GET", undefined, key)).json() as {
        items: { id: string; lastSyncedAt?: string | null; inventoryProvider?: string }[];
      }).items;
    try {
      config.spoolmanOrigins = orgAId + "=" + origin;
      const test = "/printers/test-filaman";
      expect((await call(test, "POST", { origin }, orgAReadKey)).status).toBe(403);
      expect((await call(test, "POST", { origin }, orgBFullKey)).status).toBe(400);
      expect((await call("/printers", "POST", { ...input, apiKey: "unused" })).status).toBe(400);
      expect(read).not.toHaveBeenCalled();
      read.mockResolvedValueOnce({ error: "unauthorized" });
      expect(await (await call(test, "POST", { origin })).text()).toContain("IP filter");
      expect(await (await call(test, "POST", { origin })).json()).toEqual({ active: 1 });
      expect(read).toHaveBeenCalledWith({ orgId: orgAId, origin }, "filaman");
      expect(await items("/printers")).toEqual([]);
      expect(await items("/filaments")).toEqual([]);

      // The same host used to run Spoolman with the same spool number.
      const previous = "/printers/" + await add("/printers", { ...input, kind: "spoolman" });
      expect((await call(previous + "/sync", "POST")).status).toBe(200);
      await call(previous, "DELETE");
      const path = "/printers/" + await add("/printers", input);
      expect((await items("/printers"))[0]?.lastSyncedAt).toBeNull();
      expect((await call(path + "/status")).status).toBe(400);
      expect((await call(path + "/sync", "POST", {}, orgBFullKey)).status).toBe(404);
      expect((await call(path + "/sync", "POST")).status).toBe(200);
      const first = await items("/filaments");
      expect(first).toHaveLength(2);
      const local = first.find(row => row.inventoryProvider === "filaman")!;
      expect(local).toMatchObject({ spoolmanId: 12, remainingGrams: 0, spoolmanMissing: false });
      expect(await items("/filaments", orgBFullKey)).toEqual([]);
      const synced = await items("/printers");
      expect(synced[0]?.lastSyncedAt).toEqual(expect.any(String));
      read.mockResolvedValueOnce({ error: "incomplete" });
      expect((await call(path + "/sync", "POST")).status).toBe(502);
      expect(await items("/printers")).toEqual(synced);
      expect(await items("/filaments")).toEqual(first);

      const [file] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values({
        orgId: orgAId, storageSourceId: orgARoSourceId, filename: "shelf.stl",
        relativePath: "shelf.stl", format: "stl", category: "model",
      }).returning({ id: fileEntries.id }));
      const item = await add("/print-queue", { fileEntryId: file!.id, filamentId: local.id, quantity: 1 });
      await call(path, "DELETE");
      expect(await items("/filaments")).toEqual(first.map(row => row.id === local.id ? {
        ...row, reservations: [{ queueId: item, sourceId: file!.id, plateIndex: 0, grams: null }],
      } : row));
      const reconnect = "/printers/" + await add("/printers", input);
      read.mockResolvedValueOnce({ spools: [] });
      expect((await call(reconnect + "/sync", "POST")).status).toBe(200);
      expect(await items("/filaments")).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: local.id, remainingGrams: null, spoolmanMissing: true }),
        first.find(row => row.inventoryProvider === "spoolman")!,
      ]));
      read.mockResolvedValueOnce({ spools: [{ ...spool, remaining_weight: 45.5 }] });
      expect((await call(reconnect + "/sync", "POST")).status).toBe(200);
      expect(await items("/filaments")).toHaveLength(2);
      expect(await items("/filaments")).toContainEqual(expect.objectContaining({
        id: local.id, remainingGrams: 45.5, spoolmanMissing: false,
      }));
      expect(await items("/print-queue")).toMatchObject([{ id: item, filamentId: local.id }]);
      await call(reconnect, "DELETE");
      await call("/print-queue/" + item, "DELETE");
      for (const row of first) await call("/filaments/" + row.id, "DELETE");
      await withOrgTx(orgAId, tx => tx.delete(fileEntries).where(eq(fileEntries.id, file!.id)));
    } finally {
      config.spoolmanOrigins = original;
      read.mockRestore();
    }
  });

  it("imports complete Spoolman snapshots by workspace and keeps local spool references", async () => {
    const original = { spoolmanOrigins: config.spoolmanOrigins, betterAuthSecret: config.betterAuthSecret };
    const origin = "http://192.168.7.9:7912";
    const input = { kind: "spoolman", name: "Workshop", origin, apiKey: "fixture-only" };
    const spool = { id: 12, filament: { name: "Sky", material: "PLA", color_hex: "123456FF", vendor: { name: "Test" } }, remaining_weight: 600 };
    const read = vi.spyOn(inventory, "readSpools").mockResolvedValue({ spools: [spool, { ...spool, id: 13 }] });
    const call = (path: string, method = "GET", body?: object, key = orgAFullKey) =>
      app.request("/api/v1" + path, {
        method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      });
    const add = async (path: string, body: object) => {
      const res = await call(path, "POST", body);
      expect(res.status).toBe(201);
      return (await res.json() as { id: string }).id;
    };
    const list = async (key = orgAFullKey) => (await (await call("/filaments", "GET", undefined, key)).json() as {
      items: { id: string; spoolmanId: number | null }[];
    }).items;
    try {
      config.betterAuthSecret = crypto.randomBytes(32).toString("hex");
      config.spoolmanOrigins = orgAId + "=" + origin;
      const manual = await add("/filaments", { brand: "Test", material: "PLA", colorName: "Sky", colorHex: "#123456", remainingGrams: 45 });
      const path = "/printers/" + await add("/printers", input);
      expect((await call(path + "/status")).status).toBe(400);
      expect((await call(path + "/sync", "POST", {}, orgAReadKey)).status).toBe(403);
      expect((await call(path + "/sync", "POST", {}, orgBFullKey)).status).toBe(404);
      expect((await app.request("/api/v1" + path + "/sync", { method: "POST", headers: { "X-API-Key": orgAFullKey } })).status).toBe(415);
      expect(read).not.toHaveBeenCalled();
      expect(await (await call(path + "/sync", "POST")).json()).toEqual({ synced: 2 });
      expect(read).toHaveBeenCalledWith({ orgId: orgAId, origin, apiKey: input.apiKey }, "spoolman");
      const first = await list();
      expect(first).toHaveLength(3);
      expect(first[0]).not.toHaveProperty("spoolmanSource");
      expect(await list(orgBFullKey)).toEqual([]);
      const local = first.find(row => row.spoolmanId === spool.id)!;
      expect(local).toMatchObject({ colorHex: "#123456", remainingGrams: 600, spoolmanMissing: false });
      expect((await call("/filaments/" + local.id, "PATCH", { remainingGrams: 1 })).status).toBe(404);
      const [file] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values({
        orgId: orgAId, storageSourceId: orgARoSourceId, filename: "spool.stl",
        relativePath: "spool.stl", format: "stl", category: "model",
      }).returning({ id: fileEntries.id }));
      const item = await add("/print-queue", { fileEntryId: file!.id, filamentId: local.id, quantity: 1 });
      const reserved = await list();
      expect(reserved).toEqual(first.map(row => row.id === local.id ? {
        ...row, reservations: [{ queueId: item, sourceId: file!.id, plateIndex: 0, grams: null }],
      } : row));
      read.mockResolvedValueOnce({ error: "incomplete" });
      expect((await call(path + "/sync", "POST")).status).toBe(502);
      expect(await list()).toEqual(reserved);
      await call(path, "DELETE");
      const reconnect = "/printers/" + await add("/printers", input);
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      read.mockClear().mockImplementationOnce(async () => {
        await gate;
        return { spools: [] };
      });
      const slow = call(reconnect + "/sync", "POST");
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
      read.mockResolvedValueOnce({ spools: [{ ...spool, remaining_weight: 333.5 }] });
      expect((await call(reconnect + "/sync", "POST")).status).toBe(200);
      release();
      expect((await slow).status).toBe(409);
      expect(await list()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: manual, remainingGrams: 45 }),
        expect.objectContaining({ id: local.id, remainingGrams: 333.5, spoolmanMissing: false }),
        expect.objectContaining({ spoolmanId: 13, remainingGrams: null, spoolmanMissing: true }),
      ]));
      expect(await (await call("/print-queue")).json()).toMatchObject({ items: [{ id: item, filamentId: local.id }] });
      await call(reconnect, "DELETE");
      await call("/print-queue/" + item, "DELETE");
      for (const row of first) await call("/filaments/" + row.id, "DELETE");
      await withOrgTx(orgAId, tx => tx.delete(fileEntries).where(eq(fileEntries.id, file!.id)));
    } finally {
      Object.assign(config, original);
      read.mockRestore();
    }
  });

  it("isolates workspace provider keys, encrypts them, and tests credentials without model requests", async () => {
    const savedSecret = config.betterAuthSecret;
    const prefix = "/api/v1/settings/workspace/providers";
    const synthetic = {
      anthropic: "fixture-anthropic-key",
      gemini: "fixture-gemini-key",
      openai: "fixture-openai-key",
      openrouter: "fixture-openrouter-key",
    };
    const rotated = "fixture-openrouter-rotated";
    const request = (suffix = "", method = "GET", body?: unknown, token = orgAFullKey) => app.request(`${prefix}${suffix}`, {
      method, headers: { "X-API-Key": token, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const mock = vi.fn<FetchLike>(async (url, init) => {
      expect(init).toMatchObject({ method: "GET", redirect: "error" });
      expect(init?.body).toBeUndefined();
      const headers = new Headers(init?.headers);
      switch (url) {
        case "https://api.anthropic.com/v1/models?limit=1":
          expect(headers.get("x-api-key")).toBe(synthetic.anthropic);
          expect(headers.get("anthropic-version")).toBe("2026-10-21");
          return Response.json({ data: [{ id: "fixture" }] });
        case "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1":
          expect(headers.get("x-goog-api-key")).toBe(synthetic.gemini);
          return Response.json({ error: "Fixture provider response" }, { status: 400 });
        case "https://api.openai.com/v1/models":
          expect(Array.from(headers)).toEqual([["authorization", `Bearer ${synthetic.openai}`]]);
          return Response.json({ object: "list", data: [{ id: "fixture" }] });
        case "https://openrouter.ai/api/v1/key":
          expect(headers.get("authorization")).toBe(`Bearer ${rotated}`);
          return Response.json({ data: { label: "fixture" } });
        default:
          throw new Error("Unexpected provider origin.");
      }
    });
    vi.stubGlobal("fetch", mock);
    try {
      config.betterAuthSecret = "change-me-to-a-random-32-byte-secret-in-production";
      expect((await request("/anthropic", "PUT", { apiKey: synthetic.anthropic })).status).toBe(409);
      config.betterAuthSecret = crypto.randomBytes(32).toString("hex");
      expect(await (await request()).json()).toEqual({ storageReady: true, configured: [] });
      expect((await request("", "GET", undefined, orgAReadKey)).status).toBe(403);
      expect((await request("/gemini", "PUT", { apiKey: "fixture key with spaces" })).status).toBe(400);
      expect((await request("/anthropic", "PUT", { apiKey: synthetic.anthropic }, orgAReadKey)).status).toBe(403);
      for (const [provider, apiKey] of Object.entries(synthetic)) {
        const saved = await request(`/${provider}`, "PUT", { apiKey });
        expect(saved.status).toBe(200);
        expect(await saved.json()).toEqual({ configured: true });
      }
      const list = await request();
      expect(list.headers.get("cache-control")).toBe("no-store");
      expect(await list.json()).toEqual({ storageReady: true, configured: Object.keys(synthetic) });
      expect(await (await request("", "GET", undefined, orgBFullKey)).json()).toEqual({ storageReady: true, configured: [] });
      expect(await (await request("/anthropic/test", "POST", undefined, orgBFullKey)).json()).toEqual({ status: "missing" });
      expect(await (await request("/openai/test", "POST", undefined, orgBFullKey)).json()).toEqual({ status: "missing" });
      expect((await request("/openai/test", "POST", undefined, orgAReadKey)).status).toBe(403);
      expect(mock).not.toHaveBeenCalled();
      const before = await withOrgTx(orgAId, tx => tx.select().from(workspaceProviderKeys).where(eq(workspaceProviderKeys.orgId, orgAId)));
      expect(before).toHaveLength(4);
      for (const row of before) {
        expect(row.encryptedKey).toMatch(/^v1:/);
        expect(row.encryptedKey).not.toContain(synthetic[row.provider]);
      }
      // A ciphertext copied between workspaces cannot be opened in the other workspace.
      const anthropic = before.find(row => row.provider === "anthropic")!;
      await withOrgTx(orgBId, tx => tx.insert(workspaceProviderKeys).values({ ...anthropic, orgId: orgBId }));
      expect(await (await request("/anthropic/test", "POST", undefined, orgBFullKey)).json()).toEqual({ status: "unreadable" });
      expect(mock).not.toHaveBeenCalled();
      expect((await request("/openrouter", "PUT", { apiKey: rotated })).status).toBe(200);
      expect(await (await request("/anthropic/test", "POST")).json()).toEqual({ status: "valid" });
      expect(await (await request("/gemini/test", "POST")).json()).toEqual({ status: "rejected" });
      expect(await (await request("/openai/test", "POST")).json()).toEqual({ status: "valid" });
      mock.mockResolvedValueOnce(Response.json({ error: `Private provider details ${synthetic.openai}` }, { status: 401 }));
      expect(await (await request("/openai/test", "POST")).json()).toEqual({ status: "rejected" });
      mock.mockResolvedValueOnce(new Response(null, { status: 429 }));
      expect(await (await request("/openai/test", "POST")).json()).toEqual({ status: "unavailable" });
      expect(await (await request("/openrouter/test", "POST")).json()).toEqual({ status: "valid" });
      mock.mockRejectedValueOnce(new Error("Fixture network details"));
      expect(await (await request("/openrouter/test", "POST")).json()).toEqual({ status: "unavailable" });
      expect((await request("/gemini", "DELETE")).status).toBe(200);
      expect(await (await request("/gemini/test", "POST")).json()).toEqual({ status: "missing" });
      expect((await request("/openai", "DELETE")).status).toBe(200);
      expect(await (await request("/openai/test", "POST")).json()).toEqual({ status: "missing" });
      expect(await (await request()).json()).toEqual({ storageReady: true, configured: ["anthropic", "openrouter"] });
      expect(mock).toHaveBeenCalledTimes(7);
    } finally {
      config.betterAuthSecret = savedSecret;
      vi.unstubAllGlobals();
      for (const orgId of [orgAId, orgBId]) {
        await withOrgTx(orgId, tx => tx.delete(workspaceProviderKeys).where(eq(workspaceProviderKeys.orgId, orgId)));
      }
    }
  });

  it("uses saved Gemini and OpenRouter keys for separate search indexes with keyword fallback", async () => {
    const secret = config.betterAuthSecret;
    config.betterAuthSecret = crypto.randomBytes(32).toString("hex");
    const fixture = { orgId: orgAId, storageSourceId: orgARoSourceId, category: "mesh", format: "stl" };
    const [literal, related] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values([
      { ...fixture, filename: "byokhinge-filename.stl", relativePath: "byokhinge-filename.stl" },
      { ...fixture, filename: "byokpivot-filename.stl", relativePath: "byokpivot-filename.stl" },
      { ...fixture, filename: "byokhinge-hidden.stl", relativePath: "byokhinge-hidden.stl", isHidden: true },
    ]).returning({ id: fileEntries.id }));
    const configure = (aiProvider: string, aiEmbeddingModel: string, aiEnabled = true) =>
      app.request("/api/v1/settings/workspace", {
        method: "PATCH", headers: { "X-API-Key": orgAFullKey, "Content-Type": "application/json" },
        body: JSON.stringify({ aiEnabled, aiProvider, aiEmbeddingModel, aiBaseUrl: "https://fixture-gateway.example/v1" }),
      });
    const credential = (provider: string, method: string, apiKey?: string, token = orgAFullKey) =>
      app.request(`/api/v1/settings/workspace/providers/${provider}`, {
        method, headers: { "X-API-Key": token, "Content-Type": "application/json" },
        body: apiKey ? JSON.stringify({ apiKey }) : undefined,
      });
    const index = (key = orgAFullKey) => app.request("/api/v1/settings/workspace/search-index", {
      method: "POST", headers: { "X-API-Key": key },
    });
    async function indexAll() {
      for (let batch = 0; batch < 6; batch += 1) {
        const res = await index();
        expect(res.status).toBe(200);
        if (!(await res.json() as { hasMore: boolean }).hasMore) return;
      }
      throw new Error("The fixture search index did not finish.");
    }
    async function search() {
      const params = new URLSearchParams({ q: "byokhinge format:stl", sort: "relevance" });
      const res = await app.request(`/api/v1/files?${params}`, { headers: { "X-API-Key": orgAReadKey } });
      expect(res.status).toBe(200);
      return res.json() as Promise<{ items: { id: string }[]; semantic: boolean; total: number }>;
    }
    const vector = (text: string) => /byokhinge|byokpivot/.test(text) ? [1, 0, 0] : [0, 1, 0];
    const geminiKey = "fixture-gemini-search";
    const routerKey = "fixture-openrouter-search";
    const rotated = "fixture-openrouter-rotated-search";
    const geminiEndpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents";
    const routerEndpoint = "https://openrouter.ai/api/v1/embeddings";
    const routerModel = "google/gemini-embedding-001";
    const mock = vi.fn<FetchLike>(async (url, init) => {
      expect(init?.redirect).toBe("error");
      expect(init?.method).toBe("POST");
      const headers = new Headers(init?.headers);
      if (url === geminiEndpoint) {
        expect(headers.get("x-goog-api-key")).toBe(geminiKey);
        expect(headers.has("authorization")).toBe(false);
        const { requests } = JSON.parse(String(init?.body)) as {
          requests: { model: string; taskType: string; content: { parts: { text: string }[] } }[];
        };
        for (const row of requests) {
          expect(row.model).toBe("models/gemini-embedding-001");
          const text = row.content.parts[0]!.text;
          expect(row.taskType).toBe(text === "byokhinge" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT");
          expect(text).not.toContain("byokhinge-hidden");
        }
        return Response.json({ embeddings: requests.map(row => ({ values: vector(row.content.parts[0]!.text) })) });
      }
      expect(url).toBe(routerEndpoint);
      expect(headers.get("authorization")).toBe(`Bearer ${rotated}`);
      const { model, input, encoding_format } = JSON.parse(String(init?.body)) as {
        model: string; input: string[]; encoding_format: string;
      };
      expect(model).toBe(routerModel);
      expect(encoding_format).toBe("float");
      expect(input.join()).not.toContain("byokhinge-hidden");
      return Response.json({ data: input.map((text, i) => ({ index: i, embedding: vector(text) })).reverse() });
    });
    vi.stubGlobal("fetch", mock);
    const keyword = { items: [{ id: literal!.id }], total: 1, semantic: false };
    try {
      expect((await configure("gemini", "models/gemini-embedding-001")).status).toBe(200);
      expect((await credential("gemini", "PUT", "fixture-other-workspace-key", orgBFullKey)).status).toBe(200);
      expect((await index()).status).toBe(409);
      expect(await search()).toMatchObject(keyword);
      expect((await credential("gemini", "PUT", geminiKey)).status).toBe(200);
      expect((await index(orgAReadKey)).status).toBe(403);
      expect(await search()).toMatchObject(keyword);
      expect(mock).not.toHaveBeenCalled();

      await indexAll();
      const semantic = { items: [{ id: literal!.id }, { id: related!.id }], total: 2, semantic: true };
      expect(await search()).toMatchObject(semantic);
      mock.mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect(await search()).toMatchObject(keyword);
      expect(await (await index()).json()).toMatchObject({ indexed: 0, hasMore: false });

      expect((await configure("openrouter", routerModel)).status).toBe(200);
      expect((await credential("openrouter", "PUT", routerKey)).status).toBe(200);
      mock.mockClear();
      expect(await search()).toMatchObject(keyword);
      expect(mock).not.toHaveBeenCalled();
      mock.mockImplementationOnce(async (url, init) => {
        expect(url).toBe(routerEndpoint);
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${routerKey}`);
        const { input } = JSON.parse(String(init?.body)) as { input: string[] };
        expect((await credential("openrouter", "PUT", rotated)).status).toBe(200);
        return Response.json({ data: input.map((text, i) => ({ index: i, embedding: vector(text) })) });
      });
      const stale = await index();
      expect(stale.status).toBe(502);
      expect(await stale.json()).toMatchObject({ error: expect.stringContaining("changed during indexing") });
      expect(await withOrgTx(orgAId, tx => tx.select({ id: aiEnrichments.id }).from(aiEnrichments)
        .where(and(eq(aiEnrichments.orgId, orgAId), eq(aiEnrichments.provider, "openrouter"))))).toEqual([]);

      await indexAll();
      expect(await search()).toMatchObject(semantic);
      mock.mockResolvedValueOnce(Response.json({ data: [{ index: 1, embedding: [1, 0, 0] }] }));
      expect(await search()).toMatchObject(keyword);
      expect((await credential("openrouter", "DELETE")).status).toBe(200);
      mock.mockClear();
      expect(await search()).toMatchObject(keyword);
      expect((await index()).status).toBe(409);
      expect((await configure("gemini", "gemini-embedding-001", false)).status).toBe(200);
      expect(await search()).toMatchObject(keyword);
      expect(mock).not.toHaveBeenCalled();
    } finally {
      config.betterAuthSecret = secret;
      vi.unstubAllGlobals();
      await withOrgTx(orgBId, tx => tx.delete(workspaceProviderKeys).where(eq(workspaceProviderKeys.orgId, orgBId)));
      await withOrgTx(orgAId, async tx => {
        await tx.delete(workspaceProviderKeys).where(eq(workspaceProviderKeys.orgId, orgAId));
        await tx.delete(aiEnrichments).where(and(eq(aiEnrichments.orgId, orgAId), inArray(aiEnrichments.provider, ["gemini", "openrouter"])));
        await tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgAId));
      });
    }
  });

  it("paginates the full relevance result set with reranking on, off, and unavailable", async () => {
    await withOrgTx(orgAId, tx => tx.insert(workspaceSettings).values({
      orgId: orgAId, settingsJson: { aiEnabled: true },
    }).onConflictDoUpdate({ target: workspaceSettings.orgId, set: { settingsJson: { aiEnabled: true } } }));
    const term = "pagination_bracket.stl";
    const original = { orgId: orgAId, storageSourceId: orgARoSourceId, format: "stl", category: "mesh", usageRights: "owned" };
    const older = new Date("2024-01-01T00:00:00Z");
    const newer = new Date("2025-01-01T00:00:00Z");
    const [exact, ...nameMatches] = await withOrgTx(orgAId, (tx) => tx.insert(fileEntries).values([
      { ...original, filename: term, relativePath: term, createdAt: older },
      ...Array.from({ length: 32 }, (_, i) => ({
        ...original, filename: `${term}-${i}.stl`, relativePath: `names/${term}-${i}.stl`, createdAt: older,
      })),
    ]).returning({ id: fileEntries.id, filename: fileEntries.filename }));
    const pathMatches = await withOrgTx(orgAId, (tx) => tx.insert(fileEntries).values(
      Array.from({ length: 12 }, (_, i) => ({
        ...original, filename: `part-${i}.stl`, relativePath: `${term}/part-${i}.stl`, createdAt: newer,
      })),
    ).returning({ id: fileEntries.id }));
    await withOrgTx(orgAId, (tx) => tx.insert(fileEntries).values([
      { ...original, filename: `draft-${term}`, relativePath: `draft-${term}` },
      { ...original, filename: term, relativePath: `other-format/${term}`, format: "3mf" },
      { ...original, filename: term, relativePath: `unverified/${term}`, usageRights: "unverified" },
      { ...original, filename: term, relativePath: `hidden/${term}`, isHidden: true },
      { ...original, filename: "paginationXbracket.stl", relativePath: "paginationXbracket.stl" },
    ]));

    const rankedNames = nameMatches.sort((a, b) => a.id.localeCompare(b.id));
    const dbRankedIds = [exact!.id, ...rankedNames.map(({ id }) => id), ...pathMatches.map(({ id }) => id).sort()];
    const shortlist = RERANK_SHORTLIST_LIMIT;
    const rerankedIds = [...dbRankedIds.slice(0, shortlist).reverse(), ...dbRankedIds.slice(shortlist)];
    const request = async (offset: number, limit: number) => {
      const params = new URLSearchParams({
        q: `${term} format:stl rights:owned -draft`, sort: "relevance", offset: String(offset), limit: String(limit),
      });
      const res = await app.request(`/api/v1/files?${params}`, { headers: { "X-API-Key": orgAReadKey } });
      expect(res.status).toBe(200);
      const body = await res.json() as { items: { id: string }[]; total: number; reranked: boolean };
      expect(body.total).toBe(dbRankedIds.length);
      return { ids: body.items.map(({ id }) => id), reranked: body.reranked };
    };

    const settings = { ...config.typesafe };
    const fetchImpl = vi.fn<FetchLike>();
    vi.stubGlobal("fetch", fetchImpl);
    try {
      Object.assign(config.typesafe, { apiKey: "test-key", baseUrl: "https://api.typesafe.ai", rerankEnabled: false });
      expect(await request(0, 100)).toEqual({ ids: dbRankedIds, reranked: false });
      expect(await request(shortlist, 7)).toEqual({ ids: dbRankedIds.slice(shortlist, shortlist + 7), reranked: false });
      expect(fetchImpl).not.toHaveBeenCalled();

      config.typesafe.rerankEnabled = true;
      fetchImpl.mockImplementation(async (_input, init) => {
        const { questions } = JSON.parse(String(init?.body)) as SystemOneRequestBody;
        expect(Object.values(questions).map(({ instructions }) =>
          (instructions as { candidate: { filename: string } }).candidate.filename,
        )).toEqual([term, ...rankedNames.slice(0, shortlist - 1).map(({ filename }) => filename)]);
        return Response.json({ answers: Object.fromEntries(Object.keys(questions).map((key, index) =>
          [key, { type: "noul", noul: (index + 1) / shortlist }],
        )) });
      });
      expect(await request(0, 100)).toEqual({ ids: rerankedIds, reranked: true });
      const ids: string[] = [];
      for (const offset of [0, 11, 22, 33, 44]) {
        const page = await request(offset, 11);
        expect(page.reranked).toBe(offset < shortlist);
        ids.push(...page.ids);
      }
      expect(ids).toEqual(rerankedIds);
      expect(new Set(ids).size).toBe(dbRankedIds.length);
      const callsBeforeTailPage = fetchImpl.mock.calls.length;
      expect(await request(shortlist, 7)).toEqual({ ids: dbRankedIds.slice(shortlist, shortlist + 7), reranked: false });
      expect(await request(90, 7)).toEqual({ ids: [], reranked: false });
      expect(await request(0, 0)).toEqual({ ids: [], reranked: false });
      expect(fetchImpl).toHaveBeenCalledTimes(callsBeforeTailPage);

      fetchImpl.mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockRejectedValueOnce(new TypeError("Provider unavailable"))
        .mockResolvedValueOnce(Response.json({ answers: {} }));
      expect(await request(0, 100)).toEqual({ ids: dbRankedIds, reranked: false });
      expect(await request(25, 11)).toEqual({ ids: dbRankedIds.slice(25, 36), reranked: false });
      expect(await request(10, 11)).toEqual({ ids: dbRankedIds.slice(10, 21), reranked: false });
    } finally {
      vi.unstubAllGlobals();
      Object.assign(config.typesafe, settings);
      await withOrgTx(orgAId, tx => tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgAId)));
    }
  });

  it("queues and searches captions only for enabled workspaces and current visible files", async () => {
    const base = {
      orgId: orgAId, storageSourceId: orgARoSourceId, category: "mesh", format: "stl",
      sha256: "caption-test-digest",
    };
    const id = crypto.randomUUID();
    const hiddenId = crypto.randomUUID();
    await withOrgTx(orgAId, tx => tx.insert(fileEntries).values([
      { ...base, id, filename: "cad-867.stl", relativePath: "cad-867.stl", thumbnailKey: `thumbnails/${orgAId}/${id}.png` },
      { ...base, id: hiddenId, filename: "cad-868.stl", relativePath: "cad-868.stl",
        thumbnailKey: `thumbnails/${orgAId}/${hiddenId}.png`, isHidden: true },
      { ...base, filename: "cad-869.stl", relativePath: "cad-869.stl", thumbnailKey: "../external.png" },
    ]));
    const queue = (key = orgAFullKey) => app.request("/api/v1/settings/workspace/thumbnail-captions", {
      method: "POST", headers: { "X-API-Key": key },
    });
    const configure = (patch: Record<string, unknown>, key = orgAFullKey) =>
      app.request("/api/v1/settings/workspace", {
        method: "PATCH", headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
    const search = async (q: string, sort = "relevance") => {
      const res = await app.request(`/api/v1/files?${new URLSearchParams({ q, sort })}`,
        { headers: { "X-API-Key": orgAReadKey } });
      expect(res.status).toBe(200);
      return res.json();
    };
    const saved = { aiEnabled: true, aiVisionEnabled: true, aiVisionProvider: "openai_compatible", aiVisionModel: "fixture-vision" };
    try {
      expect((await queue()).status).toBe(409);
      expect((await queue(orgAReadKey)).status).toBe(403);
      expect((await configure(saved, orgAReadKey)).status).toBe(403);
      expect((await configure({ aiEnabled: true })).status).toBe(200);
      expect((await queue()).status).toBe(409);
      expect((await configure(saved)).status).toBe(200);
      const queued = await Promise.all([queue(), queue()]);
      expect(queued.every(res => res.status === 202)).toBe(true);
      const counts = await Promise.all(queued.map(async res => (await res.json() as { queued: number }).queued));
      expect(counts.sort()).toEqual([0, 1]);
      const pending = await withOrgTx(orgAId, tx => tx.select().from(jobs)
        .where(sql`${jobs.orgId} = ${orgAId} AND ${jobs.jobType} = 'analyze_thumbnail'`));
      expect(pending).toMatchObject([{ lane: "analysis", payloadJson: { fileEntryId: id, provider: "openai_compatible", model: "fixture-vision" } }]);
      expect((await queue(orgBFullKey)).status).toBe(409);
      await withOrgTx(orgAId, tx => tx.insert(aiEnrichments).values({
        orgId: orgAId, fileEntryId: id, provider: "openai_compatible", model: "fixture-vision",
        visionSourceSha256: base.sha256, description: "A mechanical seahorse", suggestedTags: ["tail clamp"],
      }));
      expect(await search("seahorses")).toMatchObject({ items: [{ id }], total: 1, semantic: false });
      expect(await search('"tail clamp"', "name_asc")).toMatchObject({ items: [{ id }], total: 1 });
      expect(await search("seahorse -clamp")).toMatchObject({ total: 0 });
      const searchCollection = async (filterQuery: string) => {
        const created = await app.request("/api/v1/collections", {
          method: "POST", headers: { "X-API-Key": orgAFullKey, "Content-Type": "application/json" },
          body: JSON.stringify({ name: filterQuery, isSmart: true, filterQuery }),
        });
        expect(created.status).toBe(201);
        const { id: collectionId } = await created.json() as { id: string };
        const res = await app.request(`/api/v1/files?collectionId=${collectionId}`,
          { headers: { "X-API-Key": orgAReadKey } });
        expect(res.status).toBe(200);
        return res.json();
      };
      expect(await searchCollection("seahorse")).toMatchObject({ items: [{ id }], total: 1 });
      expect(await searchCollection("cad-867 -seahorse")).toMatchObject({ total: 0 });
      expect((await configure({ aiVisionProvider: "ollama" })).status).toBe(200);
      expect(await search("seahorse")).toMatchObject({ total: 0 });
      expect((await configure({ ...saved, aiEnabled: false })).status).toBe(200);
      expect(await search("seahorse")).toMatchObject({ total: 0 });
      expect(await search("cad-867")).toMatchObject({ items: [{ id }], total: 1 });
      expect((await configure(saved)).status).toBe(200);
      await withOrgTx(orgAId, tx => tx.update(fileEntries).set({ sha256: "replacement-digest" }).where(eq(fileEntries.id, id)));
      expect(await search("seahorse")).toMatchObject({ total: 0 });
    } finally {
      await withOrgTx(orgAId, async tx => {
        await tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgAId));
        await tx.delete(jobs).where(sql`${jobs.orgId} = ${orgAId} AND ${jobs.jobType} = 'analyze_thumbnail'`);
        await tx.delete(fileEntries).where(and(eq(fileEntries.orgId, orgAId), inArray(fileEntries.relativePath, ["cad-867.stl", "cad-868.stl", "cad-869.stl"])));
      });
    }
  });

  it("uses only opted-in workspace caption keys and saves current previews as searchable captions", async () => {
    const previousSecret = config.betterAuthSecret;
    const previousDerivatives = config.derivativesDir;
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-workspace-captions-"));
    const id = crypto.randomUUID();
    const thumbnailKey = `thumbnails/${orgAId}/${id}.png`;
    const pathname = path.join(root, thumbnailKey);
    const sha256 = "workspace-caption-test-digest";
    const headers = { "X-API-Key": orgAFullKey, "Content-Type": "application/json" };
    const configure = (provider: string, model: string, aiVisionEnabled = true) => app.request("/api/v1/settings/workspace", {
      method: "PATCH", headers, body: JSON.stringify({ aiEnabled: true, aiVisionEnabled, aiVisionProvider: provider, aiVisionModel: model }),
    });
    const saveKey = (provider: string, apiKey: string, token = orgAFullKey) => app.request(`/api/v1/settings/workspace/providers/${provider}`, {
      method: "PUT", headers: { ...headers, "X-API-Key": token }, body: JSON.stringify({ apiKey }),
    });
    const queue = (token = orgAFullKey) => app.request("/api/v1/settings/workspace/thumbnail-captions", {
      method: "POST", headers: { "X-API-Key": token },
    });
    const find = async (query: string) => {
      const response = await app.request(`/api/v1/files?${new URLSearchParams({ q: query })}`, {
        headers: { "X-API-Key": orgAReadKey },
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    const result = JSON.stringify({ caption: "Tripod with adjustable feet", tags: ["leveling screw"] });
    const mock = vi.fn<typeof fetch>();
    const cloudJobs = and(eq(jobs.orgId, orgAId), eq(jobs.jobType, "analyze_workspace_thumbnail"));
    const retryNow = () => withOrgTx(orgAId, tx => tx.update(jobs).set({ runAfter: new Date(0) })
      .where(and(cloudJobs, eq(jobs.status, "queued"))));
    try {
      config.betterAuthSecret = crypto.randomBytes(32).toString("hex");
      config.derivativesDir = root;
      vi.stubGlobal("fetch", mock);
      await fs.mkdir(path.dirname(pathname), { recursive: true });
      await sharp({ create: { width: 64, height: 64, channels: 3, background: "#6699cc" } }).png().toFile(pathname);
      await withOrgTx(orgAId, tx => tx.insert(fileEntries).values({
        id, orgId: orgAId, storageSourceId: orgARoSourceId, filename: "workspace-caption-fixture.stl",
        relativePath: "workspace-caption-fixture.stl", category: "mesh", format: "stl", sha256, thumbnailKey,
      }));
      expect((await configure("anthropic", "claude-fixture", false)).status).toBe(200);
      expect((await saveKey("anthropic", "fixture-other-workspace", orgBFullKey)).status).toBe(200);
      expect((await queue()).status).toBe(409);
      expect((await configure("anthropic", "claude-fixture")).status).toBe(200);
      expect((await queue()).status).toBe(409);
      expect((await queue(orgAReadKey)).status).toBe(403);
      expect(await runNextWorkspaceCaptionJob(orgAId)).toBe(false);
      expect(mock).not.toHaveBeenCalled();

      const cases = [
        { provider: "anthropic", model: "claude-fixture", url: "https://api.anthropic.com/v1/messages", header: "x-api-key", value: "fixture-anthropic", response: { content: [{ type: "text", text: result }] } },
        { provider: "gemini", model: "gemini-fixture", url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-fixture:generateContent", header: "x-goog-api-key", value: "fixture-gemini", response: { candidates: [{ content: { parts: [{ thought: true, text: "fixture" }, { text: result }] } }] } },
        { provider: "openrouter", model: "vendor/vision-fixture", url: "https://openrouter.ai/api/v1/chat/completions", header: "authorization", value: "Bearer fixture-openrouter", response: { choices: [{ message: { content: `\`\`\`json\n${result}\n\`\`\`` } }] } },
        { provider: "openai", model: "gpt-vision", url: "https://api.openai.com/v1/responses", header: "authorization", value: "Bearer fixture-openai",
          response: { status: "completed", output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: result }] }] } },
      ];
      for (const fixture of cases) {
        mock.mockReset().mockResolvedValueOnce(Response.json(fixture.response));
        expect((await saveKey(fixture.provider, `fixture-${fixture.provider}`)).status).toBe(200);
        expect((await configure(fixture.provider, fixture.model)).status).toBe(200);
        const first = await queue();
        expect(first.status).toBe(202);
        expect(await first.json()).toEqual({ queued: 1 });
        expect(await (await queue()).json()).toEqual({ queued: 0 });
        expect(await runNextWorkspaceCaptionJob(orgBId)).toBe(false);
        expect(mock).not.toHaveBeenCalled();
        expect(await runNextWorkspaceCaptionJob(orgAId)).toBe(true);
        expect(mock).toHaveBeenCalledTimes(1);
        const [url, init] = mock.mock.calls[0]!;
        expect(url).toBe(fixture.url);
        expect(init?.redirect).toBe("error");
        expect(new Headers(init?.headers).get(fixture.header)).toBe(fixture.value);
        expect(init?.body).toContain("/9j/");
        expect(init?.body).not.toContain(id);
        expect(init?.body).not.toContain("workspace-caption-fixture.stl");
        expect(await find('"leveling screw"')).toMatchObject({ total: 1, items: [{ id }] });
      }

      const gemini = cases[1]!;
      const savedCaptions = () => withOrgTx(orgAId, tx => tx.select({ model: aiEnrichments.model })
        .from(aiEnrichments).where(eq(aiEnrichments.fileEntryId, id)));
      expect(await savedCaptions()).toHaveLength(cases.length);
      expect((await configure("gemini", "gemini-rotation")).status).toBe(200);
      expect(await (await queue()).json()).toEqual({ queued: 1 });
      mock.mockImplementationOnce(async () => {
        expect((await saveKey("gemini", "fixture-rotated-gemini")).status).toBe(200);
        return Response.json(gemini.response);
      });
      expect(await runNextWorkspaceCaptionJob(orgAId)).toBe(true);
      expect(await savedCaptions()).toHaveLength(cases.length);
      await retryNow();
      mock.mockResolvedValueOnce(Response.json(gemini.response));
      expect(await runNextWorkspaceCaptionJob(orgAId)).toBe(true);
      expect(new Headers(mock.mock.calls.at(-1)?.[1]?.headers).get("x-goog-api-key")).toBe("fixture-rotated-gemini");
      expect(await savedCaptions()).toHaveLength(cases.length + 1);

      expect((await configure("openai", "gpt-removed")).status).toBe(200);
      expect(await (await queue()).json()).toEqual({ queued: 1 });
      mock.mockImplementationOnce(async () => {
        const removed = await app.request("/api/v1/settings/workspace/providers/openai", { method: "DELETE", headers });
        expect(removed.status).toBe(200);
        return Response.json(cases.find(item => item.provider === "openai")!.response);
      });
      expect(await runNextWorkspaceCaptionJob(orgAId)).toBe(true);
      expect(await savedCaptions()).toHaveLength(cases.length + 1);
      expect((await queue()).status).toBe(409);

      expect((await configure("gemini", "gemini-no-consent")).status).toBe(200);
      expect(await (await queue()).json()).toEqual({ queued: 1 });
      mock.mockImplementationOnce(async () => {
        expect((await configure("gemini", "gemini-no-consent", false)).status).toBe(200);
        return Response.json(gemini.response);
      });
      expect(await runNextWorkspaceCaptionJob(orgAId)).toBe(true);
      expect(await savedCaptions()).toHaveLength(cases.length + 1);
      expect(await find('"leveling screw"')).toMatchObject({ total: 0 });

      expect((await configure("gemini", "gemini-down")).status).toBe(200);
      expect(await (await queue()).json()).toEqual({ queued: 1 });
      mock.mockResolvedValueOnce(new Response("fixture failure", { status: 503 }))
        .mockResolvedValueOnce(new Response("fixture failure", { status: 503 }));
      expect(await runNextWorkspaceCaptionJob(orgAId)).toBe(true);
      await retryNow();
      expect(await runNextWorkspaceCaptionJob(orgAId)).toBe(true);
      expect(await withOrgTx(orgAId, tx => tx.select({ attempts: jobs.attempts }).from(jobs)
        .where(and(cloudJobs, eq(jobs.status, "failed"))))).toEqual([{ attempts: 2 }]);
      expect(await savedCaptions()).toHaveLength(cases.length + 1);
      expect(await find("workspace-caption-fixture")).toMatchObject({ total: 1, items: [{ id }] });
    } finally {
      vi.unstubAllGlobals();
      config.betterAuthSecret = previousSecret;
      config.derivativesDir = previousDerivatives;
      await fs.rm(root, { recursive: true, force: true });
      await withOrgTx(orgAId, async tx => {
        await tx.delete(jobs).where(cloudJobs);
        await tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgAId));
        await tx.delete(workspaceProviderKeys).where(eq(workspaceProviderKeys.orgId, orgAId));
        await tx.delete(fileEntries).where(eq(fileEntries.id, id));
      });
      await withOrgTx(orgBId, tx => tx.delete(workspaceProviderKeys).where(eq(workspaceProviderKeys.orgId, orgBId)));
    }
  });

  it("fuses workspace text and Ollama matches with filters and falls back to text search", async () => {
    const fixture = { orgId: orgAId, storageSourceId: orgARoSourceId, format: "stl", category: "mesh", usageRights: "owned" };
    const [overlap, related, , incompatible] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values([
      { ...fixture, filename: "cabinet hinge fixture.stl", relativePath: "cabinet hinge fixture.stl" },
      { ...fixture, filename: "display pivot fixture.stl", relativePath: "display pivot fixture.stl" },
      { ...fixture, filename: "broken lid pivot fixture.stl", relativePath: "broken lid pivot fixture.stl" },
      { ...fixture, filename: "different vector fixture.stl", relativePath: "different vector fixture.stl" },
      { ...fixture, filename: "hidden pivot fixture.stl", relativePath: "hidden pivot fixture.stl", isHidden: true },
    ]).returning({ id: fileEntries.id }));
    const [foreign] = await withOrgTx(orgBId, async tx => {
      const [source] = await tx.select({ id: storageSources.id }).from(storageSources).where(eq(storageSources.orgId, orgBId));
      return tx.insert(fileEntries).values({
        ...fixture, orgId: orgBId, storageSourceId: source!.id, filename: "foreign pivot.stl", relativePath: "foreign pivot.stl",
      }).returning({ id: fileEntries.id });
    });
    const model = "nomic-embed-text:fixture";
    await withOrgTx(orgBId, tx => tx.insert(aiEnrichments).values({
      orgId: orgBId, fileEntryId: foreign!.id, provider: "ollama", model, embedding: [1, 0, 0],
    }));
    await withOrgTx(orgAId, tx => tx.insert(aiEnrichments).values({
      orgId: orgAId, fileEntryId: incompatible!.id, provider: "ollama", model, embedding: [1, 0, 0, 0],
    }));

    const configure = (settings: Record<string, unknown>) => withOrgTx(orgAId, tx => tx.insert(workspaceSettings)
      .values({ orgId: orgAId, settingsJson: settings }).onConflictDoUpdate({
        target: workspaceSettings.orgId, set: { settingsJson: settings },
      }));
    const request = (offset = 0, filter = "format:stl rights:owned -broken", limit = 1) => {
      const params = new URLSearchParams({ q: `hinges ${filter}`, sort: "relevance", offset: String(offset), limit: String(limit) });
      return app.request(`/api/v1/files?${params}`, { headers: { "X-API-Key": orgAReadKey } });
    };
    const index = (key = orgAFullKey) => app.request("/api/v1/settings/workspace/search-index", {
      method: "POST", headers: { "X-API-Key": key },
    });
    const originalOllama = config.ollamaBaseUrl;
    const originalTypeSafe = { ...config.typesafe };
    const savedAi = { aiEnabled: true, aiProvider: "ollama", aiBaseUrl: "http://127.0.0.1:11434/v1", aiEmbeddingModel: model };
    const mock = vi.fn<FetchLike>(async (url, init) => {
      expect(url).toBe("http://127.0.0.1:11434/api/embed");
      expect(init?.redirect).toBe("error");
      const { input } = JSON.parse(String(init?.body)) as { input: string[] };
      expect(input.every(text => text === "search_query: hinges" || text.startsWith("search_document: "))).toBe(true);
      expect(input.join()).not.toMatch(/hidden pivot|foreign pivot/);
      return Response.json({ embeddings: input.map(text => /hinge|pivot/.test(text) ? [1, 0, 0] : [0, 1, 0]) });
    });
    vi.stubGlobal("fetch", mock);
    config.ollamaBaseUrl = "http://127.0.0.1:11434";
    try {
      expect(await (await request()).json()).toMatchObject({ items: [{ id: overlap!.id }], total: 1, semantic: false });
      expect((await index(orgAReadKey)).status).toBe(403);
      expect((await index()).status).toBe(409);
      await configure({ ...savedAi, aiBaseUrl: "http://unconfigured.example/v1" });
      expect((await index()).status).toBe(409);
      expect(mock).not.toHaveBeenCalled();

      await configure(savedAi);
      let hasMore = true;
      let batches = 0;
      while (hasMore && batches < 6) {
        const res = await index();
        expect(res.status).toBe(200);
        ({ hasMore } = await res.json() as { hasMore: boolean });
        batches += 1;
      }
      expect(hasMore).toBe(false);
      expect(await (await index()).json()).toEqual({ indexed: 0, hasMore: false });
      expect(await (await request()).json()).toMatchObject({ items: [{ id: overlap!.id }], total: 2, semantic: true });
      expect(await (await request(1)).json()).toMatchObject({ items: [{ id: related!.id }], total: 2, semantic: true });
      expect(await (await request(2)).json()).toMatchObject({ items: [], total: 2, semantic: true });
      expect((await (await request(1, "format:stl rights:owned")).json() as { total: number }).total).toBe(3);
      mock.mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect(await (await request()).json()).toMatchObject({ items: [{ id: overlap!.id }], total: 1, semantic: false });
      await withOrgTx(orgAId, tx => tx.update(fileEntries).set({ filename: "not related.stl" }).where(eq(fileEntries.id, related!.id)));
      expect(await (await request()).json()).toMatchObject({ items: [{ id: overlap!.id }], total: 1 });

      await configure({ ...savedAi, aiEnabled: false });
      mock.mockClear();
      expect(await (await request()).json()).toMatchObject({ items: [{ id: overlap!.id }], total: 1, semantic: false });
      expect(mock).not.toHaveBeenCalled();

      await configure(savedAi);
      await withOrgTx(orgAId, tx => tx.insert(fileEntries).values(Array.from({ length: 34 }, (_, i) => ({
        ...fixture, filename: `hinge extension ${i}.stl`, relativePath: `hinge extension ${i}.stl`,
      }))));
      await withOrgTx(orgAId, tx => tx.update(fileEntries).set({ filename: "display pivot fixture.stl" })
        .where(eq(fileEntries.id, related!.id)));
      const full = await (await request(0, undefined, 100)).json() as { items: { id: string }[]; total: number; semantic: boolean };
      expect(full).toMatchObject({ total: 36, semantic: true });
      const before = await (await request(0, undefined, 29)).json() as typeof full;
      const across = await (await request(29, undefined, 3)).json() as typeof full;
      const tail = await (await request(32, undefined, 20)).json() as typeof full;
      const ids = [...before.items, ...across.items, ...tail.items].map(item => item.id);
      expect(ids).toEqual(full.items.map(item => item.id));
      expect(new Set(ids).size).toBe(full.total);

      const embed = mock.getMockImplementation()!;
      Object.assign(config.typesafe, { apiKey: "test-key", baseUrl: "https://api.typesafe.ai", rerankEnabled: true });
      mock.mockImplementation(async (url, init) => {
        if (url !== "https://api.typesafe.ai/v1/systemone") return embed(url, init);
        const { questions } = JSON.parse(String(init?.body)) as SystemOneRequestBody;
        expect(Object.keys(questions)).toHaveLength(RERANK_SHORTLIST_LIMIT);
        return Response.json({ answers: Object.fromEntries(Object.keys(questions).map((key, i) =>
          [key, { type: "noul", noul: (i + 1) / RERANK_SHORTLIST_LIMIT }],
        )) });
      });
      const reranked = await (await request(0, undefined, 100)).json() as typeof full & { reranked: boolean };
      expect(reranked).toMatchObject({ total: full.total, semantic: true, reranked: true });
      expect(reranked.items.map(item => item.id)).toEqual([
        ...ids.slice(0, RERANK_SHORTLIST_LIMIT).reverse(), ...ids.slice(RERANK_SHORTLIST_LIMIT),
      ]);
    } finally {
      await withOrgTx(orgAId, tx => tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgAId)));
      config.ollamaBaseUrl = originalOllama;
      Object.assign(config.typesafe, originalTypeSafe);
      vi.unstubAllGlobals();
    }
  });

  it("isolates NAS keys, validates input and reconciles only a completed scan", async () => {
    const name = "NAS test library";
    const post = (url: string, token: string, body: unknown, orgId = orgAId) => app.request(url, {
      method: "POST",
      headers: { "X-API-Key": token, "X-Enmesh-Org-Id": orgId, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const issue = (token: string, scopes = ["nas:sync"]) => post("/api/v1/api-keys", token, { name, scopes });
    expect((await issue(orgAReadKey)).status).toBe(403);
    expect((await issue(orgAFullKey, ["nas:sync", "write"])).status).toBe(400);
    const { key, id } = await (await issue(orgAFullKey)).json() as { key: string; id: string };
    expect((await issue(orgAFullKey)).status).toBe(409);
    const url = "/api/v1/nas-sync";
    const sync = (body: unknown) => post(url, key, body);
    const start = async () => {
      const response = await sync({ action: "start" });
      expect(response.status).toBe(200);
      return (await response.json() as { runId: string }).runId;
    };
    for (const token of [orgAFullKey, orgAReadKey]) {
      expect((await post(url, token, { action: "start" })).status).toBe(403);
    }
    expect((await post(url, key, { action: "start" }, orgBId)).status).toBe(403);
    expect((await issue(key)).status).toBe(403);
    expect((await post("/api/v1/storage-sources/upload", key, {})).status).toBe(403);
    expect((await app.request("/api/v1/files", { headers: { "X-API-Key": key } })).status).toBe(403);
    const runId = await start();
    const file = { action: "file", runId, relativePath: "parts/gear.stl", sizeBytes: 123, mtimeMs: 8, sha256: "a".repeat(64) };
    for (const relativePath of ["../gear.stl", "/etc/x.stl", "C:\\x.stl", ".private/gear.stl", "a//gear.stl", "a/../gear.stl"]) {
      expect((await sync({ ...file, relativePath })).status).toBe(400);
    }
    expect((await sync({ ...file, orgId: orgBId })).status).toBe(400);
    expect((await sync({ ...file, bytes: "raw-data" })).status).toBe(400);
    expect((await sync(file)).status).toBe(200);
    expect((await sync(file)).status).toBe(200);
    expect((await sync({ ...file, relativePath: "plate.3mf" })).status).toBe(200);
    const preview = { action: "preview", runId, relativePath: file.relativePath, dimensionsMm: { x: 1, y: 2, z: 3 },
      sha256: file.sha256, png: Buffer.from("not a thumbnail").toString("base64") };
    expect((await sync(preview)).status).toBe(400);
    expect((await sync({ action: "finish", runId, count: 1 })).status).toBe(409);
    expect((await sync({ action: "finish", runId, count: 2 })).status).toBe(200);
    const [source] = await withOrgTx(orgAId, tx => tx.select().from(storageSources)
      .where(and(eq(storageSources.orgId, orgAId), eq(storageSources.name, name))));
    expect(source).toMatchObject({ kind: "local_ro", configJson: { nasSync: true }, fileCount: 2 });
    expect(source!.configJson).not.toHaveProperty("rootPath");
    const files = async (token = orgAFullKey) => {
      const response = await app.request(`/api/v1/files?storageSourceId=${source!.id}`, { headers: { "X-API-Key": token } });
      return (await response.json() as { items: {id: string; filename: string; sha256: string}[] }).items;
    };
    expect(await files(orgBFullKey)).toHaveLength(0);
    expect((await post(`/api/v1/storage-sources/${source!.id}/scan`, orgAFullKey, {})).status).toBe(409);
    const original = (await files()).find(f => f.filename === "gear.stl")!;
    const abandoned = await start();
    expect((await sync({ ...file, runId: abandoned })).status).toBe(200);
    const next = await start();
    expect((await sync({ action: "finish", runId: abandoned, count: 1 })).status).toBe(409);
    expect((await sync({ action: "finish", runId: next, count: 0 })).status).toBe(409);
    expect(await files()).toHaveLength(2);
    const sha256 = "b".repeat(64);
    expect((await sync({ ...file, runId: next, sha256 })).status).toBe(200);
    expect((await sync({ action: "finish", runId: next, count: 1 })).status).toBe(200);
    expect(await files()).toMatchObject([{ id: original.id, sha256 }]);
    expect((await sync({ ...file, runId: next })).status).toBe(409);
    expect((await app.request(`/api/v1/api-keys/${id}`, {
      method: "DELETE", headers: { "X-API-Key": orgAFullKey },
    })).status).toBe(200);
    expect((await sync({ action: "start" })).status).toBe(401);
    const rotated = await (await issue(orgAFullKey)).json() as { key: string };
    const resumed = await (await post(url, rotated.key, { action: "start" })).json() as { runId: string };
    expect((await post(url, rotated.key, { ...file, runId: resumed.runId, relativePath: "plate.3mf" })).status).toBe(200);
    expect((await post(url, rotated.key, { action: "finish", runId: resumed.runId, count: 1 })).status).toBe(200);
    expect(await files()).toMatchObject([{ filename: "plate.3mf" }]);
  });

  const nasWorker = process.env.ENMESH_NAS_TEST_BIN;
  it.skipIf(!nasWorker)("syncs NAS metadata and thumbnails over HTTP without changing the read-only tree", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-nas-"));
    const sub = path.join(root, "parts");
    const model = path.join(sub, "sample.stl");
    const outside = path.join(orgAInboxDir, "outside.stl");
    const original = makeBinaryStl();
    tempDirs.push(root);
    await fs.mkdir(sub);
    await fs.writeFile(model, original, { mode: 0o444 });
    await fs.writeFile(outside, original);
    await fs.symlink(outside, path.join(sub, "escape.stl"));
    await fs.symlink(orgAInboxDir, path.join(sub, "escape-dir"));
    await fs.writeFile(path.join(root, ".hidden.stl"), original, { mode: 0o444 });
    await fs.writeFile(path.join(root, "readme.txt"), "private placeholder", { mode: 0o444 });
    await fs.chmod(sub, 0o555);
    await fs.chmod(root, 0o555);
    const snapshot = async () => Promise.all(["", ...await fs.readdir(root, { recursive: true })].sort().map(async entry => {
      const p = path.join(root, entry);
      const stat = await fs.lstat(p);
      return [entry, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs, stat.isFile() ? await fs.readFile(p) : null];
    }));
    const requests: string[] = [];
    const listener = serve({ hostname: "127.0.0.1", port: 0, fetch: async request => {
      requests.push(await request.clone().text());
      return app.fetch(request);
    } });
    const oldDir = config.derivativesDir;
    try {
      config.derivativesDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-nas-derivatives-"));
      tempDirs.push(config.derivativesDir);
      if (!listener.listening) await once(listener, "listening");
      const addr = listener.address();
      if (!addr || typeof addr === "string") throw new Error("Hub did not start");
      const name = "HTTP NAS fixture";
      const issued = await app.request("/api/v1/api-keys", {
        method: "POST", headers: { "X-API-Key": orgAFullKey, "Content-Type": "application/json" },
        body: JSON.stringify({ name, scopes: ["nas:sync"] }),
      });
      expect(issued.status).toBe(201);
      const { key } = await issued.json() as { key: string };
      const run = () => promisify(execFile)(nasWorker!, ["sync-nas", "--hub", `http://127.0.0.1:${addr.port}`, root],
        { env: { ENMESH_NAS_KEY: key }, timeout: 15_000 });
      const before = await snapshot();
      expect((await run()).stdout).toContain("Indexed 2 files. Sent 1 thumbnails.");
      expect(await snapshot()).toEqual(before);
      expect((await run()).stdout).toContain("Indexed 2 files. Sent 0 thumbnails.");
      expect(await snapshot()).toEqual(before);
      const traffic = requests.join("\n");
      for (const secret of [root, outside, "private placeholder", original.toString("base64"), key]) {
        expect(traffic.includes(secret)).toBe(false);
      }
      const [source] = await withOrgTx(orgAId, tx => tx.select().from(storageSources)
        .where(and(eq(storageSources.orgId, orgAId), eq(storageSources.name, name))));
      const entries = await withOrgTx(orgAId, tx => tx.select().from(fileEntries)
        .where(and(eq(fileEntries.orgId, orgAId), eq(fileEntries.storageSourceId, source!.id))));
      expect(entries.map(e => e.relativePath).sort()).toEqual(["parts/sample.stl", "readme.txt"]);
      const file = entries.find(e => e.filename === "sample.stl")!;
      expect(file).toMatchObject({ sha256: crypto.createHash("sha256").update(original).digest("hex"),
        dimensionsMm: { x: 10, y: 10, z: 0 }, sizeBytes: original.length });
      const get = (suffix: string, token = orgAReadKey) =>
        app.request(`/api/v1/files/${file.id}/${suffix}`, { headers: { "X-API-Key": token } });
      expect((await get("download")).status).toBe(404);
      expect((await get("thumbnail", orgBFullKey)).status).toBe(404);
      const thumb = await get("thumbnail");
      expect(thumb.status).toBe(200);
      expect(await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).toMatchObject({ format: "webp", width: 256 });
    } finally {
      config.derivativesDir = oldDir;
      listener.close();
      await fs.chmod(root, 0o755);
      await fs.chmod(sub, 0o755);
    }
  }, 45_000);

  async function createCaptureClient(scopes = ["capture:write"]) {
    const keyPayload = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { "X-API-Key": orgAFullKey, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Capture fixture", scopes }),
    });
    expect(keyPayload.status).toBe(201);
    const { key } = await keyPayload.json() as { key: string };
    return (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set("X-API-Key", key);
      return app.request(url, { ...init, headers });
    };
  }

  it("requires opt-in search and returns only names and IDs for the current source and workspace", async () => {
    const regular = await createCaptureClient();
    const request = await createCaptureClient(["capture:write", "capture:projects"]);
    const path = "/api/v1/storage/captures/projects";
    const query = (project: string, search = "") => ({
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ project, search }),
    });
    for (const orgId of [orgAId, orgBId]) {
      await withOrgTx(orgId, tx => tx.insert(modelSets).values([
        { orgId, name: "Rack 10%", sourceUrl: "https://www.printables.com/en/model/80451-rack/files", notes: "Private" },
        { orgId, name: "Rack 100", sourceUrl: "https://printables.com/model/80451" },
        { orgId, name: "Wrong ID", sourceUrl: "https://printables.com/model/804510-rack" },
        { orgId, name: "Other site", sourceUrl: "https://makerworld.com/en-US/models/80451-rack" },
      ]));
    }
    expect((await regular(path, query("printables:80451"))).status).toBe(403);
    expect((await request(path, query("printables:.*"))).status).toBe(400);
    expect((await request("/api/v1/model-sets")).status).toBe(403);
    const lookup = async (project: string, search = "") => {
      const response = await request(path, query(project, search));
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await lookup("printables:80451", "rACK 10%")).toEqual({
      items: [{ id: expect.any(String), name: "Rack 10%" }], more: false,
    });
    expect(await lookup("printables:80451")).toMatchObject({ items: [expect.anything(), expect.anything()] });
    expect(await lookup("makerworld:80451")).toEqual({
      items: [{ id: expect.any(String), name: "Other site" }], more: false,
    });
  });

  it("finds Patreon posts by ID and keeps bonus links within the workspace", async () => {
    const write = await createCaptureClient(["capture:write", "capture:projects"]);
    const writeOnly = await createCaptureClient();
    const call = (client: typeof write, path: string, body: unknown) => client("/api/v1/storage/captures/patreon/" + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const [market] = await withOrgTx(orgAId, tx => tx.insert(modelSets).values({
      orgId: orgAId, name: "Main release", sourceUrl: "https://www.myminifactory.com/object/3d-print-a-maker-model-321",
    }).returning({ id: modelSets.id }));
    const [bonus] = await withOrgTx(orgAId, tx => tx.insert(modelSets).values({
      orgId: orgAId, name: "Bonus", sourceUrl: "https://patreon.com/maker/posts/bonus-91234",
      patreonPostDate: "2026-12-14",
    }).returning({ id: modelSets.id }));
    await withOrgTx(orgBId, tx => tx.insert(modelSets).values({
      orgId: orgBId, name: "Secret", sourceUrl: "https://www.patreon.com/posts/88888",
    }));
    expect((await call(writeOnly, "status", { postIds: ["91234"] })).status).toBe(403);
    expect(await (await call(write, "status", { postIds: ["91234", "88888"] })).json()).toEqual({
      items: [{ postId: "91234", id: bonus!.id, name: "Bonus" }],
    });
    expect((await call(write, "link", { postId: "91234", linkedModelSetId: market!.id })).status).toBe(200);
    expect(await (await call(write, "status", { postIds: ["91234"] })).json()).toEqual({
      items: [{ postId: "91234", id: bonus!.id, name: "Bonus", linkedModelSetId: market!.id }],
    });
    const detail = await write("/api/v1/model-sets?modelSetId=" + bonus!.id);
    expect(detail.status).toBe(403);
    const linked = await withOrgTx(orgAId, tx => tx.select().from(modelSets)
      .where(eq(modelSets.id, bonus!.id)));
    expect(linked[0]).toMatchObject({ linkedModelSetId: market!.id, patreonPostDate: "2026-12-14" });
    const other = await withOrgTx(orgBId, tx => tx.select({ id: modelSets.id }).from(modelSets)
      .where(eq(modelSets.sourceUrl, "https://www.patreon.com/posts/88888")));
    expect((await call(write, "link", { postId: "91234", linkedModelSetId: other[0]!.id })).status).toBe(404);
  });

  it("keeps guide visits in the paired workspace and rejects remixes and unsafe source links", async () => {
    const requested = await createCaptureClient();
    const url = "https://www.printables.com/model/10-mount";
    const make = async (orgId: string) => (await withOrgTx(orgId, tx => tx.insert(modelSets)
      .values({ orgId, name: "Guide fixture", sourceUrl: url + "/files", notes: "Private" })
      .returning({ id: modelSets.id })))[0]!.id;
    const id = await make(orgAId);
    const foreign = await make(orgBId);
    const source = { section: "description", coverage: "complete", url,
      items: [{ id: "one", kind: "paragraph", text: "Two sizes." }] };
    const save = (modelSetId: string, changes: object = {}) => requested("/api/v1/storage/captures/source", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelSetId, source: { ...source, ...changes } }),
    });
    const endpoint = "/api/v1/model-sets/" + id + "/guide";
    const get = (key: string) => app.request(endpoint, { headers: { "X-API-Key": key } });
    expect((await save(foreign)).status).toBe(404);
    expect((await save(id, { url: "https://www.printables.com/model/11-remix" })).status).toBe(404);
    expect((await save(id, { url: url + "?token=private" })).status).toBe(400);
    expect((await save(id, { items: [{ ...source.items[0], links: [{ label: "unsafe", url: "javascript:test" }] }] })).status).toBe(400);
    expect((await save(id, { notes: "overwrite" })).status).toBe(400);
    expect((await Promise.all([save(id), save(id)])).map(r => r.status).sort()).toEqual([200, 201]);
    expect((await save(id, { section: "replies", coverage: "unavailable", items: [] })).status).toBe(201);
    expect((await save(id)).status).toBe(200);
    expect((await requested(endpoint)).status).toBe(403);
    expect((await get(orgBFullKey)).status).toBe(404);
    expect(await (await get(orgAReadKey)).json()).toMatchObject({ files: [], records: [
      { version: 1, source }, { version: 2, source: { section: "replies", coverage: "unavailable" } },
    ] });
  });

  it("keeps MakerWorld profiles under one project and ignores identical guide visits", async () => {
    const request = await createCaptureClient();
    const url = "https://makerworld.com/en/models/10-storage";
    const [set] = await withOrgTx(orgAId, tx => tx.insert(modelSets)
      .values({ orgId: orgAId, name: "Storage", sourceUrl: url + "#profileId-2" }).returning());
    const save = (sourceUrl: string, plateCount: number) => request("/api/v1/storage/captures/source", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelSetId: set!.id, source: { url: sourceUrl, section: "profiles", coverage: "partial",
        items: [{ id: "profile:2", profileId: "2", kind: "profile", text: "Draft", authorRole: "contributor", plateCount }] } }),
    });
    expect((await save(url, 1)).status).toBe(201);
    expect((await save(url, 1)).status).toBe(200);
    expect((await save(url, 2)).status).toBe(201);
    expect((await save("https://makerworld.com/en/models/101-storage", 2)).status).toBe(404);
    expect((await save("https://www.printables.com/model/10-storage", 2)).status).toBe(400);
  });

  it("allocates shared hardware once across named builds and audits releases without consuming filament", async () => {
    const orgId = orgAId;
    const call = (path: string, body?: unknown, key = orgAFullKey, method = body ? "POST" : "GET") =>
      app.request("/api/v1/" + path, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined });
    const read = async (key = orgAReadKey) => (await call("hardware", undefined, key)).json() as Promise<import("@enmesh/shared").HardwareDirectory>;
    const [first, second] = await withOrgTx(orgId, tx => tx.insert(modelSets).values([
      { orgId, name: "Bench" }, { orgId, name: "Rack" },
    ]).returning());
    const [spool] = await withOrgTx(orgId, tx => tx.insert(filaments).values({
      orgId, brand: "Test", material: "PLA", colorHex: "#111111", colorName: "Black", remainingGrams: 321,
    }).returning());
    const create = { action: "create", name: "M3 inserts", onHand: 10 };
    expect((await call("hardware", create, orgAReadKey)).status).toBe(403);
    expect((await call("hardware", { ...create, onHand: -1 })).status).toBe(400);
    expect((await call("hardware", create)).status).toBe(200);
    expect((await call("hardware", { ...create, name: "m3 inserts" })).status).toBe(409);
    const stockId = (await read()).items[0]!.id;
    const buildId = crypto.randomUUID(), requirementId = crypto.randomUUID();
    const save = (model: string, quantity: number, revision = 0, have = 0) =>
      call("model-sets/" + model + "/guide/builds", { id: buildId, revision,
        plan: { name: "Blue", baseline: 0, requirements: [{ id: requirementId, kind: "hardware", name: "Insert", quantity, have }] },
      }, orgAFullKey, "PUT");
    expect((await save(first!.id, 9, 0, 1)).status).toBe(201);
    expect((await save(second!.id, 6)).status).toBe(201);
    const reserve = { action: "reserve", modelSetId: first!.id, buildId, requirementId, revision: 1, stockId };
    expect((await call("hardware", reserve, orgBFullKey)).status).toBe(409);
    expect((await call("hardware", { ...reserve, revision: 2 })).status).toBe(409);
    const race = await Promise.all([call("hardware", reserve), call("hardware", reserve)]);
    expect(race.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await save(first!.id, 2, 1)).status).toBe(409);
    expect((await call("hardware", { ...reserve, modelSetId: second!.id })).status).toBe(200);
    const inventory = await read();
    expect(inventory.items).toMatchObject([{ onHand: 10, reserved: 10, available: 0, missing: 4, requests: [
      { project: "Bench", requested: 8, reserved: 8, missing: 0 },
      { project: "Rack", requested: 6, reserved: 2, missing: 4 },
    ] }]);
    expect(await read(orgBFullKey)).toEqual({ items: [], history: [] });
    // Appending reviewed items must leave both builds' hardware allocations untouched.
    const { applySuggestions, draftPlan } = await import("@enmesh/shared");
    const guide = "model-sets/" + first!.id + "/guide";
    const readGuide = async () => (await call(guide)).json() as Promise<import("@enmesh/shared").ProjectData>;
    const build = (await readGuide()).builds[0]!;
    const { rows } = draftPlan({ records: [], files: [
      { id: crypto.randomUUID(), filename: "Foot_v1.stl", path: null, format: "stl", sha256: null },
      { id: crypto.randomUUID(), filename: "Foot_v2.stl", path: null, format: "stl", sha256: null },
    ] }, build.plan);
    const plan = applySuggestions(build.plan, rows.filter(r => r.kind === "choice"), () => crypto.randomUUID());
    const append = () => call(guide + "/builds", { id: build.id, revision: build.revision, plan }, orgAFullKey, "PUT");
    expect((await append()).status).toBe(200);
    expect((await append()).status).toBe(409);
    expect((await readGuide()).builds[0]?.plan.decisions).toMatchObject([{ answers: [], proposalKey: "choice:foot" }]);
    const variant = { id: crypto.randomUUID(), name: "Green", sourceId: build.id, sourceRevision: 2,
      keepAnswers: [], keepReasons: [] };
    expect((await call(guide + "/copy", variant)).status).toBe(201);
    expect((await readGuide()).builds.find(b => b.id === variant.id)?.plan.requirements)
      .toMatchObject([{ id: requirementId, quantity: 9, have: 0 }]);
    expect(await read()).toEqual(inventory);
    const release = { action: "release", requestId: inventory.items[0]!.requests[0]!.id };
    expect((await call("hardware", release, orgBFullKey)).status).toBe(409);
    expect((await call("hardware", release)).status).toBe(200);
    expect((await call("hardware", release)).status).toBe(409);
    const after = await read();
    expect(after.items).toMatchObject([{ onHand: 10, reserved: 6, available: 4, missing: 0,
      requests: [{ project: "Rack", reserved: 6 }] }]);
    expect(after.history.map(h => h.event.action)).toEqual(["release", "reserve", "reserve", "create"]);
    expect(after.history[0]!.event).toMatchObject({ requestId: release.requestId, quantity: 8, project: "Bench" });
    expect((await save(first!.id, 2, 2)).status).toBe(200);
    const count = { action: "count", stockId, revision: 1, onHand: 3 };
    expect((await call("hardware", count)).status).toBe(200);
    expect((await call("hardware", count)).status).toBe(409);
    expect((await read()).items).toMatchObject([{ onHand: 3, reserved: 3, missing: 3 }]);
    expect((await call("model-sets/" + second!.id, undefined, orgAFullKey, "DELETE")).status).toBe(200);
    const final = await read();
    expect(final.items).toMatchObject([{ available: 3, requests: [] }]);
    expect(final.history[0]!.event).toMatchObject({ action: "release", project: "Rack" });
    const [unchanged] = await withOrgTx(orgId, tx => tx.select().from(filaments).where(eq(filaments.id, spool!.id)));
    expect(unchanged?.remainingGrams).toBe(321);
  });

  it("keeps each named build guide independent and rejects stale updates", async () => {
    const [set] = await withOrgTx(orgAId, tx => tx.insert(modelSets)
      .values({ orgId: orgAId, name: "Local guide" }).returning());
    const endpoint = "/api/v1/model-sets/" + set!.id + "/guide";
    const first = crypto.randomUUID(), second = crypto.randomUUID();
    const submit = (id: string, name: string, revision = 0, changes = {}, key = orgAFullKey) =>
      app.request(endpoint + "/builds", { method: "PUT", headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ id, revision, plan: { name, baseline: 0, ...changes } }) });
    expect((await submit(first, "Kitchen", 0, {}, orgBFullKey)).status).toBe(404);
    expect((await submit(first, "Kitchen", 0, {}, orgAReadKey)).status).toBe(403);
    expect((await submit(first, "Kitchen")).status).toBe(201);
    const recent = async (key: string) => {
      const response = await app.request("/api/v1/model-sets/recent-builds", { headers: { "X-API-Key": key } });
      expect(response.status).toBe(200);
      return (await response.json() as { items: { buildId: string }[] }).items.find(row => row.buildId === first);
    };
    expect(await recent(orgAReadKey)).toMatchObject({ id: set!.id, name: "Local guide", title: "Kitchen" });
    expect(await recent(orgBFullKey)).toBeUndefined();
    expect((await submit(second, "kitchen")).status).toBe(409);
    expect((await submit(second, "Shop")).status).toBe(201);
    const matches = [{ evidence: "manual", part: "Bracket", revision: "v1" }];
    expect((await submit(first, "Kitchen", 1, { matches })).status).toBe(200);
    expect((await submit(first, "Kitchen", 1, { notes: "Stale" })).status).toBe(409);
    const read = async () => (await (await app.request(endpoint, { headers: { "X-API-Key": orgAReadKey } })).json()) as {
      builds: { id: string; revision: number; plan: { matches: unknown[] } }[] };
    expect((await read()).builds).toMatchObject([
      { id: first, revision: 2, plan: { matches, notes: "" } }, { id: second, revision: 1, plan: { matches: [] } },
    ]);
    expect((await submit(first, "Kitchen", 2, { matches: [] })).status).toBe(200);
    expect((await read()).builds[0]?.plan.matches).toEqual([]);
  });

  it("swaps spools mid-print and reconciles only actual use across a partial result, retry and two syncs", async () => {
    const call = (path: string, data?: object, method = "POST", key = orgAFullKey) =>
      app.request("/api/v1" + path, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: data ? JSON.stringify(data) : undefined });
    const post = async (path: string, data: object) => {
      const response = await call(path, data);
      expect(response.ok).toBe(true);
      return (await response.json() as { id: string }).id;
    };
    const [machine, source] = await withOrgTx(orgAId, tx => tx.insert(workspacePrinters).values([
      { orgId: orgAId, name: "Bench", kind: "moonraker", origin: "https://slot.invalid" },
      { orgId: orgAId, name: "Shelf", kind: "filaman", origin: "https://stock.invalid" },
    ]).returning());
    const [file] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values({
      orgId: orgAId, storageSourceId: orgARoSourceId, filename: "clips.stl", relativePath: "stock-clips.stl",
      format: "stl", category: "model",
    }).returning());
    const fileId = file!.id;
    const base = { material: "PLA", brand: "Test", storage: "Box B", tareGrams: 100, pricePerKg: 20, currency: "USD",
      remainingGrams: 500, dried: ["2026-01-01"], lowStockGrams: 120, preset: "Fine", colorHex: "#bc4235" };
    const spools = await Promise.all(["Rust", "Ice"].map(colorName => post("/filaments", { ...base, colorName })));
    const a = spools.sort()[0]!, b = spools[1]!;
    type Row = { id: string; stockVersion: string; remainingGrams: number; spoolmanId: number | null };
    const list = async () => (await (await call("/filaments", undefined, "GET")).json() as { items: Row[] }).items;
    const get = async (id: string) => (await list()).find(s => s.id === id)!;
    const where = (slot: number) => ({ printerId: machine!.id, feeder: "Left", slot, tool: 0, backupFor: slot === 1 ? 0 : null });
    const load = async (id: string, slot: number, key = orgAFullKey) => call("/filaments/" + id + "/move",
      { expectedVersion: (await get(id)).stockVersion, location: where(slot) }, "POST", key);
    const captured = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network call"));
    const trySync = (syncRevision: number) => inventory.applySpools({ ...source!, syncRevision }, [
      { id: 9, remaining_weight: 260, filament: { material: "ABS", name: "Brick" } },
    ]);
    try {
      expect((await load(a, 0, orgAReadKey)).status).toBe(403);
      expect((await load(a, 0, orgBFullKey)).status).toBe(409);
      expect((await load(a, 0)).status).toBe(200);
      expect((await load(b, 0)).status).toBe(409);
      expect((await load(b, 1)).status).toBe(200);
      const model = await post("/model-sets", { name: "Swap", fileEntryIds: [fileId] });
      const guide = "/model-sets/" + model + "/guide";
      const build = crypto.randomUUID(), part = crypto.randomUUID(), root = guide + "/" + build;
      const plan = { name: "Clips", baseline: 0, requirements: [{ name: "Clip", id: part, kind: "part", quantity: 2, fileId }] };
      expect((await call(guide + "/builds", { id: build, revision: 0, plan }, "PUT")).status).toBe(201);
      const start = async (quantity: number) => {
        const id = crypto.randomUUID();
        const res = await call(root + "/queue", { id, revision: 1, fileId, copies: 1, plate: "Clips", outputs: [{ part, quantity }] });
        const { queueId } = await res.json() as { queueId: string };
        expect((await call("/print-queue/" + queueId, { status: "printing" }, "PATCH")).status).toBe(200);
        return { id, queueId };
      };
      const first = await start(2);
      const swap = { expectedVersion: (await get(a)).stockVersion, location: where(1),
        swap: { id: b, expectedVersion: (await get(b)).stockVersion } };
      const change = () => call("/filaments/" + a + "/move", swap);
      expect((await Promise.all([change(), change()])).map(r => r.status).sort()).toEqual([200, 409]);
      expect(await get(a)).toMatchObject({ location: where(1), storage: null, remainingGrams: 500 });
      expect(await get(b)).toMatchObject({ location: where(0), remainingGrams: 500 });
      expect((await call(root + "/outcome", { attemptId: first.id, status: "partial", usable: [{ part, quantity: 1 }] })).status).toBe(200);
      const used = (filamentId: string, grams: number, wasteGrams = 0) =>
        ({ filamentId, grams, wasteGrams, pricePerKg: 20, source: "device" });
      const record = (attemptId: string, lines: object[], expectedRevision?: string) =>
        call(root + "/materials", { attemptId, spools: lines, currency: "USD", deductStock: true, expectedRevision });
      expect((await record(first.id, [used(a, 10), used(b, 501)])).status).toBe(409);
      expect((await get(a)).remainingGrams).toBe(500);
      const save = () => record(first.id, [used(a, 20, 10), used(b, 21, 5)]);
      const results = await Promise.all([save(), save()]);
      expect(results.map(r => r.status)).toEqual([200, 200]);
      const revision = (await results[0]!.json() as { materials: { revision: string } }).materials.revision;
      const correction = () => record(first.id, [used(a, 20, 10), { ...used(b, 20, 5), source: "manual" }], revision);
      expect((await correction()).status).toBe(200);
      expect((await correction()).status).toBe(200);
      expect((await get(b)).remainingGrams).toBe(480);
      const retry = await start(1);
      expect((await call("/print-queue/" + retry.queueId, { status: "done" }, "PATCH")).status).toBe(200);
      await trySync(0);
      const remote = (await list()).find(s => s.spoolmanId === 9)!;
      expect((await record(retry.id, [used(remote.id, 10)])).status).toBe(409);
      expect((await call("/filaments/" + remote.id, { storage: "Upper shelf", shopping: true }, "PATCH")).status).toBe(200);
      const saved = await record(retry.id, [used(b, 10)]);
      expect(saved.status).toBe(200);
      const retryRevision = (await saved.json() as { materials: { revision: string } }).materials.revision;
      await trySync(1);
      expect((await list()).filter(s => s.spoolmanId === 9)).toMatchObject([
        { id: remote.id, remainingGrams: 260, storage: "Upper shelf", shopping: true },
      ]);
      expect((await get(a)).remainingGrams).toBe(480);
      expect((await get(b)).remainingGrams).toBe(470);
      const { attempts } = await (await call(guide, undefined, "GET")).json() as import("@enmesh/shared").ProjectData;
      const { materialTotals } = await import("@enmesh/shared");
      expect(materialTotals(attempts)).toMatchObject({ usable: 2, grams: 50, wasteGrams: 15, cost: 1, perPart: 0.5 });
      const old = (await get(b)).stockVersion;
      const weigh = (grossGrams: number) => call("/filaments/" + b, { grossGrams, expectedVersion: old }, "PATCH");
      expect((await weigh(99)).status).toBe(400);
      expect((await weigh(560)).status).toBe(200);
      expect((await weigh(565)).status).toBe(409);
      expect((await record(retry.id, [used(b, 9)], retryRevision)).status).toBe(409);
      expect((await get(b)).remainingGrams).toBe(460);
      // A replacement controller invalidates the origin of a swap, even
      // when the destination still reports an available slot.
      await withOrgTx(orgAId, tx => tx.update(workspacePrinters).set({ connectionVersion: crypto.randomUUID() })
        .where(eq(workspacePrinters.id, machine!.id)));
      expect((await call("/filaments/" + a + "/move", { expectedVersion: (await get(a)).stockVersion, location: where(0),
        swap: { id: b, expectedVersion: (await get(b)).stockVersion } })).status).toBe(409);
      expect(await get(a)).toMatchObject({ location: where(1), stale: true });
      await withOrgTx(orgAId, tx => tx.update(workspacePrinters).set({ disconnected: true }).where(eq(workspacePrinters.id, machine!.id)));
      expect(await get(b)).toMatchObject({ stale: true });
      expect((await call("/filaments/" + b + "/move", { location: null, storage: "Drawer", expectedVersion: (await get(b)).stockVersion })).status).toBe(200);
      expect((await list()).filter(s => s.id === b)).toMatchObject([{ storage: "Drawer", location: null, stale: false }]);
      expect(captured).not.toHaveBeenCalled();
      for (const task of [first, retry]) await call("/print-queue/" + task.queueId, undefined, "DELETE");
      spools.push(remote.id);
    } finally {
      captured.mockRestore();
      await withOrgTx(orgAId, async tx => {
        await tx.delete(filaments).where(inArray(filaments.id, spools));
        await tx.delete(workspacePrinters).where(inArray(workspacePrinters.id, [machine!.id, source!.id]));
      });
    }
  });

  it("keeps spool snapshots across retries and never writes back to inventory", async () => {
    const request = async (path: string, data?: object, method = "POST", key = orgAFullKey) =>
      app.request("/api/v1" + path, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: data ? JSON.stringify(data) : undefined });
    const stock = async (orgId: string, spoolmanId: number | null) => {
      const [row] = await withOrgTx(orgId, tx => tx.insert(filaments).values({
        orgId, brand: "Test", material: "PLA", colorName: "Lake", colorHex: "#123456", remainingGrams: 900,
        spoolmanId, spoolmanSource: spoolmanId ? "https://inventory.example" : null,
      }).returning());
      return row!.id;
    };
    const first = await stock(orgAId, 421);
    const second = await stock(orgAId, null);
    const foreign = await stock(orgBId, null);
    const [file] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values({
      orgId: orgAId, storageSourceId: orgARoSourceId, filename: "cost.stl", relativePath: "cost.stl",
      format: "stl", category: "model",
    }).returning());
    const fileId = file!.id;
    const model = await (await request("/model-sets", { name: "Costs", fileEntryIds: [fileId] })).json() as { id: string };
    const guide = "/model-sets/" + model.id + "/guide";
    const build = crypto.randomUUID();
    const part = crypto.randomUUID();
    const plan = { name: "First", baseline: 0, requirements: [{ name: "Clip", id: part, kind: "part", quantity: 2, fileId }] };
    expect((await request(guide + "/builds", { id: build, revision: 0, plan }, "PUT")).status).toBe(201);
    const root = guide + "/" + build;
    const attemptId = crypto.randomUUID();
    const queued = await request(root + "/queue", { id: attemptId, revision: 1, fileId, copies: 2, plate: "Clips",
      outputs: [{ part, quantity: 1 }] });
    const { queueId } = await queued.json() as { queueId: string };
    const move = async (status: string) =>
      expect((await request("/print-queue/" + queueId, { status }, "PATCH")).status).toBe(200);
    const history = async () => ((await (await request(guide, undefined, "GET")).json()) as import("@enmesh/shared").ProjectData).attempts;
    const spools = [{ filamentId: first, grams: 25, pricePerKg: 20 }, { filamentId: second, grams: 10, pricePerKg: 50 }];
    const save = (changes = {}, key = orgAFullKey) =>
      request(root + "/materials", { attemptId, currency: "USD", spools, ...changes }, "POST", key);
    expect((await save()).status).toBe(409);
    await move("printing");
    await move("failed");
    expect((await save({}, orgAReadKey)).status).toBe(403);
    expect((await save({}, orgBFullKey)).status).toBe(404);
    expect((await save({ spools: [{ ...spools[0], filamentId: foreign }] })).status).toBe(404);
    expect((await save({ spools: [spools[0], spools[0]] })).status).toBe(400);
    const external = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected inventory request"));
    try {
      expect((await Promise.all([save(), save()])).map(r => r.status)).toEqual([200, 200]);
      expect((await save({ currency: "EUR" })).status).toBe(409);
      for (const status of ["queued", "printing", "done"]) await move(status);
      const retry = (await history())[1]!;
      expect(retry.materials).toBeNull();
      expect((await save({ attemptId: retry.id, spools: [{ filamentId: first, grams: 100, pricePerKg: 30 }] })).status).toBe(200);
      await withOrgTx(orgAId, async tx => {
        const rows = await tx.select().from(filaments).where(inArray(filaments.id, [first, second]));
        expect(rows.map(s => s.remainingGrams)).toEqual([900, 900]);
        await tx.delete(filaments).where(inArray(filaments.id, [first, second]));
      });
      await request("/print-queue/" + queueId, undefined, "DELETE");
      expect((await save()).status).toBe(200);
      const rows = await history();
      expect(rows[0]!.materials!.spools[0]).toMatchObject({ name: expect.stringContaining("Spoolman #421"), pricePerKg: 20 });
      const { materialTotals } = await import("@enmesh/shared");
      expect(materialTotals(rows)).toMatchObject({ grams: 135, cost: 4, usable: 2, perPart: 2 });
      expect(external).not.toHaveBeenCalled();
    } finally {
      external.mockRestore();
      await withOrgTx(orgBId, tx => tx.delete(filaments).where(eq(filaments.id, foreign)));
    }
  });

  it("copies only a reviewed revision in the same workspace and project, even with racing writes", async () => {
    const [set, other] = await withOrgTx(orgAId, tx => tx.insert(modelSets).values([
      { orgId: orgAId, name: "Build variants" }, { orgId: orgAId, name: "Other project" },
    ]).returning());
    const call = (action: string, body: object, key = orgAFullKey, project = set!.id) =>
      app.request("/api/v1/model-sets/" + project + "/guide/" + action, {
        method: action === "builds" ? "PUT" : "POST", headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const choice = crypto.randomUUID(), sourceId = crypto.randomUUID();
    const plan = { name: "First", baseline: 0, notes: "On my desk", decisions: [
      { id: choice, name: "Size", kind: "one", options: ["S", "M"], answers: ["M"], reason: "Stock" },
    ] };
    expect((await call("builds", { id: sourceId, revision: 0, plan })).status).toBe(201);
    const input = { id: crypto.randomUUID(), sourceId, sourceRevision: 1, name: "Second", keepAnswers: [choice], keepReasons: [] };
    expect((await call("copy", input, orgAReadKey)).status).toBe(403);
    expect((await call("copy", input, orgBFullKey)).status).toBe(404);
    expect((await call("copy", input, orgAFullKey, other!.id)).status).toBe(404);
    expect((await call("copy", { ...input, id: sourceId })).status).toBe(400);
    expect((await call("copy", { ...input, plan })).status).toBe(400);
    const pair = await Promise.all([call("copy", input), call("copy", input)]);
    expect(pair.map(r => r.status).sort()).toEqual([200, 201]);
    const saved = await pair[0]!.json() as import("@enmesh/shared").Build;
    expect(await pair[1]!.json()).toEqual(saved);
    expect(saved).toMatchObject({ id: input.id, revision: 1, plan: { name: "Second", notes: "",
      decisions: [{ answers: ["M"], reason: "" }] } });
    expect((await call("copy", { ...input, id: crypto.randomUUID(), name: "second" })).status).toBe(409);
    expect((await call("copy", { ...input, keepAnswers: [] })).status).toBe(409);
    expect((await call("builds", { id: saved.id, revision: 1, plan: { ...saved.plan, notes: "Edited" } })).status).toBe(200);
    expect((await call("copy", input)).status).toBe(409);
    const third = { ...input, id: crypto.randomUUID(), name: "Third" };
    const [edit, copy] = await Promise.all([
      call("builds", { id: sourceId, revision: 1, plan: { ...plan, decisions: [] } }), call("copy", third),
    ]);
    expect(edit.status).toBe(200);
    expect([201, 409]).toContain(copy.status);
    if (copy.status === 201) expect(await copy.json()).toMatchObject({ plan: { decisions: [{ answers: ["M"] }] } });
    expect((await call("copy", { ...third, id: crypto.randomUUID(), name: "Stale" })).status).toBe(409);
  });

  it("accepts a Studio review once in the selected build and never rolls back newer work", async () => {
    const [set, other] = await withOrgTx(orgAId, tx => tx.insert(modelSets).values([
      { orgId: orgAId, name: "Test frame" }, { orgId: orgAId, name: "Other frame" },
    ]).returning());
    const guide = "/api/v1/model-sets/" + set!.id + "/guide";
    const call = (path: string, body?: object, key = orgAFullKey) => app.request("/api/v1/" + path, {
      method: body ? "POST" : "GET", headers: { "X-API-Key": key, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const id = crypto.randomUUID(), partId = crypto.randomUUID();
    const plan = { name: "Workbench", baseline: 0, notes: "Bin 4", next: "Check the plate", requirements: [
      { id: partId, kind: "part", name: "Foot", quantity: 4, have: 2 },
      { id: crypto.randomUUID(), kind: "step", name: "Mount", status: "done" },
    ] };
    const submit = (revision: number, plan: object) => app.request(guide + "/builds", {
      method: "PUT", headers: { "X-API-Key": orgAFullKey, "Content-Type": "application/json" },
      body: JSON.stringify({ id, revision, plan }),
    });
    const created = await submit(0, plan);
    expect(created.status).toBe(201);
    const initial = await created.json() as import("@enmesh/shared").Build;
    const review = { format: "enmesh.studio.review.v1", project: "a".repeat(32), revision: "b".repeat(32),
      job: "c".repeat(32), sha256: "1".repeat(64), gcode: "2".repeat(64), name: "Foot", variant: null,
      profile: "External · Manual link", decision: "revise", findings: 2 };
    const offer = { review, latest: review.revision, manual: true };
    const input = { orgId: orgAId, buildId: id, revision: 1, partId, offer };
    const send = (changes = {}, key = orgAFullKey, model = set!.id) =>
      call("model-sets/" + model + "/guide/studio-review", { ...input, ...changes }, key);
    const read = async (path: string) => (await call(path)).json();
    const queue = await read("print-queue"), hardware = await read("hardware");
    expect((await send({}, orgAReadKey)).status).toBe(403);
    expect((await send({}, orgBFullKey)).status).toBe(404);
    expect((await send({ orgId: orgBId }, orgBFullKey)).status).toBe(404);
    expect((await send({}, orgAFullKey, other!.id)).status).toBe(404);
    expect((await send({ buildId: crypto.randomUUID() })).status).toBe(404);
    expect((await send({ partId: plan.requirements[1]!.id })).status).toBe(409);
    expect((await send({ offer: { ...offer, latest: "e".repeat(32) } })).status).toBe(409);
    expect((await send({ offer: { ...offer, model: "extra" } })).status).toBe(400);
    expect((await send({ plan, approve: true })).status).toBe(400);
    const external = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected external request"));
    try {
      const [first, retry] = await Promise.all([send(), send()]);
      expect([first.status, retry.status]).toEqual([200, 200]);
      const saved = await first.json() as import("@enmesh/shared").Build;
      expect(await retry.json()).toEqual(saved);
      const entry = { partId, part: "Foot", manual: true, review };
      expect(saved.plan).toEqual({ ...initial.plan, studioReviews: [entry] });
      expect(saved.revision).toBe(2);
      const newer = { ...review, job: "d".repeat(32), revision: "e".repeat(32), decision: "reviewed" };
      const changed = { ...offer, review: newer, latest: newer.revision };
      expect((await submit(2, { ...saved.plan, notes: "Bin 5" })).status).toBe(200);
      expect((await send({ revision: 2, offer: changed })).status).toBe(409);
      const accepted = await send({ revision: 3, offer: changed });
      expect(accepted.status).toBe(200);
      expect((await send({ revision: 4 })).status).toBe(409);
      const reopened = await read("model-sets/" + set!.id + "/guide") as import("@enmesh/shared").ProjectData;
      expect(reopened.builds).toEqual([await accepted.json()]);
      expect(reopened.builds[0]!.plan).toEqual({ ...initial.plan, notes: "Bin 5",
        studioReviews: [entry, { ...entry, review: newer }] });
      expect(reopened.attempts).toEqual([]);
      expect(await read("print-queue")).toEqual(queue);
      expect(await read("hardware")).toEqual(hardware);
      expect(external).not.toHaveBeenCalled();
    } finally {
      external.mockRestore();
    }
  });

  it("keeps build guide attempts separate, counts partial plates once and never calls a printer", async () => {
    const call = async (path: string, body?: object, method = "POST", key = orgAFullKey) =>
      app.request("/api/v1" + path, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined });
    const [file] = await withOrgTx(orgAId, tx => tx.insert(fileEntries).values({
      orgId: orgAId, storageSourceId: orgARoSourceId, filename: "guide.3mf", relativePath: "guide.3mf",
      format: "3mf", category: "archive",
    }).returning());
    const fileId = file!.id;
    const model = await (await call("/model-sets", { name: "Multi-part plate", fileEntryIds: [fileId] })).json() as { id: string };
    const guide = "/model-sets/" + model.id + "/guide";
    const build = crypto.randomUUID();
    const root = guide + "/" + build;
    const [a, b, bolt] = ["A", "B", "Bolt"].map(() => crypto.randomUUID());
    const plan = { name: "Shop", baseline: 0, requirements: [
      { name: "A", id: a, kind: "part", quantity: 4, have: 2, fileId },
      { name: "B", id: b, kind: "part", fileId },
      { name: "Bolt", id: bolt, kind: "hardware" },
    ] };
    const external = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"));
    try {
      expect((await call(guide + "/builds", { id: build, revision: 0, plan }, "PUT")).status).toBe(201);
      const input = { id: crypto.randomUUID(), revision: 1, fileId, copies: 1, plate: "Plate 10",
        outputs: [{ part: a, quantity: 2 }, { part: b, quantity: 1 }] };
      const send = (edits = {}, key = orgAFullKey) => call(root + "/queue", { ...input, ...edits }, "POST", key);
      expect((await send({}, orgBFullKey)).status).toBe(404);
      expect((await send({}, orgAReadKey)).status).toBe(403);
      expect((await send({ outputs: [{ part: bolt, quantity: 2 }] })).status).toBe(409);
      const [one, two] = await Promise.all([send(), send()]);
      expect(one.status).toBe(200);
      const { queueId } = await one.json() as { queueId: string };
      expect(await two.json()).toMatchObject({ queueId });
      expect((await send({ id: crypto.randomUUID() })).status).toBe(409);
      const move = async (status: string, target = queueId) => {
        expect((await call("/print-queue/" + target, { status }, "PATCH")).status).toBe(200);
      };
      await move("printing");
      const partial = { attemptId: input.id, status: "partial",
        usable: [{ part: a, quantity: 1 }, { part: b, quantity: 1 }] };
      expect((await call(root + "/outcome", partial, "POST", orgBFullKey)).status).toBe(404);
      expect((await call(root + "/outcome", { ...partial, usable: [] })).status).toBe(400);
      expect((await call(root + "/outcome", partial)).status).toBe(200);
      expect((await call(root + "/outcome", partial)).status).toBe(409);
      const cards = (await (await call("/print-queue", undefined, "GET")).json()) as { items: { id: string; partial?: string }[] };
      expect(cards.items.find(card => card.id === queueId)?.partial).toContain("A × 1");
      expect((await call("/print-queue/" + queueId, { quantity: 5 }, "PATCH")).status).toBe(409);
      const retry = await (await send({ id: crypto.randomUUID(), outputs: [{ part: a, quantity: 1 }] })).json() as { queueId: string };
      for (const status of ["printing", "failed", "queued", "printing", "done"]) await move(status, retry.queueId);
      const data = await (await call(guide, undefined, "GET")).json() as import("@enmesh/shared").ProjectData;
      expect(data.attempts.map(row => row.status)).toEqual(["partial", "failed", "done"]);
      const { countedPlan } = await import("@enmesh/shared");
      const counts = countedPlan(data.builds[0]!.plan, data.attempts);
      expect(counts.requirements.map(r => r.have)).toEqual([4, 1, 0]);
      const c = crypto.randomUUID();
      const studioReviews = [{ part: "A", review: { format: "enmesh.studio.review.v1", project: "a".repeat(32),
        revision: "b".repeat(32), job: "c".repeat(32), sha256: "1".repeat(64), gcode: "2".repeat(64),
        name: "Case", variant: "Low", profile: "Example", decision: "reviewed", findings: 2 } }];
      const dependent = { ...plan, studioReviews, requirements: [...plan.requirements,
        { id: c, name: "Cap", fileId, kind: "part", prerequisites: [a, b] }] };
      expect((await call(guide + "/builds", { id: build, revision: 1, plan: dependent }, "PUT")).status).toBe(200);
      const another = await (await send({ id: crypto.randomUUID(), plate: "Plate 11", revision: 2,
        outputs: [{ part: c, quantity: 1 }] })).json() as { id: string; queueId: string };
      await move("printing", another.queueId);
      await call("/print-queue/" + another.queueId, undefined, "DELETE");
      const lost = await (await call(guide, undefined, "GET")).json() as import("@enmesh/shared").ProjectData;
      expect(lost.attempts.at(-1)?.status).toBe("unknown");
      expect(lost.builds[0]!.plan.studioReviews).toEqual(studioReviews);
      const copy = { id: crypto.randomUUID(), name: "Garage", sourceId: build, sourceRevision: 2, keepAnswers: [], keepReasons: [] };
      const before = await (await call("/print-queue", undefined, "GET")).json();
      expect((await call(guide + "/copy", copy)).status).toBe(201);
      const reopened = await (await call(guide, undefined, "GET")).json() as import("@enmesh/shared").ProjectData;
      expect(reopened.attempts).toEqual(lost.attempts);
      expect(reopened.builds.find(b => b.id === build)).toEqual(lost.builds[0]);
      const variant = reopened.builds.find(b => b.id === copy.id)!.plan;
      expect(variant.studioReviews).toBeUndefined();
      expect(variant.requirements.map(r => r.have)).toEqual([0, 0, 0, 0]);
      expect(await (await call("/print-queue", undefined, "GET")).json()).toEqual(before);
      expect(countedPlan(lost.builds[0]!.plan, lost.attempts).requirements.map(r => r.have)).toEqual([4, 1, 0, 0]);
      expect((await call(root + "/outcome", { attemptId: another.id, status: "failed" })).status).toBe(200);
      expect(external).not.toHaveBeenCalled();
      for (const target of [queueId, retry.queueId]) await call("/print-queue/" + target, undefined, "DELETE");
    } finally {
      external.mockRestore();
    }
  });

  it("requires workspace AI consent before sending Capture candidates", async () => {
    const requested = await createCaptureClient();
    const suggest = () => requested("/api/v1/storage/captures/suggestions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ titles: ["Fixture bracket"], creators: [], merchantLabels: [] }),
    });
    const previous = { ...config.typesafe };
    const provider = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 503 }));
    try {
      Object.assign(config.typesafe, { apiKey: "fixture", baseUrl: "https://fixture.invalid", captureSelectionEnabled: true });
      for (const aiEnabled of [false, true, false]) {
        await withOrgTx(orgAId, tx => tx.insert(workspaceSettings).values({ orgId: orgAId, settingsJson: { aiEnabled } })
          .onConflictDoUpdate({ target: workspaceSettings.orgId, set: { settingsJson: { aiEnabled } } }));
        provider.mockClear();
        const response = await suggest();
        expect(provider).toHaveBeenCalledTimes(aiEnabled ? 1 : 0);
        if (aiEnabled) expect(response.status).toBe(502);
        else expect(await response.json()).toEqual({ enabled: false });
      }
    } finally {
      provider.mockRestore();
      Object.assign(config.typesafe, previous);
      await withOrgTx(orgAId, tx => tx.delete(workspaceSettings).where(eq(workspaceSettings.orgId, orgAId)));
    }
  });

  function captureStager(request: Awaited<ReturnType<typeof createCaptureClient>>) {
    return async (filename: string, bytes = makeBinaryStl()) => {
      const created = await request("/api/v1/storage/upload", { method: "POST", headers: {
        "Tus-Resumable": "1.0.0", "Upload-Length": String(bytes.length),
        "Upload-Metadata": `filename ${Buffer.from(filename).toString("base64")}`,
      } });
      expect(created.status).toBe(201);
      const url = created.headers.get("Location")!;
      const sent = await request(url, { method: "PATCH", headers: {
        "Tus-Resumable": "1.0.0", "Upload-Offset": "0", "Content-Type": "application/offset+octet-stream",
      }, body: new Uint8Array(bytes) });
      expect(sent.status).toBe(204);
      return url.split("/").pop()!;
    };
  }

  it("groups Patreon uploads by post ID and preserves build progress when a post changes", async () => {
    const request = await createCaptureClient(["capture:write", "capture:projects"]);
    const stage = captureStager(request);
    const sourceUrl = "https://www.patreon.com/posts/773456";
    const finish = (uploadId: string, extra: object = {}) => request("/api/v1/storage/captures", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uploadId, sourceUrl, name: "Bonus", creatorName: "Test Maker",
        patreonPostDate: "2026-12-14", ...extra }),
    });
    const first = await stage("body.stl");
    const changed = makeBinaryStl();
    changed.writeFloatLE(14, 108);
    const second = await stage("lid.stl", changed);
    const login = await stage("download.stl", Buffer.from("<!-- expired --><html><form>Sign in</form></html>"));
    expect((await finish(login)).status).toBe(415);
    expect((await finish(first, { sourceUrl: sourceUrl + "?token=private" })).status).toBe(400);
    expect((await finish(first, { sourceUrl: "https://www.patreon.com/file?h=private" })).status).toBe(400);
    const [a, b] = await Promise.all([finish(first, { batchId: crypto.randomUUID() }),
      finish(second, { sourceUrl: "https://patreon.com/maker/posts/old-title-773456" })]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const { modelSetId } = await a.json() as { modelSetId: string };
    expect(await b.json()).toEqual({ modelSetId });
    const guide = "/api/v1/model-sets/" + modelSetId + "/guide";
    const buildId = crypto.randomUUID();
    const headers = { "X-API-Key": orgAFullKey, "Content-Type": "application/json" };
    const plan = { name: "Bench", baseline: 0, requirements: [
      { id: crypto.randomUUID(), kind: "hardware", name: "Pin", quantity: 4, have: 2 },
    ] };
    expect((await app.request(guide + "/builds", { method: "PUT", headers,
      body: JSON.stringify({ id: buildId, revision: 0, plan }) })).status).toBe(201);
    const other = await finish(await stage("body.stl"), { sourceUrl: "https://www.patreon.com/posts/773457" });
    expect(other.status).toBe(201);
    expect(await other.json()).not.toEqual({ modelSetId });
    const revisit = await finish(await stage("renamed.stl"), { name: "Revised bonus" });
    expect(await revisit.json()).toEqual({ modelSetId, unchanged: true });
    changed.writeFloatLE(42, 108);
    const version = await finish(await stage("body.stl", changed), { name: "Revised bonus" });
    expect(version.status).toBe(201);
    expect(await version.json()).toEqual({ modelSetId });
    const read = async (url: string) => (await app.request(url, { headers })).json();
    expect(await read(guide)).toMatchObject({ builds: [{ id: buildId, revision: 1, plan }] });
    expect(await read("/api/v1/model-sets?modelSetId=" + modelSetId)).toMatchObject({ items: [{
      id: modelSetId, sourceUrl, name: "Revised bonus", creatorName: "Test Maker", itemCount: 3,
      usageRights: "unverified", licenseSpdx: "UNKNOWN", patreonPostDate: "2026-12-14",
    }] });
  });

  it("keeps concurrent Capture uploads together, deduplicates retries and isolates existing projects", async () => {
    const request = await createCaptureClient();
    const stage = captureStager(request);
    const sourceUrl = "https://www.printables.com/model/175-mount/files";
    const batchId = crypto.randomUUID();
    const finish = (uploadId: string, options: object) => request("/api/v1/storage/captures", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uploadId, name: "Project 175", sourceUrl, ...options }),
    });
    const a = await stage("mount.stl");
    const b = await stage("arm.stl");
    const [one, two] = await Promise.all([finish(a, { batchId }), finish(b, { batchId: batchId.toUpperCase() })]);
    expect([one.status, two.status]).toEqual([201, 201]);
    const { modelSetId } = await one.json() as { modelSetId: string };
    expect(await two.json()).toEqual({ modelSetId });
    expect(await (await finish(a, { batchId })).json()).toEqual({ modelSetId });
    expect((await finish(a, { batchId: crypto.randomUUID() })).status).toBe(409);

    const repeated = await stage("mount.stl");
    const duplicate = await finish(repeated, { modelSetId, sourceUrl: "https://printables.com/en/model/175" });
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toEqual({ modelSetId, unchanged: true });
    const changed = makeBinaryStl();
    changed.writeFloatLE(14, 108);
    const next = await stage("mount.stl", changed);
    const [outside] = await withOrgTx(orgBId, tx => tx.insert(modelSets).values({
      orgId: orgBId, name: "Other workspace", sourceUrl,
    }).returning());
    for (const options of [
      { modelSetId: outside!.id }, { modelSetId, sourceUrl: undefined },
      { modelSetId, sourceUrl: "https://makerworld.com/models/175" },
      { modelSetId, sourceUrl: "https://printables.com/model/1750-remix" },
      { batchId, sourceUrl: "https://printables.com/model/1750-remix" },
    ]) expect((await finish(next, options)).status).toBe(404);
    expect((await finish(next, { modelSetId, batchId })).status).toBe(400);
    const twin = await stage("mount.stl", changed);
    const simultaneous = await Promise.all([next, twin].map(id => finish(id, { modelSetId, name: "Keep original" })));
    expect(simultaneous.map(r => r.status).sort()).toEqual([200, 201]);
    const files = await withOrgTx(orgAId, tx => tx.select({
      filename: fileEntries.filename, hash: fileEntries.sha256, title: modelSets.name,
    }).from(modelSetItems).innerJoin(fileEntries, eq(fileEntries.id, modelSetItems.fileEntryId))
      .innerJoin(modelSets, eq(modelSets.id, modelSetItems.modelSetId))
      .where(eq(modelSetItems.modelSetId, modelSetId)));
    expect(files.map(f => f.filename).sort()).toEqual(["arm.stl", "mount.stl", "mount.stl"]);
    expect(new Set(files.map(f => f.hash)).size).toBe(2);
    expect(files.every(f => f.title === "Project 175")).toBe(true);

    const local = { batchId: crypto.randomUUID(), sourceUrl: undefined };
    const first = await finish(await stage("left.stl"), local);
    const second = await finish(await stage("right.stl"), local);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(await first.json()).toEqual(await second.json());
  });

  it("limits Capture keys and commits a chunked model with source and rights once", async () => {
    const requested = await createCaptureClient();
    const me = await requested("/api/v1/auth/me");
    expect(await me.json()).toMatchObject({ activeOrgId: orgAId, canCapture: true, organizations: [{ id: orgAId }] });
    expect((await requested("/api/v1/files")).status).toBe(403);
    expect((await requested("/api/v1/api-keys", { method: "POST" })).status).toBe(403);
    expect((await requested("/api/v1/auth/me", { headers: { "X-Enmesh-Org-Id": orgBId } })).status).toBe(403);

    const suggestionsPath = "/api/v1/storage/captures/suggestions";
    const suggestionsRequest = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ titles: ["Captured bracket"], creators: [], merchantLabels: [] }),
    };
    expect(await (await requested(suggestionsPath, suggestionsRequest)).json()).toEqual({ enabled: false });
    expect((await requested(suggestionsPath, {
      ...suggestionsRequest,
      headers: { ...suggestionsRequest.headers, "X-Enmesh-Org-Id": orgBId },
    })).status).toBe(403);
    expect((await app.request(suggestionsPath, {
      ...suggestionsRequest,
      headers: { ...suggestionsRequest.headers, "X-API-Key": orgAFullKey },
    })).status).toBe(403);

    const file = makeBinaryStl();
    const createUpload = (filename: string, bytes: Buffer) =>
      requested("/api/v1/storage/upload", { method: "POST", headers: {
        "Tus-Resumable": "1.0.0", "Upload-Length": String(bytes.length),
        "Upload-Metadata": `filename ${Buffer.from(filename).toString("base64")}`,
      } });
    const created = await createUpload("capture-fixture.stl", file);
    expect(created.status).toBe(201);
    const url = created.headers.get("Location")!;
    const uploadId = url.split("/").pop()!;
    const chunk = (offset: number, bytes: Buffer, path = url) => requested(path, {
      method: "PATCH", headers: { "Tus-Resumable": "1.0.0", "Upload-Offset": String(offset),
        "Content-Type": "application/offset+octet-stream" }, body: new Uint8Array(bytes),
    });

    const staging = path.join(orgAInboxDir, ".capture-staging");
    const [readOnlyStaging] = await withOrgTx(orgBId, (tx) =>
      tx.insert(storageSources).values({
        orgId: orgBId,
        name: "Read-only Capture staging",
        kind: "local_ro",
        configJson: { rootPath: staging },
      }).returning({ id: storageSources.id }),
    );
    try {
      expect((await chunk(0, file)).status).toBe(403);
      expect((await requested(url, { method: "HEAD" })).headers.get("Upload-Offset")).toBe("0");
      await expect(fs.stat(path.join(staging, uploadId))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await withOrgTx(orgBId, (tx) =>
        tx.delete(storageSources).where(eq(storageSources.id, readOnlyStaging!.id)),
      );
    }

    const first = await Promise.all([chunk(0, file.subarray(0, 60)), chunk(0, file.subarray(0, 60))]);
    expect(first.map(response => response.status).sort()).toEqual([204, 409]);
    expect((await requested(url, { method: "HEAD" })).headers.get("Upload-Offset")).toBe("60");
    expect((await chunk(60, file.subarray(60))).status).toBe(204);

    const cover = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
      "base64",
    );
    const coverResponse = await createUpload("cover.png", cover);
    expect(coverResponse.status).toBe(201);
    const coverUrl = coverResponse.headers.get("Location")!;
    expect((await chunk(0, cover, coverUrl)).status).toBe(204);
    const coverUploadId = coverUrl.split("/").pop()!;

    const payload = { uploadId, coverUploadId, name: "Captured bracket", creatorName: "Capture Creator",
      sourceUrl: "https://example.test/bracket", usageRights: "personal_only", rightsHolder: "Capture Creator",
      licenseSpdx: "CC-BY-NC-4.0" };
    const finish = () => requested("/api/v1/storage/captures", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const [one, two] = await Promise.all([finish(), finish()]);
    expect([one.status, two.status].sort()).toEqual([200, 201]);
    const { modelSetId } = await one.json() as { modelSetId: string };
    expect(await two.json()).toEqual({ modelSetId });
    const listUrl = `/api/v1/model-sets?modelSetId=${modelSetId}`;
    const mine = await app.request(listUrl, { headers: { "X-API-Key": orgAFullKey } });
    expect(await mine.json()).toMatchObject({ items: [{ id: modelSetId }] });
    const foreign = await app.request(listUrl, { headers: { "X-API-Key": orgBFullKey } });
    expect(await foreign.json()).toMatchObject({ items: [] });
    const modelCoverUrl = `/api/v1/model-sets/${modelSetId}/cover`;
    const image = await app.request(modelCoverUrl, { headers: { "X-API-Key": orgAFullKey } });
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await image.arrayBuffer())).toEqual(cover);
    expect((await app.request(modelCoverUrl, { headers: { "X-API-Key": orgBFullKey } })).status)
      .toBe(404);
    expect((await app.request(modelCoverUrl)).status).toBe(401);
    const [model] = await withOrgTx(orgAId, tx => tx.select().from(modelSets).where(eq(modelSets.id, modelSetId)));
    expect(model).toMatchObject({ name: payload.name, sourceUrl: payload.sourceUrl,
      usageRights: payload.usageRights, rightsHolder: payload.rightsHolder,
      licenseSpdx: payload.licenseSpdx, commercialPrintsAllowed: false, creatorId: expect.any(String) });
    expect(await fs.readFile(path.join(orgAInboxDir, "capture", uploadId, "capture-fixture.stl"))).toEqual(file);
    await expect(fs.stat(path.join(orgAInboxDir, ".capture-staging", uploadId, "capture-fixture.stl")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("plans batches, links spools to plates, and records workspace-scoped print history", async () => {
    const call = (url: string, method = "GET", body?: object, key = orgAFullKey) =>
      app.request(`/api/v1${url}`, {
        method,
        headers: { "X-API-Key": key, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
    const add = async (url: string, body: object, key = orgAFullKey) => {
      const response = await call(url, "POST", body, key);
      expect(response.status).toBe(201);
      return await response.json() as { id: string };
    };
    const spoolInput = { brand: "Test Workshop", material: "PETG", colorName: "Teal", colorHex: "#0f766e", remainingGrams: 670 };
    expect((await call("/filaments", "POST", spoolInput, orgAReadKey)).status).toBe(403);
    const spool = await add("/filaments", spoolInput);
    const foreignSpool = await add("/filaments", spoolInput, orgBFullKey);
    expect((await call(`/filaments/${spool.id}`, "PATCH", { remainingGrams: 600 }, orgBFullKey)).status).toBe(404);
    expect(await (await call(`/filaments/${spool.id}`, "PATCH", { remainingGrams: 610 })).json())
      .toMatchObject({ id: spool.id, remainingGrams: 610 });

    const batch = await add("/print-batches", { name: "Enclosure build" });
    expect((await call("/print-batches", "POST", { name: "Enclosure build" })).status).toBe(409);
    expect(await (await call(`/print-batches/${batch.id}`, "PATCH", { name: "Enclosures" })).json())
      .toMatchObject({ name: "Enclosures" });
    const [file] = await withOrgTx(orgAId, (tx) => tx.insert(fileEntries).values({
      orgId: orgAId, storageSourceId: orgARoSourceId, filename: "print-enclosure.3mf",
      relativePath: "print-enclosure.3mf", format: "3mf", category: "archive",
      extractedMetaJson: { plates: [
        { index: 1, filamentColors: ["#0f766e", "#ffffff"] },
        { index: 2, filamentColors: ["#000000"] },
      ] },
    }).returning({ id: fileEntries.id }));
    const fileId = file!.id;
    const model = await add("/model-sets", { name: "Print enclosure", fileEntryIds: [fileId] });
    const slot = `/plate-filaments/${fileId}/1/1`;
    expect((await call(slot, "PUT", { filamentId: foreignSpool.id })).status).toBe(404);
    expect((await call(`/plate-filaments/${fileId}/2/1`, "PUT", { filamentId: spool.id })).status).toBe(404);
    expect((await call(slot, "PUT", { filamentId: spool.id })).status).toBe(200);
    expect(await (await call(`/plate-filaments/${fileId}`)).json()).toMatchObject({
      items: [{ plateIndex: 1, slotIndex: 1, filamentId: spool.id }],
    });
    expect(await (await call(`/plate-filaments/${fileId}`, "GET", undefined, orgBFullKey)).json()).toEqual({ items: [] });

    const queueInput = { fileEntryId: fileId, batchId: batch.id, filamentId: spool.id, quantity: 3 };
    expect((await call("/print-queue", "POST", { ...queueInput, filamentId: foreignSpool.id })).status).toBe(404);
    expect((await call("/print-queue", "POST", queueInput, orgBFullKey)).status).toBe(404);
    const item = await add("/print-queue", queueInput);
    const queueUrl = `/print-queue/${item.id}`;
    expect((await call(queueUrl, "PATCH", { status: "done" })).status).toBe(409);
    expect((await call(queueUrl, "PATCH", { status: "printing", expectedStatus: "queued" })).status).toBe(200);
    expect((await call(queueUrl, "PATCH", { status: "failed", expectedStatus: "queued" })).status).toBe(409);
    expect((await call(queueUrl, "PATCH", { completedCount: 4 })).status).toBe(400);
    expect(await (await call(queueUrl, "PATCH", { status: "done", expectedStatus: "printing" })).json())
      .toMatchObject({ status: "done", completedCount: 3 });
    expect(await (await call("/print-queue")).json()).toMatchObject({ items: [{ id: item.id, batchId: batch.id, filamentName: "Teal" }] });
    expect((await call(queueUrl, "PATCH", { notes: '=sum(1,2) "fixture"' })).status).toBe(200);
    const exportUrl = `/print-queue/checklist.csv?batch=${batch.id}`;
    const exported = await call(exportUrl);
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-type")).toContain("text/csv");
    expect(await exported.text()).toContain('"print-enclosure.3mf","Enclosures","done","3","3","PETG Teal","\'=sum(1,2) ""fixture"""');
    expect(await (await call(exportUrl, "GET", undefined, orgBFullKey)).text()).not.toContain("print-enclosure");
    expect(await (await call("/print-queue/checklist.csv?batch=none")).text()).not.toContain("print-enclosure");
    expect(await (await call("/print-queue", "GET", undefined, orgBFullKey)).json()).toEqual({ items: [] });
    expect((await call(queueUrl, "DELETE", undefined, orgBFullKey)).status).toBe(404);

    const callback = `/models/${model.id}/prints`;
    expect((await call(callback, "POST", { status: "failed", notes: "Layer lift" }, orgAReadKey)).status).toBe(403);
    expect((await call(callback, "POST", { status: "failed" }, orgBFullKey)).status).toBe(404);
    const external = await add(callback, { status: "failed", notes: "Layer lift", durationSeconds: 300 });
    const run = await add("/print-runs", { fileEntryId: fileId, status: "succeeded", filamentId: spool.id, filamentGrams: 42 });
    const historyUrl = `/print-runs?fileEntryId=${fileId}`;
    expect(await (await call(historyUrl)).json()).toMatchObject({ stats: { succeeded: 1, failed: 1, total: 2 } });
    expect(await (await call(historyUrl, "GET", undefined, orgBFullKey)).json()).toMatchObject({ items: [], stats: { total: 0 } });
    expect(await (await call(`/model-sets?modelSetId=${model.id}`)).json()).toMatchObject({
      items: [{ printStats: { succeeded: 1, failed: 1, cancelled: 0 } }],
    });
    expect((await call(`/print-runs/${run.id}`, "PATCH", { status: "cancelled" }, orgBFullKey)).status).toBe(404);
    expect((await call(`/print-runs/${run.id}`, "PATCH", { status: "cancelled" })).status).toBe(200);
    expect((await call(`/print-runs/${external.id}`, "DELETE")).status).toBe(200);
    expect(await (await call(historyUrl)).json()).toMatchObject({ stats: { failed: 0, cancelled: 1, total: 1 } });
    expect((await call(`/filaments/${spool.id}`, "DELETE")).status).toBe(200);
    expect(await (await call(`/plate-filaments/${fileId}`)).json()).toEqual({ items: [] });
    expect((await call(`/print-batches/${batch.id}`, "DELETE")).status).toBe(200);
    expect(await (await call("/print-queue")).json()).toMatchObject({ items: [{ id: item.id, batchId: null, filamentId: null }] });
    expect((await call(queueUrl, "DELETE")).status).toBe(200);
  });

});
