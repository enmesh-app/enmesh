import { fileLabel, type BuildPlan } from "./build-guide.js";
import { currentSources, type Evidence, type GuideData, type SourceRecord } from "./guide-source.js";

export type Change = {
  key: string; before?: Evidence; after?: Evidence; version: number; action?: "accept" | "skip";
};
const identity = (entry: Evidence) => entry.section + ":" + entry.item.id;
// Browser extraction, schema validation and JSONB can return fields in different orders.
const content = (entry: Evidence) => JSON.stringify(entry.item, (_, v) =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v);
const same = (a: Evidence, b: Evidence) => content(a) === content(b);
const rows = (records: SourceRecord[]) => currentSources(records).flatMap(s => s.entries);
const byId = (records: SourceRecord[]) => new Map(rows(records).map(entry => [identity(entry), entry]));

// Compare consecutive source states. Replaying decisions never edits a previous capture.
export function reviewSources(data: GuideData, plan: BuildPlan) {
  const initial = data.records.filter(r => r.version <= plan.baseline);
  const chosen = byId(initial);
  const order = [...chosen.keys()];
  const source = new Map(chosen);
  const history: Change[] = [];
  const latest = new Map<string, Change>();
  const decisions = new Map((plan.reviews ?? []).map(r => [r.key, r.action]));
  const coverage = new Map(initial.map(r => [r.source.section, r]));
  for (const record of data.records) {
    const { version, source: page } = record;
    if (version <= plan.baseline) continue;
    coverage.set(page.section, record);
    const next = byId([record]);
    const incoming = [...next.keys()];
    const ids = new Set(incoming);
    if (page.coverage === "complete" || page.coverage === "empty") {
      for (const [id, entry] of source) if (entry.section === page.section) ids.add(id);
    }
    for (const id of ids) {
      const previous = source.get(id);
      const after = next.get(id);
      if (after) source.set(id, after);
      else source.delete(id);
      if (previous && after && same(previous, after)) continue;
      const before = chosen.get(id);
      const key = version + ":" + id;
      const action = decisions.get(key);
      const change = { before, after, version, key, action };
      if (action) history.push(change);
      latest.delete(id);
      if (action === "accept") {
        if (!after) {
          chosen.delete(id);
          const position = order.indexOf(id);
          if (position >= 0) order.splice(position, 1);
        } else {
          if (!chosen.has(id)) {
            const anchor = incoming.slice(incoming.indexOf(id) + 1).find(key => chosen.has(key));
            order.splice(anchor ? order.indexOf(anchor) : order.length, 0, id);
          }
          chosen.set(id, after);
        }
      } else if (!action && (before || after) && !(before && after && same(before, after))) {
        latest.set(id, change);
      }
    }
  }
  // Keep reading order independent of capture dates. Each entry retains
  // its own citation, even between two headings from an earlier visit.
  const records: SourceRecord[] = [];
  const visits = new Map(data.records.map(r => [r.version, r]));
  for (const id of order) {
    const entry = chosen.get(id)!;
    const visit = visits.get(entry.version)!;
    records.push({ ...visit, retained: true,
      source: { ...visit.source, items: [entry.item] } as SourceRecord["source"] });
  }
  for (const r of coverage.values()) {
    records.push({ ...r, retained: true, source: { ...r.source, items: [] } });
  }
  return { current: { ...data, records }, changes: [...latest.values()], history, coverage };
}

// A rule can still cite an earlier version of the same source item.
export function impact(plan: BuildPlan, change: Change, available: GuideData["files"] = []) {
  const refs = [change.before, change.after].filter((e): e is Evidence => !!e);
  const links = new Set(refs.map(identity));
  const cited = (key?: string) => !!key && links.has(key.replace(/^\d+:/, ""));
  const names = plan.matches.filter(m => cited(m.evidence)).map(m => m.part);
  const files = refs.filter(e => e.item.kind === "file").map(e => e.item.text);
  const parts = files.map(file => fileLabel(file).part);
  const fileIds = new Set(available.filter(file => files.includes(file.filename)).map(file => file.id));
  const rows = [...plan.decisions, ...plan.requirements];
  const ids = new Set<string>();
  const dependents = new Map<string, Set<string>>();
  function depends(id: string, on: string) {
    const children = dependents.get(on) ?? new Set<string>();
    children.add(id);
    dependents.set(on, children);
  }
  for (const row of rows) {
    if (cited(row.evidence) || names.includes(row.name) || parts.includes(row.name) ||
        ("fileId" in row && row.fileId && fileIds.has(row.fileId))) ids.add(row.id);
    for (const rule of row.when) depends(row.id, rule.question);
    if ("prerequisites" in row) {
      for (const id of row.prerequisites) depends(row.id, id);
      for (const rule of row.amounts) depends(row.id, rule.when.question);
      for (const id of row.excludes) { depends(row.id, id); depends(id, row.id); }
    }
  }
  // Set iteration includes newly reached nodes and visits cycles only once.
  for (const id of ids) for (const next of dependents.get(id) ?? []) ids.add(next);
  const related = rows.filter(r => ids.has(r.id));
  for (const r of related) if ("fileId" in r && r.fileId) fileIds.add(r.fileId);
  const measurements = (plan.measurements ?? []).filter(m => cited(m.evidence) ||
    [m.first.fileId, m.second.fileId].some(id => id && fileIds.has(id)));
  return { part: names[0] ?? parts[0], related, measurements };
}
