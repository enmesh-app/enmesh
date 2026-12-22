import { sql } from "drizzle-orm";
import * as webPush from "web-push";
import type { AlertChannel, AlertKind, WorkshopProfile } from "@enmesh/shared";
import { db, organizations, withOrgTx } from "../db/index.js";
import { config } from "../config.js";
import { alertRule, getAlertSettings, isQuiet } from "../integrations/alert-settings.js";

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
type Notice = { orgId: string; incidentId: string; channels: AlertChannel[]; title: string; body: string; notBefore: Date };
type Due = { id: string; incidentId: string; userId: string; channel: AlertChannel; title: string; body: string; email: string; subscription: unknown };

const publicKey = process.env.ENMESH_ALERT_VAPID_PUBLIC_KEY;
const privateKey = process.env.ENMESH_ALERT_VAPID_PRIVATE_KEY;
const subject = process.env.ENMESH_ALERT_VAPID_SUBJECT;
const relayUrl = process.env.ENMESH_ALERT_RELAY_URL;
const relayToken = process.env.ENMESH_ALERT_RELAY_TOKEN;
const hasRelay = (() => {
  if (!relayUrl || !relayToken) return false;
  try {
    const endpoint = new URL(relayUrl);
    return endpoint.protocol === "https:" && !endpoint.username && !endpoint.password;
  } catch { return false; }
})();
const hasPush = (() => {
  if (!publicKey || !privateKey || !subject) return false;
  try { webPush.setVapidDetails(subject, publicKey, privateKey); return true; }
  catch { console.warn("[alert-delivery] invalid browser push configuration"); return false; }
})();
export const deliveryCapabilities = { push: hasPush, relay: hasRelay, publicKey: hasPush ? publicKey : null };

export async function enqueueAlert(tx: OrgTx, notice: Notice) {
  const { orgId, incidentId, title, body, notBefore } = notice;
  if (!notice.channels.length) return;
  const channels = [...new Set(notice.channels)];
  await tx.execute(sql`
    INSERT INTO alert_delivery_outbox(org_id,incident_id,user_id,channel,title,body,due_at)
    SELECT ${orgId}::uuid, ${incidentId}::uuid, p.user_id, ch.name, ${title.slice(0, 180)}, ${body.slice(0, 900)}, ${notBefore}
    FROM alert_delivery_preferences p
    CROSS JOIN LATERAL jsonb_array_elements_text(p.channels) ch(name)
    JOIN memberships m ON m.org_id=p.org_id AND m.user_id=p.user_id
    WHERE p.org_id=${orgId}::uuid AND ch.name IN (${sql.join(channels.map(channel => sql`${channel}`), sql`, `)})
    ON CONFLICT (org_id,incident_id,user_id,channel) DO UPDATE SET
      title=EXCLUDED.title,body=EXCLUDED.body,due_at=GREATEST(alert_delivery_outbox.due_at,EXCLUDED.due_at)
    WHERE alert_delivery_outbox.state='pending'
  `);
}

function alertUrl(incidentId: string, orgId: string) {
  const link = new URL(config.appOrigin);
  link.pathname = "/";
  link.search = new URLSearchParams({ tab: "workshop", org_id: orgId, incident: incidentId }).toString();
  return link.toString();
}

async function send(orgId: string, item: Due) {
  const payload = { title: item.title, body: item.body, url: alertUrl(item.incidentId, orgId) };
  if (item.channel === "push") {
    if (!hasPush || !item.subscription) throw new Error("Push unavailable");
    await webPush.sendNotification(item.subscription as webPush.PushSubscription, JSON.stringify(payload), { TTL: 3600 });
    return;
  }
  await sendToAlertRelay({ channel: item.channel, recipient: item.email, ...payload });
}

