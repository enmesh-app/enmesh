import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CreatorLink, CreatorPair } from "@enmesh/shared";
import {
  Button, Card, CardContent, CardDescription, CardHeader, CardTitle,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@enmesh/ui";
import { api, type CreatorDto } from "../lib/api.js";

export function CreatorLinks({ creators, links, matchingEnabled }: {
  creators: CreatorDto[];
  links: CreatorLink[];
  matchingEnabled: boolean;
}) {
  const client = useQueryClient();
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const names = new Map(creators.map(creator => [creator.id, creator.name]));
  const pair: CreatorPair = [first, second];
  const valid = names.has(first) && names.has(second) && first !== second;
  const linked = links.some(link => (
    link.firstCreatorId === first && link.secondCreatorId === second ||
    link.firstCreatorId === second && link.secondCreatorId === first
  ));
  const refresh = async () => {
    await Promise.all(["creators", "files"].map(key => client.invalidateQueries({ queryKey: [key] })));
  };
  const compare = useMutation({
    mutationFn: api.compareCreators,
    onSuccess: async result => {
      if (result.status === "assessed" && result.recommendation === "linked") await refresh();
    },
  });
  const toggle = useMutation({
    mutationFn: ({ pair, linked }: { pair: CreatorPair; linked: boolean }) =>
      api.updateCreatorLink(pair, linked),
    onSuccess: async () => {
      compare.reset();
      await refresh();
    },
  });
  const report = compare.data?.pair[0] === first && compare.data.pair[1] === second ? compare.data : undefined;
  const pending = compare.isPending || toggle.isPending;
  const percent = (value: number) => `${Math.round(value * 100)}%`;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Creator links</CardTitle>
        <CardDescription>Link two creator names for catalog search. Each record keeps its own attribution and license terms.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {links.length > 0 && (
          <ul className="space-y-2">
            {links.map(link => (
              <li key={`${link.firstCreatorId}:${link.secondCreatorId}`} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="min-w-0 break-words">{names.get(link.firstCreatorId)} and {names.get(link.secondCreatorId)}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => toggle.mutate({ pair: [link.firstCreatorId, link.secondCreatorId], linked: false })}
                  aria-label={`Unlink ${names.get(link.firstCreatorId)} and ${names.get(link.secondCreatorId)}`}
                >
                  Unlink
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          {([["First creator", first, setFirst], ["Second creator", second, setSecond]] as const).map(([label, value, set]) => (
            <Select key={label} value={value} onValueChange={id => { compare.reset(); set(id); }} disabled={pending}>
              <SelectTrigger aria-label={label}><SelectValue placeholder={label} /></SelectTrigger>
              <SelectContent>
                {creators.map(creator => <SelectItem key={creator.id} value={creator.id}>{creator.name}</SelectItem>)}
              </SelectContent>
            </Select>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={!valid || pending || linked} onClick={() => toggle.mutate({ pair, linked: true })}>
            {linked ? "Linked for search" : "Link creators for search"}
          </Button>
          {matchingEnabled && (
            <Button variant="outline" disabled={!valid || pending || linked} onClick={() => compare.mutate(pair)}>
              {compare.isPending ? "Comparing creators…" : "Compare creators"}
            </Button>
          )}
        </div>
        {matchingEnabled && (
          <p className="text-xs text-muted-foreground">
            Hub sends selected names and platform profiles to TypeSafe. Hub can link records that share a profile.
          </p>
        )}
        {(compare.error || toggle.error) && <p role="alert" className="text-sm text-destructive">{(compare.error ?? toggle.error)?.message}</p>}
        {report?.status === "unavailable" && <p role="status" className="text-sm">The decision model is unavailable. You can still review and link the records.</p>}
        {report?.status === "assessed" && (
          <div role="status" className="space-y-1 text-sm">
            <p>{{
              separate: "The decision model suggests keeping these creators separate.",
              manual_review: "Review the creator records before linking.",
              linked: "Hub linked these creators for search because their profiles match.",
            }[report.recommendation]}</p>
            <p className="text-xs text-muted-foreground">
              Same name {percent(report.sameName)} · Same account {percent(report.sameAccount)} · Same creator {percent(report.sameBrand)}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
