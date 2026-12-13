import type { Evidence } from "@enmesh/shared";

export function Citation({ entry }: { entry: Evidence }) {
  const { item, capturedAt, url, section } = entry;
  const profile = item.kind === "profile" ? item : undefined;
  const href = profile?.profileId ? url + "#profileId-" + profile.profileId : item.url ?? url;
  return (
    <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
      <a className="text-primary underline" href={href} target="_blank" rel="noreferrer">
        {profile ? "Print profile · " + (profile.authorRole === "designer" ? "Model designer" :
          profile.authorRole === "contributor" ? "Another maker" : "Author unknown") : section === "replies" ? item.url ? "Designer reply" : "Designer reply (thread)" :
          section === "files" ? "Source listing" : "Designer description"}
      </a>
      {profile?.plateCount && <span>{profile.plateCount} {profile.plateCount === 1 ? "plate" : "plates"}</span>}
      {item.date && <span>{item.date}</span>}
      <span>Saved {new Date(capturedAt).toLocaleDateString()}</span>
    </div>
  );
}
