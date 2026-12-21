import { sql } from "drizzle-orm";
import type { WorkshopEvent } from "@enmesh/shared";
import { config } from "../config.js";
import { db, organizations, withOrgTx } from "../db/index.js";
import { deliveryCapabilities, sendToAlertRelay } from "./alert-delivery.js";
import { runWorkshopRulesOnce } from "./workshop-rules.js";

// Claim before sending. The read feed can replay a missed delivery, but a
// timeout must never cause Hub to send the same webhook twice.
export async function deliverWorkshopEvents(orgId: string) {
  if (!deliveryCapabilities.relay) return;
  for (let n = 0; n < 20; n++) {
    const { rows } = await withOrgTx(orgId, tx => tx.execute<WorkshopEvent>(sql`
      WITH due AS (
        SELECT h.kind, r.seq, r.target_id, r.target_name, r.created_at
        FROM workshop_webhooks h
        JOIN memberships m ON m.org_id=h.org_id AND m.user_id=h.user_id AND m.role IN ('owner','admin')
        JOIN workshop_rule_settings s ON s.org_id=h.org_id AND s.enabled
        JOIN workshop_rule_results r ON r.org_id=h.org_id AND r.kind=h.kind AND r.seq>h.last_seq
        JOIN workshop_rules w ON w.org_id=r.org_id AND w.id=r.rule_id AND w.enabled
        WHERE h.org_id=${orgId} AND r.status='open' AND r.created_at>=greatest(h.created_at, s.enabled_at)
        -- Keep a second worker from advancing this cursor during the five-second relay call.
        -- A crashed worker leaves a claim behind. Resume with the next event after ten seconds.
        AND (h.delivery IS DISTINCT FROM 'attempted' OR h.attempted_at < now() - interval '10 seconds')
        ORDER BY r.seq LIMIT 1 FOR UPDATE OF h SKIP LOCKED
      )
      UPDATE workshop_webhooks h SET last_seq=d.seq, attempted_at=clock_timestamp(), delivery='attempted'
        FROM due d WHERE h.org_id=${orgId} AND h.kind=d.kind AND h.last_seq<d.seq
      RETURNING d.seq::text AS id, d.kind, d.target_id AS "targetId", d.target_name AS "targetName", d.created_at AS "createdAt"`));
    const event = rows[0];
    if (!event) return;
    // The owner may have revoked access between claiming and sending.
    const active = await withOrgTx(orgId, tx => tx.execute<{ email: string }>(sql`
      SELECT u.email FROM workshop_webhooks h
      JOIN memberships m ON m.org_id=h.org_id AND m.user_id=h.user_id AND m.role IN ('owner','admin')
      JOIN users u ON u.id=m.user_id
      JOIN workshop_rule_settings s ON s.org_id=h.org_id AND s.enabled
      JOIN workshop_rule_results r ON r.org_id=h.org_id AND r.seq=h.last_seq
      JOIN workshop_rules w ON w.org_id=r.org_id AND w.id=r.rule_id AND w.enabled
      WHERE h.org_id=${orgId} AND h.kind=${event.kind} AND h.last_seq=${event.id}::bigint
        AND r.status='open' AND r.created_at>=greatest(h.created_at, s.enabled_at)`));
    const recipient = active.rows[0]?.email;
    if (!recipient) continue;
    let delivery = "sent";
    try {
      const url = new URL("/", config.appOrigin);
      url.search = new URLSearchParams({ tab: "workshop", org_id: orgId }).toString();
      const title = event.kind === "bed-cooled" ? "Bed cooled" : "Low stock";
      await sendToAlertRelay({ channel: "webhook", recipient, title, body: event.targetName, url: url.href,
        topic: "workshop", orgId, event });
    } catch {
      delivery = "failed";
    }
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE workshop_webhooks SET delivery=${delivery}
      WHERE org_id=${orgId} AND kind=${event.kind} AND last_seq=${event.id}::bigint`));
    if (delivery === "failed") return;
  }
}

export function startWorkshopRules() {
  let running = false;
  async function cycle() {
    if (running) return;
    running = true;
    try {
      for (const { id } of await db.select({ id: organizations.id }).from(organizations)) {
        try {
          await runWorkshopRulesOnce(id);
          await deliverWorkshopEvents(id);
        } catch {
          console.warn("[workshop] Rule evaluation or delivery failed for a workspace.");
        }
      }
    } catch {
      console.warn("[workshop] Could not list workspaces.");
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => void cycle(), 30_000);
  timer.unref();
  void cycle();
  return () => clearInterval(timer);
}
