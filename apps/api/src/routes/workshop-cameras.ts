import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { sql } from "drizzle-orm";
import type { AppVariables } from "../auth/middleware.js";
import { requireAuth } from "../auth/middleware.js";
import { withOrgTx } from "../db/index.js";
import { cameraSources, readCamera } from "../integrations/workshop-cameras.js";
import { compareCameraSamples, printAdvanced, type CameraSample } from "../integrations/workshop-camera-advice.js";

const id = z.uuid();
const settings = z.object({
  enabled: z.boolean(), record: z.boolean(), imageCheck: z.boolean(),
  membersCanView: z.boolean(),
  retentionHours: z.number().int().min(1).max(168),
}).strict();
type CameraSettings = z.infer<typeof settings>;
const empty: CameraSettings = { enabled: false, record: false, imageCheck: false, membersCanView: false, retentionHours: 24 };
type Frame = { id: string; capturedAt: Date; contentType: string; bytes: Buffer };
const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export const cameraRoutes = new Hono<{ Variables: AppVariables }>();
cameraRoutes.use("*", requireAuth, bodyLimit({ maxSize: 4096 }), async (c, next) => {
  const user = c.get("principal");
  if (user.authMethod === "api_key") return c.json({ error: "Use a signed-in browser." }, 403);
  if (c.req.method === "PUT" && c.req.header("Content-Type")?.split(";")[0]?.trim() !== "application/json") {
    return c.json({ error: "Send camera settings as JSON." }, 415);
  }
  const membership = await withOrgTx(user.orgId, tx => tx.execute<{ role: string }>(sql`
    SELECT role FROM memberships WHERE org_id = ${user.orgId}::uuid AND user_id = ${user.userId}`));
  if (!membership.rows.length) return c.json({ error: "Access revoked." }, 403);
  c.set("principal", { ...user, orgRole: membership.rows[0]!.role as typeof user.orgRole });
  for (const [key, value] of Object.entries(noStore)) c.header(key, value);
  await next();
});

async function camera(c: Context<{ Variables: AppVariables }>) {
  const printerId = id.safeParse(c.req.param("printerId"));
  if (!printerId.success) return null;
  const orgId = c.get("principal").orgId;
  const source = cameraSources().find(row => row.orgId === orgId && row.printerId === printerId.data);
  if (!source) return null;
  const rows = await withOrgTx(orgId, tx => tx.execute<CameraSettings>(sql`
    SELECT enabled, record, image_check AS "imageCheck", members_can_view AS "membersCanView",
      retention_hours AS "retentionHours"
    FROM workshop_cameras WHERE org_id = ${orgId}::uuid AND printer_id = ${printerId.data}::uuid`));
  const cameraSettings = rows.rows[0] ?? empty;
  const role = c.get("principal").orgRole;
  if (!(["owner", "admin"].includes(role) || cameraSettings.membersCanView && role === "member")) return null;
  return { orgId, printerId: printerId.data, source, settings: cameraSettings };
}

cameraRoutes.get("/:printerId", async c => {
  const found = await camera(c);
  return found ? c.json({ ...found.settings, configured: true }) : c.json({ ...empty, configured: false });
});

cameraRoutes.put("/:printerId", async c => {
  const user = c.get("principal");
  if (!["owner", "admin"].includes(user.orgRole)) return c.json({ error: "Only owners and admins can change cameras." }, 403);
  const found = await camera(c);
  if (!found) return c.json({ error: "Camera unavailable." }, 404);
  const input = settings.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Check camera settings." }, 400);
  const s = input.data;
  await withOrgTx(found.orgId, async tx => {
    await tx.execute(sql`
    INSERT INTO workshop_cameras(org_id,printer_id,enabled,record,image_check,members_can_view,retention_hours)
    VALUES (${found.orgId}::uuid,${found.printerId}::uuid,${s.enabled},${s.record},${s.imageCheck},${s.membersCanView},${s.retentionHours})
    ON CONFLICT(org_id,printer_id) DO UPDATE SET
      enabled = EXCLUDED.enabled, record = EXCLUDED.record, image_check = EXCLUDED.image_check,
      members_can_view = EXCLUDED.members_can_view, retention_hours = EXCLUDED.retention_hours`);
    // Make revocation and shorter retention immediate, including when recording is later re-enabled.
    await tx.execute(sql`
      DELETE FROM workshop_camera_frames WHERE org_id = ${found.orgId}::uuid
        AND printer_id = ${found.printerId}::uuid
        AND (${!s.enabled} OR ${!s.record} OR captured_at < now() - (${s.retentionHours} * interval '1 hour'))`);
  });
  return c.json({ ...s, configured: true });
});

cameraRoutes.get("/:printerId/live", async c => {
  const found = await camera(c);
  if (!found?.settings.enabled) return c.json({ error: "Camera disabled." }, 404);
  try {
    const frame = await readCamera(found.source.url);
    c.header("Content-Type", frame.contentType);
    return c.body(new Uint8Array(frame.bytes));
  } catch { return c.json({ error: "Camera unavailable." }, 503); }
});

