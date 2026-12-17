import type { ModelSetDto } from "../lib/api.js";

export function modelSetLink(id: string, orgId: string) {
  return `/models/${encodeURIComponent(id)}?org_id=${encodeURIComponent(orgId)}`;
}

function safeSourceUrl(value: string | null): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || !/^https?:$/.test(url.protocol)) return null;
    return url;
  } catch {
    return null;
  }
}

export function ModelSetSources({ modelSet, orgId }: { modelSet: ModelSetDto; orgId: string }) {
  const sourceUrl = safeSourceUrl(modelSet.sourceUrl);
  const isPatreon = sourceUrl && /^(?:www\.)?patreon\.com$/.test(sourceUrl.hostname);
  const linked = modelSet.linkedModelSet;
  const bonuses = modelSet.linkedPatreonBonuses ?? [];

  if (!sourceUrl && !linked && bonuses.length === 0 && !modelSet.patreonPostDate) return null;

  return <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground space-y-1.5">
    {sourceUrl && <p>
      <span className="font-medium text-foreground">{isPatreon ? "Patreon post" : "Source"}</span>
      {modelSet.patreonPostDate && <span> · {modelSet.patreonPostDate}</span>}
      <span> · </span><a className="text-primary underline underline-offset-2 hover:text-foreground"
        href={sourceUrl.href} target="_blank" rel="noopener noreferrer">Open source</a>
    </p>}
    {!sourceUrl && modelSet.patreonPostDate && <p>Post date · {modelSet.patreonPostDate}</p>}
    {linked && <p>Linked release · <a className="text-primary underline underline-offset-2 hover:text-foreground"
      href={modelSetLink(linked.id, orgId)}>{linked.name}</a></p>}
    {bonuses.length > 0 && <p>Patreon bonuses · {bonuses.map((bonus, index) => <span key={bonus.id}>
      {index > 0 && ", "}<a className="text-primary underline underline-offset-2 hover:text-foreground"
        href={modelSetLink(bonus.id, orgId)}>{bonus.name}</a>
    </span>)}</p>}
    <p>License · <span className="text-foreground">{modelSet.licenseSpdx}</span></p>
  </div>;
}
