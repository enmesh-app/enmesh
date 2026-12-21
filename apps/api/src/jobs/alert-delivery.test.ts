import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { apiKeys, db, memberships, organizations, pool, users, withOrgTx, workspacePrinters } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import { createApp } from "../app.js";
import { config } from "../config.js";
import { enqueueAlert, runAlertDeliveryOnce } from "./alert-delivery.js";
import { trustedPushEndpoint } from "../routes/alert-delivery.js";

describe("push endpoint validation", () => {
  it("rejects local addresses and URL tricks before a server-side push request", () => {
    expect(trustedPushEndpoint("https://fcm.googleapis.com/fcm/send/a")).toBe(true);
    expect(trustedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/a")).toBe(true);
    expect(trustedPushEndpoint("https://127.0.0.1/admin")).toBe(false);
    expect(trustedPushEndpoint("https://other.notify.windows.com/path")).toBe(false);
    expect(trustedPushEndpoint("https://fcm.googleapis.com.attacker.test/a")).toBe(false);
    expect(trustedPushEndpoint("https://user@fcm.googleapis.com/a")).toBe(false);
    expect(trustedPushEndpoint("https://fcm.googleapis.com:444/a")).toBe(false);
  });
});

const orgId = randomUUID();
const userId = `delivery-${orgId}`;
const incidentId = randomUUID();
const printerId = randomUUID();
const rawKey = `enm_${randomUUID().replaceAll("-", "")}`;
const oldProxy = config.trustedProxyHeaders;
const oldProxySecret = config.trustedProxySecret;
const app = createApp();
describe.skipIf(process.env.ENMESH_REQUIRE_DB_TESTS !== "1")("tenant-scoped alert delivery", () => {
  beforeAll(async () => {
    await runMigrations();
    config.trustedProxyHeaders = true;
    config.trustedProxySecret = undefined;
    await db.insert(organizations).values({ id: orgId, name: "Delivery test", slug: `delivery-${orgId}` });
    await db.insert(users).values({ id: userId, name: "Maker", email: `${userId}@example.test` });
    await db.insert(memberships).values({ orgId, userId, role: "owner" });
    await db.insert(apiKeys).values({ orgId, userId, name: "Read-only test", keyPrefix: rawKey.slice(0, 12),
      keyHash: createHash("sha256").update(rawKey).digest("hex"), scopes: ["read"] });
    await withOrgTx(orgId, tx => tx.execute(sql`INSERT INTO printer_incidents(id,org_id,kind)
      VALUES(${incidentId}::uuid,${orgId}::uuid,'error')`));
    await withOrgTx(orgId, async tx => {
      await tx.insert(workspacePrinters).values({ id: printerId, orgId, kind: "moonraker", name: "Spare",
        origin: "http://192.168.1.42", workshop: { group: "Shelf" } });
      await tx.execute(sql`INSERT INTO printer_events (org_id,printer_id,kind,happened_at,incident_id,event_key)
        VALUES (${orgId}::uuid,${printerId}::uuid,'error',now(),${incidentId}::uuid,'test')`);
    });
  });
  afterAll(async () => {
    config.trustedProxyHeaders = oldProxy;
    config.trustedProxySecret = oldProxySecret;
    await db.delete(organizations).where(eq(organizations.id, orgId));
    await db.delete(users).where(eq(users.id, userId));
    await pool.end();
  });

  it("serves JSON without the trailing slash, hides the push endpoint, and rejects API keys", async () => {
    const subscriptionEndpoint = "https://fcm.googleapis.com/fcm/send/test";
    await withOrgTx(orgId, tx => tx.execute(sql`INSERT INTO alert_push_subscriptions(org_id,user_id,endpoint,subscription)
      VALUES(${orgId}::uuid,${userId},${subscriptionEndpoint},${JSON.stringify({ endpoint: subscriptionEndpoint, keys: { p256dh: "a", auth: "b" } })}::jsonb)`));
    const response = await app.request("/api/v1/alert-delivery", { headers: {
      "Remote-Email": `${userId}@example.test`, "X-Enmesh-Org-Id": orgId,
    } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.text();
    expect(body).not.toContain(subscriptionEndpoint);
    expect(JSON.parse(body)).toMatchObject({ subscriptionHash: createHash("sha256").update(subscriptionEndpoint).digest("hex") });
    const keyResponse = await app.request("/api/v1/alert-delivery", { headers: {
      "X-API-Key": rawKey, "X-Enmesh-Org-Id": orgId,
    } });
    expect(keyResponse.status).toBe(403);
  });

  it("requires the Hub origin and JSON on mutations", async () => {
    const headers = { "Remote-Email": `${userId}@example.test`, "X-Enmesh-Org-Id": orgId };
    const call = (extra: Record<string, string>) => app.request("/api/v1/alert-delivery/preferences", {
      method: "PUT", headers: { ...headers, ...extra }, body: "[]",
    });
    expect((await call({ "Content-Type": "application/json" })).status).toBe(403);
    expect((await call({ Origin: "https://other.example.test", "Content-Type": "application/json" })).status).toBe(403);
    expect((await call({ Origin: new URL(config.appOrigin).origin, "Content-Type": "text/plain" })).status).toBe(415);
    const large = await app.request("/api/v1/alert-delivery/preferences", {
      method: "PUT", headers: { ...headers, Origin: new URL(config.appOrigin).origin,
        "Content-Type": "application/json" }, body: "x".repeat(5000),
    });
    expect(large.status).toBe(413);
  });

  it("requires opt-in and updates one pending notice when an incident gains details", async () => {
    const notice = { orgId, incidentId, channels: ["email"] as const, title: "Printer alert",
      body: "First detail", notBefore: new Date(Date.now() + 3_600_000) };
    await withOrgTx(orgId, tx => enqueueAlert(tx, { ...notice, channels: [...notice.channels] }));
    const getRows = () => withOrgTx(orgId, async tx => (await tx.execute<{ body: string; state: string }>(sql`
      SELECT body,state FROM alert_delivery_outbox WHERE org_id=${orgId}::uuid`)).rows);
    expect(await getRows()).toEqual([]);
    await withOrgTx(orgId, tx => tx.execute(sql`INSERT INTO alert_delivery_preferences(org_id,user_id,channels)
      VALUES(${orgId}::uuid,${userId},'["email"]'::jsonb)`));
    await withOrgTx(orgId, tx => enqueueAlert(tx, { ...notice, channels: [...notice.channels] }));
    await withOrgTx(orgId, tx => enqueueAlert(tx, { ...notice, channels: [...notice.channels], body: "First and second detail" }));
    expect(await getRows()).toEqual([{ body: "First and second detail", state: "pending" }]);
  });

  it("suppresses pending delivery when opt-in is revoked before send", async () => {
    const send = vi.spyOn(globalThis, "fetch");
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE alert_delivery_outbox
      SET due_at=now()-interval '1 second' WHERE org_id=${orgId}::uuid`));
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE alert_delivery_preferences
      SET channels='[]'::jsonb WHERE org_id=${orgId}::uuid AND user_id=${userId}`));
    await runAlertDeliveryOnce();
    const { rows } = await withOrgTx(orgId, tx => tx.execute<{ state: string }>(sql`
      SELECT state FROM alert_delivery_outbox WHERE org_id=${orgId}::uuid`));
    expect(rows).toEqual([{ state: "suppressed" }]);
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
  });

  it("suppresses external delivery during quiet hours without sending", async () => {
    const hm = (date: Date) => date.toISOString().slice(11, 16);
    const now = Date.now();
    const quiet = { start: hm(new Date(now - 60_000)), end: hm(new Date(now + 120_000)), timeZone: "UTC" };
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE alert_delivery_preferences
      SET channels='["email"]'::jsonb WHERE org_id=${orgId}::uuid AND user_id=${userId}`));
    await withOrgTx(orgId, tx => tx.execute(sql`INSERT INTO printer_alert_settings(org_id,settings)
      VALUES(${orgId}::uuid,${JSON.stringify({ defaults: { events: ["error"], channels: ["email"] }, rules: [], quiet })}::jsonb)
      ON CONFLICT(org_id) DO UPDATE SET settings=EXCLUDED.settings`));
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE alert_delivery_outbox
      SET state='pending',due_at=now()-interval '1 second' WHERE org_id=${orgId}::uuid`));
    const send = vi.spyOn(globalThis, "fetch");
    await runAlertDeliveryOnce();
    const { rows } = await withOrgTx(orgId, tx => tx.execute<{ state: string }>(sql`
      SELECT state FROM alert_delivery_outbox WHERE org_id=${orgId}::uuid`));
    expect(rows[0]?.state).toBe("suppressed");
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
  });

  it("sends one opted-in relay notice and does not resend it on another cycle", async () => {
    vi.stubEnv("ENMESH_ALERT_RELAY_URL", "https://relay.example.test/alerts");
    vi.stubEnv("ENMESH_ALERT_RELAY_TOKEN", "test-token");
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE printer_alert_settings
      SET settings=jsonb_set(settings,'{quiet}','null'::jsonb) WHERE org_id=${orgId}::uuid`));
    await withOrgTx(orgId, tx => tx.execute(sql`UPDATE alert_delivery_outbox
      SET state='pending',due_at=now()-interval '1 second' WHERE org_id=${orgId}::uuid`));
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    await runAlertDeliveryOnce();
    await runAlertDeliveryOnce();
    expect(send).toHaveBeenCalledTimes(1);
    const [url, options] = send.mock.calls[0]!;
    expect(String(url)).toBe("https://relay.example.test/alerts");
    expect(options?.method).toBe("POST");
    expect(JSON.parse(String(options?.body))).toMatchObject({
      channel: "email", recipient: `${userId}@example.test`, title: "Printer alert",
      body: "First and second detail",
    });
    const { rows } = await withOrgTx(orgId, tx => tx.execute<{ state: string }>(sql`
      SELECT state FROM alert_delivery_outbox WHERE org_id=${orgId}::uuid`));
    expect(rows).toEqual([{ state: "attempted" }]);
    send.mockRestore();
    vi.unstubAllEnvs();
  });

  it("rechecks printer mode and overrides after an incident has queued", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubEnv("ENMESH_ALERT_RELAY_URL", "https://relay.example.test/alerts");
    vi.stubEnv("ENMESH_ALERT_RELAY_TOKEN", "test-token");
    try {
      for (const mode of ["stored", "normal"] as const) {
        const rules = mode === "stored" ? [] : [{ scope: "group", target: "Shelf", events: ["error"], channels: [] }];
        const settings = { defaults: { events: ["error"], channels: ["email"] }, rules, quiet: null };
        await withOrgTx(orgId, async tx => {
          await tx.update(workspacePrinters).set({ workshop: { mode, group: "Shelf" } }).where(eq(workspacePrinters.id, printerId));
          await tx.execute(sql`UPDATE printer_alert_settings SET settings = ${JSON.stringify(settings)}::jsonb
            WHERE org_id = ${orgId}::uuid`);
          await tx.execute(sql`UPDATE alert_delivery_outbox SET state='pending',due_at=now() WHERE org_id=${orgId}::uuid`);
        });
        await runAlertDeliveryOnce();
        const { rows } = await withOrgTx(orgId, tx => tx.execute(sql`
          SELECT state FROM alert_delivery_outbox WHERE org_id = ${orgId}::uuid`));
        expect(rows).toEqual([{ state: "suppressed" }]);
      }
      expect(send).not.toHaveBeenCalled();
    } finally { send.mockRestore(); vi.unstubAllEnvs(); }
  });

  it("removes delivery access with workspace membership", async () => {
    await db.delete(memberships).where(eq(memberships.userId, userId));
    const response = await app.request("/api/v1/alert-delivery", { headers: {
      "Remote-Email": `${userId}@example.test`, "X-Enmesh-Org-Id": orgId,
    } });
    expect(response.status).toBe(403);
  });
});
