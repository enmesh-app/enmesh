import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, organizations, pool, withOrgTx, workspacePrinters } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import { collectCameraFrames } from "./workshop-cameras.js";
import * as cameras from "../integrations/workshop-cameras.js";

const orgId = randomUUID();
const printerId = randomUUID();
const original = process.env.ENMESH_CAMERA_SOURCES;

describe.skipIf(process.env.ENMESH_REQUIRE_DB_TESTS !== "1")("private camera retention", () => {
  beforeAll(async () => {
    await runMigrations();
    await db.insert(organizations).values({ id: orgId, name: "Camera test", slug: `camera-${orgId}` });
    await withOrgTx(orgId, tx => tx.insert(workspacePrinters).values({
      id: printerId, orgId, kind: "moonraker", name: "Camera printer", origin: "http://192.168.1.90",
    }));
    process.env.ENMESH_CAMERA_SOURCES = JSON.stringify([{ orgId, printerId, url: "http://192.168.1.91/frame" }]);
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    if (original === undefined) delete process.env.ENMESH_CAMERA_SOURCES;
    else process.env.ENMESH_CAMERA_SOURCES = original;
    await db.delete(organizations).where(eq(organizations.id, orgId));
    await pool.end();
  });

  it("never polls when recording is off and purges stale or disabled stills", async () => {
    const fetch = vi.spyOn(cameras, "readCamera");
    await withOrgTx(orgId, tx => tx.execute(sql`
      INSERT INTO workshop_cameras(org_id,printer_id) VALUES (${orgId}::uuid,${printerId}::uuid)`));
    await collectCameraFrames();
    expect(fetch).not.toHaveBeenCalled();
    await withOrgTx(orgId, tx => tx.execute(sql`
      INSERT INTO workshop_camera_frames(org_id,printer_id,content_type,bytes)
      VALUES (${orgId}::uuid,${printerId}::uuid,'image/jpeg',${Buffer.from([0xff, 0xd8])})`));
    await collectCameraFrames();
    const rows = await withOrgTx(orgId, tx => tx.execute(sql`
      SELECT id FROM workshop_camera_frames WHERE org_id = ${orgId}::uuid`));
    expect(rows.rows).toHaveLength(0);
  });

  it("rejects cross-workspace printer associations", async () => {
    const foreign = randomUUID();
    await db.insert(organizations).values({ id: foreign, name: "Other workspace", slug: `other-${foreign}` });
    try {
      await expect(withOrgTx(foreign, tx => tx.execute(sql`
        INSERT INTO workshop_cameras(org_id,printer_id) VALUES (${foreign}::uuid,${printerId}::uuid)`)))
        .rejects.toThrow();
    } finally { await db.delete(organizations).where(eq(organizations.id, foreign)); }
  });

  it("takes a still only for a fresh active print and records its progress", async () => {
    const fetch = vi.spyOn(cameras, "readCamera").mockResolvedValue({
      bytes: Buffer.from([0xff, 0xd8]), contentType: "image/jpeg",
    });
    await withOrgTx(orgId, tx => tx.execute(sql`
      UPDATE workshop_cameras SET enabled = true, record = true
      WHERE org_id = ${orgId}::uuid AND printer_id = ${printerId}::uuid`));
    await withOrgTx(orgId, tx => tx.execute(sql`
      INSERT INTO printer_observations(org_id,printer_id,status,polled_at)
      VALUES (${orgId}::uuid,${printerId}::uuid,'{"state":"printing","progress":0.3,"layer":7}'::jsonb,now())
      ON CONFLICT (printer_id) DO UPDATE SET status = excluded.status, polled_at = excluded.polled_at`));
    await collectCameraFrames();
    expect(fetch).toHaveBeenCalledTimes(1);
    const first = await withOrgTx(orgId, tx => tx.execute<{ progress: number; layer: number }>(sql`
      SELECT progress, layer FROM workshop_camera_frames WHERE org_id = ${orgId}::uuid`));
    expect(first.rows).toMatchObject([{ progress: 0.3, layer: 7 }]);
    fetch.mockClear();
    await withOrgTx(orgId, tx => tx.execute(sql`
      UPDATE printer_observations SET status = '{"state":"idle"}'::jsonb
      WHERE org_id = ${orgId}::uuid AND printer_id = ${printerId}::uuid`));
    await collectCameraFrames();
    expect(fetch).not.toHaveBeenCalled();
  });
});