export async function sendToAlertRelay(message: object) {
  const activeRelayUrl = process.env.ENMESH_ALERT_RELAY_URL;
  const activeRelayToken = process.env.ENMESH_ALERT_RELAY_TOKEN;
  if (!activeRelayUrl || !activeRelayToken) throw new Error("Relay unavailable");
  const endpoint = new URL(activeRelayUrl);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) throw new Error("Invalid relay URL");
  const response = await fetch(endpoint, { method: "POST", signal: AbortSignal.timeout(5000), redirect: "error",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${activeRelayToken}` },
    body: JSON.stringify(message) });
  if (!response.ok) throw new Error("Relay rejected alert");
}

export async function runAlertDeliveryOnce() {
  const orgs = await db.select({ id: organizations.id }).from(organizations);
  for (const org of orgs) {
    const due = await withOrgTx(org.id, tx => tx.execute<Due>(sql`
      WITH claimed AS (
        SELECT o.id FROM alert_delivery_outbox o
        JOIN memberships m ON m.org_id=o.org_id AND m.user_id=o.user_id
        JOIN printer_incidents i ON i.org_id=o.org_id AND i.id=o.incident_id
        WHERE o.org_id=${org.id}::uuid AND o.state='pending' AND o.due_at<=now()
        ORDER BY o.due_at,o.id FOR UPDATE OF o SKIP LOCKED LIMIT 20
      )
      UPDATE alert_delivery_outbox o SET state='attempted',attempted_at=clock_timestamp()
      FROM claimed c WHERE o.org_id=${org.id}::uuid AND o.id=c.id
      RETURNING o.id,o.incident_id AS "incidentId",o.user_id AS "userId",o.channel,o.title,o.body,
        (SELECT u.email FROM users u WHERE u.id=o.user_id) AS email,
        (SELECT s.subscription FROM alert_push_subscriptions s WHERE s.org_id=o.org_id AND s.user_id=o.user_id
          ORDER BY s.created_at DESC LIMIT 1) AS subscription
    `));
    for (const item of due.rows) {
      const deliveryState = await withOrgTx(org.id, async tx => {
        const check = await tx.execute<{ allowed: boolean; optedIn: boolean; subscriptionEndpoint: string | null }>(sql`
          SELECT i.acknowledged_at IS NULL AND (i.muted_until IS NULL OR i.muted_until<now())
            AND m.user_id IS NOT NULL AS allowed,
            EXISTS (SELECT 1 FROM alert_delivery_preferences p WHERE p.org_id=i.org_id
              AND p.user_id=${item.userId} AND p.channels ? ${item.channel}) AS "optedIn",
            (SELECT s.endpoint FROM alert_push_subscriptions s WHERE s.org_id=i.org_id
              AND s.user_id=${item.userId} ORDER BY s.created_at DESC LIMIT 1) AS "subscriptionEndpoint"
          FROM printer_incidents i LEFT JOIN memberships m ON m.org_id=i.org_id AND m.user_id=${item.userId}
          WHERE i.org_id=${org.id}::uuid AND i.id=${item.incidentId}::uuid`);
        const settings = await getAlertSettings(tx, org.id);
        // A printer can be stored, removed, or opted out during the grouping window.
        const devices = await tx.execute<{ id: string; profile: WorkshopProfile; kind: AlertKind }>(sql`
          SELECT p.id, p.workshop AS profile, e.kind FROM printer_events e
          JOIN workspace_printers p ON p.org_id = e.org_id AND p.id = e.printer_id
          WHERE e.org_id = ${org.id}::uuid AND e.incident_id = ${item.incidentId}::uuid`);
        const eligible = devices.rows.some(({ id, profile, kind }) => {
          const rule = alertRule(settings, id, profile.group);
          return !["off", "repair", "stored"].includes(profile.mode ?? "") &&
            rule.events.includes(kind) && rule.channels.includes(item.channel);
        });
        return { check: check.rows[0], eligible: eligible && !isQuiet(settings, new Date()) };
      });
      if (!deliveryState.eligible || !deliveryState.check?.allowed || !deliveryState.check.optedIn ||
          (item.channel === "push" && (!deliveryState.check.subscriptionEndpoint || deliveryState.check.subscriptionEndpoint !==
            (item.subscription as { endpoint?: string } | null)?.endpoint))) {
        await withOrgTx(org.id, tx => tx.execute(sql`UPDATE alert_delivery_outbox SET state='suppressed'
          WHERE org_id=${org.id}::uuid AND id=${item.id}::uuid`));
        continue;
      }
      try { await send(org.id, item); }
      catch {
        await withOrgTx(org.id, tx => tx.execute(sql`UPDATE alert_delivery_outbox SET state='failed'
          WHERE org_id=${org.id}::uuid AND id=${item.id}::uuid`));
        console.warn("[alert-delivery] delivery attempt failed");
      }
    }
  }
}

export function startAlertDeliveryQueue() {
  const timer = setInterval(() => { void runAlertDeliveryOnce().catch(() => console.warn("[alert-delivery] cycle failed")); }, 30_000);
  timer.unref();
  void runAlertDeliveryOnce().catch(() => console.warn("[alert-delivery] initial cycle failed"));
  return () => clearInterval(timer);
}
