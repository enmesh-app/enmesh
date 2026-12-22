import { sql } from "drizzle-orm";
import { db, withOrgTx } from "../db/index.js";

type Rule = { id: string; name: string; kind: "bed-cooled" | "low-stock"; group_name: string | null; threshold: string };
type Sample = { adapter: string | null; disconnected: boolean; id: string; name: string; mode: string | null; group_name: string | null; paused: boolean; value: number | null;
  key: string | null; sample_at: Date | null; state: string | null };

type Tx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
const bedReadingMaxAge = 120_000;

function currentBedReading(item: Sample, now: number) {
  return item.sample_at !== null && now - new Date(item.sample_at).getTime() <= bedReadingMaxAge &&
    ["ready", "idle", "complete", "printing", "busy"].includes(item.state ?? "");
}

export async function getRuleTargets(tx: Tx, orgId: string, kind: Rule["kind"]) {
  return kind === "bed-cooled" ? (await tx.execute<Sample>(sql`
    SELECT p.id,p.name,p.kind AS adapter,p.workshop->>'mode' AS mode,p.workshop->>'group' AS group_name,
      p.service_paused AS paused,p.disconnected,
      CASE WHEN (o.status->>'bedC') ~ '^[0-9]+(\\.[0-9]+)?$' THEN (o.status->>'bedC')::float8 END AS value,
      o.polled_at::text AS key,o.polled_at AS sample_at,o.status->>'state' AS state
    FROM workspace_printers p LEFT JOIN printer_observations o ON o.org_id=p.org_id AND o.printer_id=p.id
    WHERE p.org_id=${orgId}::uuid AND p.kind NOT IN ('spoolman','filaman')`)).rows
    : (await tx.execute<Sample>(sql`
    SELECT id,NULL::text AS adapter,coalesce(brand||' ', '')||material||' '||color_name AS name,
      NULL::text AS mode,NULL::text AS group_name,false AS paused,spoolman_missing AS disconnected,remaining_grams AS value,
      stock_version::text AS key,created_at AS sample_at,NULL::text AS state
    FROM filaments WHERE org_id=${orgId}::uuid AND kind='spool'`)).rows;
}

// A preview simulates the crossing, even for machines with no readings yet.
// Both paths use the same group membership and availability checks.
export function exclusion(rule: Pick<Rule, "kind" | "group_name">, row: Sample) {
  if (row.disconnected) return "Disconnected";
  if (row.paused) return "Service paused";
  if (row.mode === "repair") return "Under repair";
  if (row.mode === "off") return "Turned off";
  if (row.mode === "stored") return "Stored";
  if (rule.kind === "bed-cooled" && row.adapter === "octoprint") return "No bed temperature in job status";
  if (rule.kind === "low-stock" && row.value === null) return "Stock unknown";
  if (rule.group_name !== null && row.group_name !== rule.group_name) return "Outside this group";
  return null;
}

export async function runWorkshopRulesOnce(onlyOrgId?: string): Promise<number> {
  const ids = onlyOrgId ? [onlyOrgId] : (await db.execute<{ id: string }>(sql`SELECT id FROM organizations`)).rows.map(r => r.id);
  let created = 0;
  for (const orgId of ids) {
    created += await withOrgTx(orgId, async tx => {
      // Serializing on this row orders committed result cursors for subscriptions.
      const settings = (await tx.execute<{ enabled: boolean }>(sql`
        SELECT enabled FROM workshop_rule_settings WHERE org_id = ${orgId}::uuid FOR UPDATE`)).rows[0];
      if (!settings?.enabled) return 0;
      const rules = (await tx.execute<Rule>(sql`
        SELECT id,name,kind,group_name,threshold FROM workshop_rules WHERE org_id=${orgId}::uuid AND enabled`)).rows;
      let count = 0;
      for (const rule of rules) {
        const history = (await tx.execute<{ target_id: string; value: string; source_key: string; sample_at: Date }>(sql`
          SELECT target_id,value,source_key,sample_at FROM workshop_rule_samples
          WHERE org_id=${orgId}::uuid AND rule_id=${rule.id}::uuid`)).rows;
        const prior = new Map(history.map(row => [row.target_id, row]));
        const samples = await getRuleTargets(tx, orgId, rule.kind);
        const now = Date.now();
        const eligible = samples.filter(item => !exclusion(rule, item) &&
          (rule.kind !== "bed-cooled" || currentBedReading(item, now)));
        // Leaving a group or losing contact discards the previous temperature.
        const ids = new Set(eligible.map(item => item.id));
        const removed = [...prior.keys()].filter(id => !ids.has(id));
        if (removed.length) await tx.execute(sql`DELETE FROM workshop_rule_samples
          WHERE org_id=${orgId}::uuid AND rule_id=${rule.id}::uuid
          AND target_id IN (${sql.join(removed.map(id => sql`${id}::uuid`), sql`,`)})`);
        for (const item of eligible) {
          const threshold = Number(rule.threshold);
          if (item.value === null || item.key === null) continue;
          const previous = prior.get(item.id);
          if (previous?.source_key === item.key) continue;
          const bed = rule.kind === "bed-cooled";
          // An outage of Hub itself can leave a hot sample with no intervening offline poll.
          const gap = bed && item.sample_at && previous
            ? new Date(item.sample_at).getTime() - new Date(previous.sample_at).getTime() : null;
          if (gap !== null && gap <= 0) continue;
          const wasAbove = previous && (gap === null || gap <= bedReadingMaxAge) && Number(previous.value) > threshold;
          // A cool bed while printing is not ready. Keep the reminder armed while polls continue.
          const waiting = bed && wasAbove && item.value <= threshold &&
            !["ready", "idle", "complete"].includes(item.state ?? "");
          const value = waiting ? previous.value : item.value;
          const crossed = wasAbove && item.value <= threshold && !waiting;
          await tx.execute(sql`
            INSERT INTO workshop_rule_samples(org_id,rule_id,target_id,value,source_key,sample_at)
            VALUES (${orgId}::uuid,${rule.id}::uuid,${item.id}::uuid,${value},${item.key},
              ${rule.kind === "bed-cooled" ? item.sample_at : new Date()}::timestamptz)
            ON CONFLICT (org_id,rule_id,target_id) DO UPDATE SET value=excluded.value,
              source_key=excluded.source_key,sample_at=excluded.sample_at`);
          if (crossed) {
            const result = await tx.execute(sql`
              INSERT INTO workshop_rule_results(org_id,rule_id,kind,target_id,target_name,name,sample_at,source_key)
              VALUES (${orgId}::uuid,${rule.id}::uuid,${rule.kind},${item.id}::uuid,${item.name},${rule.name},
                ${rule.kind === "bed-cooled" ? item.sample_at : new Date()}::timestamptz,${item.key})
              ON CONFLICT (org_id,rule_id,target_id,source_key) DO NOTHING RETURNING seq`);
            count += result.rows.length;
          }
        }
      }
      return count;
    });
  }
  return created;
}
