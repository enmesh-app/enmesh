import { sql } from "drizzle-orm";
import { db, organizations, withOrgTx } from "../db/index.js";
import { cameraSources, readCamera } from "../integrations/workshop-cameras.js";

const tickMs = 30_000;
let busy = false;
export async function collectCameraFrames() {
  if (busy) return;
  busy = true;
  try {
    const orgs = new Set((await db.select({ id: organizations.id }).from(organizations)).map(o => o.id));
    for (const source of cameraSources()) {
      if (!orgs.has(source.orgId)) continue;
      const enabled = await withOrgTx(source.orgId, tx => tx.execute<{ job: string | null }>(sql`
        SELECT o.active_job_id AS job FROM workshop_cameras c JOIN printer_observations o
          ON o.org_id = c.org_id AND o.printer_id = c.printer_id
        WHERE c.org_id = ${source.orgId}::uuid AND c.printer_id = ${source.printerId}::uuid
          AND c.enabled AND c.record AND o.status->>'state' = 'printing'
          AND o.polled_at > now() - interval '90 seconds'`));
      if (!enabled.rows.length) continue;
      try {
        const image = await readCamera(source.url);
        await withOrgTx(source.orgId, tx => tx.execute(sql`
          INSERT INTO workshop_camera_frames(org_id,printer_id,content_type,bytes,job_id,progress,layer)
          SELECT ${source.orgId}::uuid,${source.printerId}::uuid,${image.contentType},${image.bytes},o.active_job_id,
            CASE WHEN jsonb_typeof(o.status->'progress') = 'number' THEN (o.status->>'progress')::real END,
            CASE WHEN jsonb_typeof(o.status->'layer') = 'number' THEN (o.status->>'layer')::integer END
          FROM printer_observations o JOIN workshop_cameras c
            ON c.org_id = o.org_id AND c.printer_id = o.printer_id
          WHERE o.org_id = ${source.orgId}::uuid AND o.printer_id = ${source.printerId}::uuid
            AND o.active_job_id IS NOT DISTINCT FROM ${enabled.rows[0]!.job}::uuid
            AND c.enabled AND c.record AND o.status->>'state' = 'printing'
            AND o.polled_at > now() - interval '90 seconds'`));
      } catch { console.warn("[camera] approved source unavailable"); }
    }
    for (const orgId of orgs) {
      await withOrgTx(orgId, tx => tx.execute(sql`
        DELETE FROM workshop_camera_frames f USING workshop_cameras c
        WHERE f.org_id = ${orgId}::uuid AND f.org_id = c.org_id AND f.printer_id = c.printer_id
          AND (f.captured_at < now() - c.retention_hours * interval '1 hour' OR NOT c.record OR NOT c.enabled)`));
    }
  } finally { busy = false; }
}
export function startCameraQueue() {
  const timer = setInterval(() => void collectCameraFrames().catch(() =>
    console.warn("[camera] collection cycle failed")), tickMs);
  timer.unref();
  void collectCameraFrames().catch(() => console.warn("[camera] initial cycle failed"));
  return () => clearInterval(timer);
}