cameraRoutes.get("/:printerId/frames", async c => {
  const found = await camera(c);
  if (!found?.settings.enabled || !found.settings.record) return c.json({ items: [] });
  const rows = await withOrgTx(found.orgId, tx => tx.execute<{ id: string; capturedAt: Date }>(sql`
    SELECT id, captured_at AS "capturedAt" FROM workshop_camera_frames
    WHERE org_id = ${found.orgId}::uuid AND printer_id = ${found.printerId}::uuid
      AND captured_at > now() - (${found.settings.retentionHours} * interval '1 hour')
    ORDER BY captured_at DESC LIMIT 120`));
  return c.json({ items: rows.rows.map(row => ({ id: row.id, capturedAt: new Date(row.capturedAt).toISOString() })) });
});

cameraRoutes.get("/:printerId/frames/:frameId", async c => {
  const found = await camera(c);
  const frameId = id.safeParse(c.req.param("frameId"));
  if (!found?.settings.enabled || !found.settings.record || !frameId.success) return c.json({ error: "Frame unavailable." }, 404);
  const frames = await withOrgTx(found.orgId, tx => tx.execute<Frame>(sql`
    SELECT id, captured_at AS "capturedAt", content_type AS "contentType", bytes
    FROM workshop_camera_frames WHERE org_id = ${found.orgId}::uuid
      AND printer_id = ${found.printerId}::uuid AND id = ${frameId.data}::uuid
      AND captured_at > now() - (${found.settings.retentionHours} * interval '1 hour')`));
  const frame = frames.rows[0];
  if (!frame) return c.json({ error: "Frame unavailable." }, 404);
  c.header("Content-Type", frame.contentType);
  return c.body(new Uint8Array(frame.bytes));
});

cameraRoutes.post("/:printerId/check", async c => {
  const found = await camera(c);
  if (!found) return c.json({ error: "Camera unavailable." }, 404);
  if (!found.settings.enabled || !found.settings.record || !found.settings.imageCheck) {
    return c.json({ error: "Turn on viewing, saved stills, and advisory checks first." }, 409);
  }
  const previous = await withOrgTx(found.orgId, async tx => {
    // Read timestamps and telemetry first. A slow print can need a much older
    // baseline than the most recent three frames. Fetch only three images.
    type Candidate = Omit<CameraSample, "bytes"> & { id: string; progressNow: number | null; layerNow: number | null };
    const { rows } = await tx.execute<Candidate>(sql`
      SELECT f.id, f.captured_at AS "capturedAt", f.progress, f.layer,
        CASE WHEN jsonb_typeof(o.status->'progress') = 'number' THEN (o.status->>'progress')::real END AS "progressNow",
        CASE WHEN jsonb_typeof(o.status->'layer') = 'number' THEN (o.status->>'layer')::integer END AS "layerNow"
      FROM workshop_camera_frames f
      JOIN printer_observations o ON o.org_id = f.org_id AND o.printer_id = f.printer_id AND o.active_job_id = f.job_id
      WHERE f.org_id = ${found.orgId}::uuid AND f.printer_id = ${found.printerId}::uuid
        AND o.status->>'state' = 'printing' AND o.polled_at > now() - interval '90 seconds'
        AND f.captured_at > now() - interval '30 minutes'
      ORDER BY f.captured_at DESC, f.id LIMIT 64`);
    const [latest, prior, ...older] = rows;
    if (!latest || !prior) return null;
    const observation = { progress: latest.progressNow, layer: latest.layerNow };
    const cutoff = Date.now() - 90_000;
    const baseline = older.find(row => new Date(row.capturedAt).getTime() <= cutoff && printAdvanced(row, observation));
    if (!baseline) return null;
    const images = await tx.execute<CameraSample>(sql`
      SELECT bytes, captured_at AS "capturedAt", progress, layer
      FROM workshop_camera_frames
      WHERE org_id = ${found.orgId}::uuid AND printer_id = ${found.printerId}::uuid
        AND id IN (${latest.id}::uuid, ${prior.id}::uuid, ${baseline.id}::uuid)
      ORDER BY captured_at, id DESC`);
    return { images: images.rows.map(row => ({ ...row, capturedAt: new Date(row.capturedAt) })), observation };
  });
  if (!previous || previous.images.length < 3) return c.json(await compareCameraSamples([]));
  try {
    const current = await readCamera(found.source.url);
    return c.json(await compareCameraSamples([...previous.images, {
      bytes: current.bytes, capturedAt: new Date(), progress: previous.observation.progress,
      layer: previous.observation.layer,
    }]));
  } catch { return c.json({ error: "Camera unavailable." }, 503); }
});

cameraRoutes.delete("/:printerId/frames", async c => {
  const user = c.get("principal");
  if (!["owner", "admin"].includes(user.orgRole)) return c.json({ error: "Only owners and admins can delete frames." }, 403);
  const found = await camera(c);
  if (!found) return c.json({ error: "Camera unavailable." }, 404);
  await withOrgTx(found.orgId, tx => tx.execute(sql`
    DELETE FROM workshop_camera_frames WHERE org_id = ${found.orgId}::uuid AND printer_id = ${found.printerId}::uuid`));
  return c.json({ deleted: true });
});
