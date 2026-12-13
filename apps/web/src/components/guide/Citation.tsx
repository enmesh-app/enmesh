import type { Evidence } from "@enmesh/shared";

export function Citation({ entry }: { entry: Evidence }) {
  const { item, capturedAt, url, section } = entry;
  return (
    <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
      <a className="text-primary underline" href={item.url ?? url} target="_blank" rel="noreferrer">
        {section === "replies" ? item.url ? "Designer reply" : "Designer reply (thread)" :
          section === "files" ? "Source listing" : "Designer description"}
      </a>
      {item.date && <span>{item.date}</span>}
      <span>Saved {new Date(capturedAt).toLocaleDateString()}</span>
    </div>
  );
}
