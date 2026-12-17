import { z } from "zod";

// The ID, not the slug or active tab, identifies the project.
export function projectKey(input?: string | null) {
  if (!input) return;
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return;
    if (/^(www\.)?printables\.com$/.test(url.hostname)) {
      const id = url.pathname.match(/^\/(?:[a-z]{2}\/)?model\/(\d+)(?=-|\/|$)/)?.[1];
      if (id) return "printables:" + id;
    }
    if (/^(www\.)?makerworld\.com$/.test(url.hostname)) {
      const id = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-zA-Z]{2})?\/)?models\/(\d+)(?=-|\/|$)/)?.[1];
      if (id) return "makerworld:" + id;
    }
    if (/^(www\.)?patreon\.com$/.test(url.hostname) && !/[?#]/.test(url.href)) {
      const id = url.pathname.match(/^\/(?:cw\/)?(?:[a-z0-9_.-]+\/)?posts\/(?:[^/]+-)?([1-9]\d{0,23})\/?$/i)?.[1];
      if (id) return "patreon:" + id;
    }
  } catch { /* The source can be absent or a local file. */ }
}

const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\0]*$/u);
const safeLink = (value: string, tutorial = false) => {
  try {
    const url = new URL(value);
    const video = tutorial && /^https:\/\/(?:(?:www|m)\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password &&
      (!url.search || video) && !url.hash && url.href === value;
  } catch { return false; }
};
const link = text(2048).refine(value => safeLink(value));
const common = {
  id: text(600),
  text: text(4000),
  date: text(100).optional(),
  url: link.optional(),
};
const block = z.strictObject({
  ...common,
  kind: z.enum(["heading", "paragraph", "bullet", "number", "row"]),
  depth: z.int().min(0).max(20).optional(),
  links: z.array(z.strictObject({ label: text(250), url: text(2048).refine(value => safeLink(value, true)) })).max(16).optional(),
});
const reply = z.strictObject({
  ...common,
  kind: z.literal("reply"),
  reviewContext: z.boolean(),
  question: text(500).optional(),
}).refine(value => !value.question || value.reviewContext);
const file = z.strictObject({
  ...common,
  kind: z.enum(["file", "folder"]),
  folder: text(500).optional(),
  format: text(32).optional(),
});
const profile = z.strictObject({
  ...common, kind: z.literal("profile"),
  authorRole: z.enum(["designer", "contributor", "unknown"]),
  plateCount: z.int().min(1).max(10000).optional(),
  profileId: z.string().regex(/^\d{1,24}$/).optional(),
});
const page = {
  url: link,
  coverage: z.enum(["unavailable", "partial", "empty", "complete"]),
};
export const GuideSourceSchema = z.discriminatedUnion("section", [
  z.strictObject({ ...page, section: z.literal("description"), items: z.array(block).max(1500) }),
  z.strictObject({ ...page, section: z.literal("profiles"), items: z.array(profile).max(500) }),
  z.strictObject({ ...page, section: z.literal("files"), items: z.array(file).max(1500) }),
  z.strictObject({ ...page, section: z.literal("replies"), items: z.array(reply).max(500) }),
]).refine(source => {
  const key = projectKey(source.url);
  if (key?.startsWith("patreon:")) return false;
  if (source.section === "profiles" && !key?.startsWith("makerworld:")) return false;
  return !!key && source.items.every(item => !item.url || projectKey(item.url) === key)
    && new Set(source.items.map(item => item.id)).size === source.items.length
    && (source.coverage === "partial" || (source.coverage === "complete") === !!source.items.length);
});
export const CaptureSourceSchema = z.strictObject({ modelSetId: z.uuid(), source: GuideSourceSchema });
export type GuideSource = z.infer<typeof GuideSourceSchema>;
export type SourceItem = GuideSource["items"][number];
export type SourceRecord = { retained?: boolean; version: number; capturedAt: string; source: GuideSource };
export type GuideFile = { id: string; filename: string; format: string; path: string | null; sha256: string | null };
export type GuideData = { records: SourceRecord[]; files: GuideFile[] };
export type Evidence = { item: SourceItem; version: number; capturedAt: string; url: string; section: GuideSource["section"] };

export function currentSources(records: SourceRecord[]) {
  const sections: GuideSource["section"][] = ["description", "files", "replies"];
  if (records.some(r => r.source.section === "profiles")) sections.push("profiles");
  return sections.map(section => {
    const seen = new Map<string, Evidence>();
    let coverage: GuideSource["coverage"] | undefined;
    for (const { source, version, capturedAt, retained } of records) {
      if (source.section !== section) continue;
      coverage = source.coverage;
      if (!retained && (coverage === "complete" || coverage === "empty")) seen.clear();
      for (const item of source.items) seen.set(item.id, { item, version, capturedAt, url: source.url, section });
    }
    return { section, coverage, entries: [...seen.values()] };
  });
}
