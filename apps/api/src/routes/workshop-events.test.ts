import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventScope, workshopEventPath, type WorkshopEventKind } from "@enmesh/shared";
import { createApp } from "../app.js";
import { config } from "../config.js";
import { db, memberships, organizations, pool, users, withOrgTx } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import { deliveryCapabilities } from "../jobs/alert-delivery.js";
import { deliverWorkshopEvents } from "../jobs/workshop-events.js";

const owner = randomUUID(), viewer = randomUUID(), org = randomUUID(), other = randomUUID();
const app = createApp(), keys = "/api/v1/api-keys", hooks = workshopEventPath + "/webhooks";
const email = (id: string) => id + "@example.test";
const proxy = config.trustedProxyHeaders, relay = deliveryCapabilities.relay;
const send = vi.fn<typeof fetch>();
function request(path: string, method = "GET", body?: object, key?: string, orgId = org) {
  const headers = new Headers({ "X-Enmesh-Org-Id": orgId, "Content-Type": "application/json" });
  if (key?.startsWith("enm_")) headers.set("Authorization", "Bearer " + key);
  else headers.set("Remote-Email", email(key ?? owner));
  return app.request(path, { method, headers, body: body && JSON.stringify(body) });
}

async function record(kind: WorkshopEventKind, orgId = org) {
  const { rows } = await withOrgTx(orgId, tx => tx.execute<{ id: string }>(sql`
    WITH rule AS (INSERT INTO workshop_rules (org_id,name,kind,threshold)
      VALUES (${orgId},'Private rule name',${kind},30) RETURNING id)
    INSERT INTO workshop_rule_results (org_id,rule_id,kind,target_id,target_name,name,sample_at,source_key)
      SELECT ${orgId},id,${kind},gen_random_uuid(),'Workbench','Private rule name',now(),${randomUUID()} FROM rule
    RETURNING seq::text AS id`));
  return rows[0]!.id;
}

