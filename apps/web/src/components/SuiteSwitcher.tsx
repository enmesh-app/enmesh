import { Badge } from "@enmesh/ui";
import { ArrowUpRight } from "lucide-react";
import { studioOrigin } from "./guide/studio-transfer.js";

export function SuiteSwitcher({ studio }: { studio?: string }) {
  const origin = studioOrigin(studio);
  return (
    <div className="flex items-center gap-1.5" translate="no">
      <img src="/favicon.svg" alt="" width={22} height={22} className="size-5.5 rounded-md" />
      <span className="text-sm font-semibold tracking-tight">Enmesh</span>
      {origin && origin !== window.location.origin ? (
        <nav aria-label="Enmesh Suite" className="flex items-stretch rounded-lg border border-border bg-background/70 p-0.5 text-xs font-medium">
          <span aria-current="page" className="grid place-items-center rounded-md bg-primary/15 px-1.5 text-teal-800 dark:text-teal-300">
            Hub
          </span>
          <a href={origin} target="_blank" rel="noopener noreferrer" aria-label="Open Enmesh Studio in a new tab"
            className="flex min-h-7 items-center gap-0.5 rounded-md px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-9">
            Studio <ArrowUpRight className="size-3" aria-hidden="true" />
          </a>
        </nav>
      ) : <Badge tone="accent" className="text-[10px]">Hub</Badge>}
    </div>
  );
}
