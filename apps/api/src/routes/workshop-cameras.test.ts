import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import * as cameras from "../integrations/workshop-cameras.js";
import { eq, sql } from "drizzle-orm";
import { createApp } from "../app.js";
import { config } from "../config.js";
import { db, memberships, organizations, pool, users, withOrgTx, workspacePrinters } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";

const orgId = randomUUID();
const printerId = randomUUID();
const ownerId = randomUUID();
const memberId = randomUUID();
const ownerEmail = `camera-owner-${ownerId}@example.test`;
const memberEmail = `camera-member-${memberId}@example.test`;
const oldSources = process.env.ENMESH_CAMERA_SOURCES;
const oldProxy = config.trustedProxyHeaders;
const app = createApp();
const uri = `/api/v1/workshop-cameras/${printerId}`;

function request(email: string, suffix = "", init: RequestInit = {}) {
  return app.request(`${uri}${suffix}`, { ...init, headers: {
    "Remote-Email": email, "X-Enmesh-Org-Id": orgId,
    "Content-Type": "application/json", ...init.headers,
  } });
}

describe.skipIf(process.env.ENMESH_REQUIRE_DB_TESTS !== "1")("camera viewer revocation", () => {
  beforeAll(async () => {
    await runMigrations();
    config.trustedProxyHeaders = true;
    process.env.ENMESH_CAMERA_SOURCES = JSON.stringify([{ orgId, printerId, url: "http://192.168.1.90/frame" }]);
    await db.insert(organizations).values({ id: orgId, name: "Camera viewers", slug: `camera-viewers-${orgId}` });
    await db.insert(users).values([
      { id: ownerId, email: ownerEmail, name: "Owner" },
      { id: memberId, email: memberEmail, name: "Member" },
    ]);
    await db.insert(memberships).values([
      { orgId, userId: ownerId, role: "owner" },
      { orgId, userId: memberId, role: "member" },
    ]);
    await withOrgTx(orgId, tx => tx.insert(workspacePrinters).values({
      id: printerId, orgId, kind: "moonraker", name: "Camera printer", origin: "http://192.168.1.91",
    }));
  });
  afterAll(async () => {
    config.trustedProxyHeaders = oldProxy;
    if (oldSources === undefined) delete process.env.ENMESH_CAMERA_SOURCES;
    else process.env.ENMESH_CAMERA_SOURCES = oldSources;
    await db.delete(organizations).where(eq(organizations.id, orgId));
    await db.delete(users).where(eq(users.id, ownerId));
    await db.delete(users).where(eq(users.id, memberId));
    await pool.end();
  });

  it("defaults to owners and admins and revokes a downgraded viewer on every image path", async () => {
    expect((await request(memberEmail)).status).toBe(200);
    expect((await (await request(memberEmail)).json() as { configured: boolean }).configured).toBe(false);
    const enabled = { enabled: true, record: true, imageCheck: true, membersCanView: true, retentionHours: 24 };
    expect((await request(ownerEmail, "", { method: "PUT", body: JSON.stringify(enabled) })).status).toBe(200);
    await withOrgTx(orgId, tx => tx.execute(sql`
      INSERT INTO workshop_camera_frames(org_id,printer_id,content_type,bytes)
      VALUES (${orgId}::uuid,${printerId}::uuid,'image/jpeg',${Buffer.from([0xff, 0xd8])})`));
    const list = await request(memberEmail, "/frames");
    expect(list.status).toBe(200);
    const frameId = ((await list.json()) as { items: { id: string }[] }).items[0]!.id;
    expect((await request(memberEmail, `/frames/${frameId}`)).status).toBe(200);
    await db.update(memberships).set({ role: "viewer" }).where(eq(memberships.userId, memberId));
    expect((await request(memberEmail, "/live")).status).toBe(404);
    expect(((await (await request(memberEmail, "/frames")).json()) as { items: unknown[] }).items).toEqual([]);
    expect((await request(memberEmail, `/frames/${frameId}`)).status).toBe(404);
    expect((await request(memberEmail, "/check", { method: "POST" })).status).toBe(404);
  });

  it("checks the active print between normal 30-second captures once a baseline is available", async () => {
    const job = randomUUID();
    const settings = { enabled: true, record: true, imageCheck: true, membersCanView: false, retentionHours: 1 };
    expect((await request(ownerEmail, "", { method: "PUT", body: JSON.stringify(settings) })).status).toBe(200);
    const still = (value: number) => sharp({ create: { width: 32, height: 32, channels: 3,
      background: { r: value, g: value, b: value } } }).png().toBuffer();
    const bytes = await still(20);
    const read = vi.spyOn(cameras, "readCamera").mockResolvedValue({ bytes: await still(230), contentType: "image/png" });
    try {
      await withOrgTx(orgId, async tx => {
        await tx.execute(sql`INSERT INTO printer_jobs(id,org_id,printer_id,device_key,state,started_at,last_seen_at)
          VALUES(${job},${orgId},${printerId},'camera-test','printing',now()-interval '10 minutes',now())`);
        await tx.execute(sql`INSERT INTO printer_observations(org_id,printer_id,status,polled_at,active_job_id)
          VALUES(${orgId},${printerId},'{"state":"printing","layer":24}'::jsonb,now(),${job})`);
      });
      const add = (age: number) => withOrgTx(orgId, tx => tx.execute(sql`
        INSERT INTO workshop_camera_frames(org_id,printer_id,job_id,content_type,bytes,captured_at,layer)
        VALUES(${orgId},${printerId},${job},'image/png',${bytes},now()-${age}*interval '1 second',20)`));
      for (const age of [75, 45, 15]) await add(age);
      const check = async () => (await request(ownerEmail, "/check", { method: "POST" })).json();
      expect(await check()).toMatchObject({ finding: "insufficient_evidence" });
      await add(105);
      expect(await check()).toMatchObject({ finding: "scene_changed" });
      // A one-hour job moves about three percentage points in 105 seconds.
      await withOrgTx(orgId, async tx => {
        await tx.execute(sql`UPDATE workshop_camera_frames SET layer = NULL, progress = 0.41
          WHERE org_id = ${orgId} AND printer_id = ${printerId} AND job_id = ${job}`);
        await tx.execute(sql`UPDATE printer_observations SET status = '{"state":"printing","progress":0.44}'::jsonb
          WHERE org_id = ${orgId} AND printer_id = ${printerId}`);
      });
      expect(await check()).toMatchObject({ finding: "scene_changed" });
      await withOrgTx(orgId, tx => tx.execute(sql`UPDATE workshop_camera_frames SET progress = 0.44
        WHERE org_id = ${orgId} AND printer_id = ${printerId} AND job_id = ${job}`));
      expect(await check()).toMatchObject({ finding: "insufficient_evidence" });
      await add(600);
      await withOrgTx(orgId, tx => tx.execute(sql`UPDATE workshop_camera_frames SET progress = 0.43, layer = NULL
        WHERE org_id = ${orgId} AND job_id = ${job} AND captured_at < now() - interval '5 minutes'`));
      expect(await check()).toMatchObject({ finding: "scene_changed" });
    } finally { read.mockRestore(); }
  });

  it("deletes affected stills in the settings transaction", async () => {
    const off = { enabled: true, record: false, imageCheck: false, membersCanView: false, retentionHours: 1 };
    expect((await request(ownerEmail, "", { method: "PUT", body: JSON.stringify(off) })).status).toBe(200);
    const count = await withOrgTx(orgId, tx => tx.execute<{ count: string }>(sql`
      SELECT count(*)::text AS count FROM workshop_camera_frames WHERE org_id = ${orgId}::uuid`));
    expect(count.rows[0]?.count).toBe("0");
    const on = { ...off, record: true };
    expect((await request(ownerEmail, "", { method: "PUT", body: JSON.stringify(on) })).status).toBe(200);
    expect(((await (await request(ownerEmail, "/frames")).json()) as { items: unknown[] }).items).toEqual([]);
    await withOrgTx(orgId, tx => tx.execute(sql`
      INSERT INTO workshop_camera_frames(org_id,printer_id,content_type,bytes,captured_at)
      VALUES (${orgId}::uuid,${printerId}::uuid,'image/jpeg',${Buffer.from([0xff, 0xd8])},now() - interval '2 hours')`));
    const long = { ...on, retentionHours: 24 };
    expect((await request(ownerEmail, "", { method: "PUT", body: JSON.stringify(long) })).status).toBe(200);
    expect((await request(ownerEmail, "", { method: "PUT", body: JSON.stringify(on) })).status).toBe(200);
    expect(((await (await request(ownerEmail, "/frames")).json()) as { items: unknown[] }).items).toEqual([]);
  });
});