describe.skipIf(process.env.ENMESH_REQUIRE_DB_TESTS !== "1")("workshop connections", () => {
  beforeAll(async () => {
    await runMigrations();
    config.trustedProxyHeaders = true;
    vi.stubGlobal("fetch", send);
    vi.stubEnv("ENMESH_ALERT_RELAY_URL", "https://relay.example.test/events");
    vi.stubEnv("ENMESH_ALERT_RELAY_TOKEN", "test-only");
    deliveryCapabilities.relay = true;
    await db.insert(organizations).values([org, other].map(id => ({ id, slug: id, name: "Workshop" })));
    await db.insert(users).values([owner, viewer].map(id => ({ id, email: email(id), name: "Maker" })));
    await db.insert(memberships).values([{ orgId: org, userId: owner, role: "owner" },
      { orgId: org, userId: viewer, role: "viewer" }]);
    await withOrgTx(org, tx => tx.execute(sql`INSERT INTO workshop_rule_settings(org_id,enabled) VALUES (${org},true)`));
  });
  afterAll(async () => {
    config.trustedProxyHeaders = proxy;
    deliveryCapabilities.relay = relay;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    for (const id of [org, other]) await db.delete(organizations).where(eq(organizations.id, id));
    for (const id of [owner, viewer]) await db.delete(users).where(eq(users.id, id));
    await pool.end();
  });

  it("resumes one feed after an outage and revokes it without losing local work", async () => {
    const scope = eventScope("bed-cooled");
    const create = { name: "Dashboard", scopes: [scope] };
    expect((await request(keys, "POST", create, viewer)).status).toBe(403);
    expect((await request(keys, "POST", { ...create, scopes: [scope, "write"] })).status).toBe(400);
    const issued = await request(keys, "POST", create);
    expect(issued.status).toBe(201);
    const { id, key } = await issued.json() as { id: string; key: string };
    const read = (cursor = "0") => request(workshopEventPath + "?after=" + cursor, "GET", undefined, key);
    const start = await record("bed-cooled");
    await record("low-stock");
    await record("bed-cooled", other);
    const last = await record("bed-cooled");
    const page = await (await read()).json() as { items: { id: string }[]; after: string };
    expect(page.items.map(e => e.id)).toEqual([start,last]);
    expect(Object.keys(page.items[0]!).sort()).toEqual(["createdAt","id","kind","targetId","targetName"]);
    expect(await (await read()).json()).toEqual(page);
    expect(await (await read(start)).json()).toEqual({ items: [page.items[1]], after: last });
    expect(await (await read(page.after)).json()).toEqual({ items: [], after: last });
    expect((await read("9223372036854775808")).status).toBe(400);
    expect((await request(workshopEventPath, "GET", undefined, key, other)).status).toBe(403);
    for (const path of [keys, hooks, "/api/v1/print-queue", "/api/v1/workshop-transfer/export", "/api/v1/workshop-rules"]) {
      expect((await request(path, "GET", undefined, key)).status).toBe(403);
    }
    expect((await request(keys, "POST", create, key)).status).toBe(403);
    expect((await request(keys + "/" + id, "DELETE", undefined, viewer)).ok).toBe(false);
    expect((await request(keys + "/" + id, "DELETE")).ok).toBe(true);
    expect((await read()).status).toBe(401);
    expect((await request("/api/v1/workshop-rules")).ok).toBe(true);
    const counts = await withOrgTx(org, tx => tx.execute(sql`SELECT count(*)::int AS n FROM workshop_rule_results WHERE org_id=${org}`));
    expect(counts.rows[0]?.n).toBe(3);
    expect(send).not.toHaveBeenCalled();
  });

  it("delivers only new matching events and never retries a failed webhook", async () => {
    const setting = { kind: "low-stock", enabled: true };
    expect((await request(hooks, "PUT", setting, viewer)).status).toBe(403);
    expect((await request(hooks, "PUT", { ...setting, url: "https://example.test" })).status).toBe(400);
    expect((await request(hooks, "PUT", setting)).ok).toBe(true);
    await record("bed-cooled");
    const id = await record("low-stock");
    send.mockResolvedValueOnce(new Response("", { status: 503 }));
    await Promise.all([deliverWorkshopEvents(org), deliverWorkshopEvents(org)]);
    await deliverWorkshopEvents(org);
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0]!;
    expect(String(url)).toBe("https://relay.example.test/events");
    expect(init?.redirect).toBe("error");
    expect(JSON.parse(String(init?.body))).toMatchObject({ channel: "webhook", recipient: email(owner),
      title: "Low stock", body: "Workbench", url: expect.stringContaining("tab=workshop"), topic: "workshop",
      orgId: org, event: { id, kind: "low-stock" } });
    expect(String(init?.body)).not.toContain("Private rule name");
    expect(await (await request(hooks)).json()).toMatchObject({ items: [{ delivery: "failed" }] });
    await record("low-stock");
    send.mockResolvedValueOnce(new Response("ok"));
    await deliverWorkshopEvents(org);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await (await request(hooks)).json()).toMatchObject({ items: [{ delivery: "sent" }] });
    await record("low-stock");
    await request("/api/v1/workshop-rules/settings", "PUT", { enabled: false });
    await deliverWorkshopEvents(org);
    await request("/api/v1/workshop-rules/settings", "PUT", { enabled: true });
    await deliverWorkshopEvents(org);
    expect((await request(hooks, "PUT", { ...setting, enabled: false })).ok).toBe(true);
    await record("low-stock");
    await deliverWorkshopEvents(org);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("leaves an active delivery alone and skips a stale claim after a restart", async () => {
    send.mockReset();
    const setting = { kind: "bed-cooled", enabled: true };
    expect((await request(hooks, "PUT", setting)).ok).toBe(true);
    const first = await record("bed-cooled");
    const second = await record("bed-cooled");
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    send.mockImplementationOnce(async () => { await blocked; return new Response("ok"); })
      .mockImplementation(async () => new Response("ok"));
    const running = deliverWorkshopEvents(org);
    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await deliverWorkshopEvents(org);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await running;
    }
    await withOrgTx(org, tx => tx.execute(sql`UPDATE workshop_webhooks SET delivery='attempted',
      attempted_at=now()-interval '11 seconds' WHERE org_id=${org} AND kind='bed-cooled'`));
    const third = await record("bed-cooled");
    await deliverWorkshopEvents(org);
    expect(send.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).event.id))
      .toEqual([first, second, third]);
  });
});
