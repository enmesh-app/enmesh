import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getUsageRightsOption, is3DViewableFormat, type ResolveDuplicate } from "@enmesh/shared";
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@enmesh/ui";
import { api, type DuplicateGroup, type DuplicateMember } from "../lib/api.js";
import { LinkedCameras, ThreeViewer } from "./ThreeViewer.js";

const reasons = [
  "",
  "Identical files",
  "Identical archive members",
  "Matching archive contents",
  "Matching mesh geometry",
  "Similar shapes",
  "Overlapping assembly parts",
  "Similar folders or packs",
];

function ComparisonPane({
  member,
  members,
  onSelect,
  label,
  cameras,
  orgId,
  children,
}: {
  member: DuplicateMember;
  members: DuplicateMember[];
  onSelect: (id: string) => void;
  label: string;
  cameras: LinkedCameras;
  orgId: string;
  children?: React.ReactNode;
}) {
  const meta = member.extractedMetaJson;
  const native = !member.nasSeenIn && is3DViewableFormat(member.format);
  const dims = member.dimensionsMm;
  return (
    <section className="min-w-0 flex flex-col gap-3">
      <label className="grid gap-1 text-xs text-muted-foreground">
        {label}
        <Select value={member.fileEntryId} onValueChange={onSelect}>
          <SelectTrigger aria-label={label} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {members.map((m) => (
              <SelectItem key={m.fileEntryId} value={m.fileEntryId}>
                {m.filename}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      {native || meta.webDerivativeKey ? (
        <ThreeViewer
          linkedCameras={cameras}
          thumbnailUrl={member.thumbnailKey ? api.fileThumbnailUrl(member.fileEntryId) : undefined}
          orgId={orgId}
          className="h-[340px]"
          assemblyParts={meta.assemblyParts}
          url={
            native ? api.fileDownloadUrl(member.fileEntryId) : api.fileDerivativeUrl(member.fileEntryId)
          }
          format={native ? member.format : "glb"}
        />
      ) : (
        <div className="h-[340px] shrink-0 rounded-xl border border-border grid place-items-center text-muted-foreground">
          {member.thumbnailKey ? (
            <img
              src={api.fileThumbnailUrl(member.fileEntryId)}
              alt={member.filename}
              className="max-h-full max-w-full"
            />
          ) : (
            "No 3D preview available"
          )}
        </div>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs [&_dt]:text-muted-foreground [&_dd]:break-words [&_dd]:min-w-0">
        <dt>Source</dt>
        <dd>
          {member.sourceName} · {member.sourceKind === "local_ro" ? "Read-only" : "Writable"}
        </dd>
        <dt>Path</dt>
        <dd>
          {member.relativePath}
          {member.innerPath && ` / ${member.innerPath}`}
        </dd>
        <dt>Format</dt>
        <dd>{member.format.toUpperCase()}</dd>
        <dt>Triangles</dt>
        <dd>{meta.triangleCount?.toLocaleString() ?? "Unknown"}</dd>
        <dt>Dimensions</dt>
        <dd>{dims ? `${dims.x} × ${dims.y} × ${dims.z} mm` : "Unknown"}</dd>
        <dt>Usage rights</dt>
        <dd>{getUsageRightsOption(member.usageRights).label}</dd>
        <dt>Rights holder</dt>
        <dd>{member.rightsHolder || "Unknown"}</dd>
        <dt>License</dt>
        <dd>{member.licenseSpdx}</dd>
      </dl>
      {children}
    </section>
  );
}

function GroupReview({
  group,
  orgId,
  disabled,
  thumbnailMatching,
  resolve,
}: {
  group: DuplicateGroup;
  orgId: string;
  disabled: boolean;
  thumbnailMatching: boolean;
  resolve: (action: ResolveDuplicate) => void;
}) {
  const [leftId, setLeft] = useState(group.items[0]!.fileEntryId);
  const [rightId, setRight] = useState(group.items[1]!.fileEntryId);
  const [name, setName] = useState("");
  const [merging, setMerging] = useState(false);
  const left = group.items.find((m) => m.fileEntryId === leftId) ?? group.items[0]!;
  const right =
    group.items.find((m) => m.fileEntryId === rightId && m !== left) ??
    group.items.find((m) => m !== left)!;
  const cameras = useMemo(() => new LinkedCameras(), [group.id]);
  const memberIds = group.items.map((m) => m.fileEntryId);
  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-semibold">{reasons[group.matchStage]}</h2>
        <p className="text-sm text-muted-foreground">
          {memberIds.length} files · {Math.round(group.confidence * 100)}% confidence
        </p>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <ComparisonPane
          member={left}
          members={group.items}
          label="Compare file"
          orgId={orgId}
          cameras={cameras}
          onSelect={(id) => {
            if (id === right.fileEntryId) setRight(left.fileEntryId);
            setLeft(id);
          }}
        />
        <ComparisonPane
          member={right}
          members={group.items}
          label="Review file"
          orgId={orgId}
          cameras={cameras}
          onSelect={(id) => {
            if (id === left.fileEntryId) setLeft(right.fileEntryId);
            setRight(id);
          }}
        >
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={disabled}
              variant="secondary"
              onClick={() => resolve({ action: "hide", fileId: right.fileEntryId })}
            >
              Virtual Hide
            </Button>
            <Button
              disabled={
                disabled ||
                right.sourceKind === "local_ro" ||
                Boolean(right.parentArchiveId || right.innerPath)
              }
              variant="secondary"
              onClick={() => resolve({ action: "trash", fileId: right.fileEntryId })}
            >
              Move to Trash
            </Button>
          </div>
          {(right.sourceKind === "local_ro" || right.parentArchiveId) && (
            <p className="text-xs text-muted-foreground">
              Use Virtual Hide for read-only files and archive members.
            </p>
          )}
        </ComparisonPane>
      </div>
      {thumbnailMatching && (group.matchStage === 4 || group.matchStage === 5) && left.thumbnailKey && right.thumbnailKey && (
        <ThumbnailMatchPanel
          key={`${group.id}:${left.fileEntryId}:${right.fileEntryId}`}
          groupId={group.id}
          left={left}
          right={right}
          disabled={disabled}
        />
      )}
      <div className="border-t border-border pt-4 space-y-2">
        <p className="text-sm">Resolve all {memberIds.length} files in this group</p>
        <div className="flex gap-2 flex-wrap">
          <Button
            disabled={disabled}
            variant="secondary"
            onClick={() => resolve({ action: "keep_both", memberIds })}
          >
            {memberIds.length === 2 ? "Keep Both" : "Keep All"}
          </Button>
          <Button disabled={disabled} onClick={() => setMerging(!merging)}>
            Merge into Model Set
          </Button>
        </div>
        {merging && (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              resolve({ action: "merge", memberIds, name });
            }}
          >
            <Input
              aria-label="Model Set name"
              placeholder="Model Set name"
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" disabled={disabled || !name.trim()}>
              Create set
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}

function ThumbnailMatchPanel({ groupId, left, right, disabled }: {
  groupId: string;
  left: DuplicateMember;
  right: DuplicateMember;
  disabled: boolean;
}) {
  const assess = useMutation({
    mutationFn: () => api.matchDuplicateThumbnails(groupId, [left.fileEntryId, right.fileEntryId]),
  });
  const report = assess.data?.pair[0] === left.fileEntryId && assess.data.pair[1] === right.fileEntryId
    ? assess.data
    : undefined;
  const labels = {
    separate: "Likely separate models",
    manual_review: "Review this pair by hand",
    possible_match: "Possible match",
  };
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  return (
    <section aria-label="Thumbnail matching" className="border-t border-border pt-4 space-y-2">
      <Button variant="secondary" size="sm" disabled={disabled || assess.isPending} onClick={() => assess.mutate()}>
        {assess.isPending ? "Comparing thumbnails…" : "Compare thumbnails"}
      </Button>
      <p className="text-xs text-muted-foreground">
        Hub sends these two previews and their geometry match details to TypeSafe. You decide what to do with the files.
      </p>
      {assess.error && <p role="status" className="text-sm text-muted-foreground">{assess.error.message}</p>}
      {report?.status === "unavailable" && (
        <p role="status" className="text-sm text-muted-foreground">
          {report.reason === "preview_unavailable"
            ? "A rendered preview is unavailable. You can still review this pair by hand."
            : "The decision model is unavailable. You can still review this pair by hand."}
        </p>
      )}
      {report?.status === "matched" && (
        <div role="status" className="space-y-1 text-sm">
          <p>{labels[report.recommendation]} · {percent(report.confidence)} model confidence</p>
          <p className="break-words text-xs text-muted-foreground">{left.filename} and {right.filename}</p>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <li>Same base model {percent(report.sameBaseModel)}</li>
            <li>Support variant {percent(report.supportVariant)}</li>
            <li>Visible design difference {percent(report.designDifference)}</li>
          </ul>
        </div>
      )}
    </section>
  );
}

export function DuplicateReview({
  orgId,
  canWrite,
  onBack,
}: {
  orgId: string;
  canWrite: boolean;
  onBack: () => void;
}) {
  const client = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [trash, setTrash] = useState(false);
  const query = useQuery({
    queryKey: ["duplicate-review", orgId, offset],
    queryFn: () => api.duplicateReview(offset),
    enabled: !trash,
  });
  const recovery = useQuery({
    queryKey: ["duplicate-trash", orgId],
    queryFn: api.listDuplicateTrash,
    enabled: trash,
  });
  const work = useMutation({
    mutationFn: (request: () => Promise<unknown>) => request(),
    onSettled: () =>
      Promise.all(
        ["duplicate-review", "duplicate-trash", "files", "file-detail", "model-sets"].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  });
  const total = query.data?.total ?? 0;
  useEffect(() => {
    if (query.data && offset >= total) setOffset(Math.max(0, total - 1));
  }, [total, offset, query.data]);
  const group = query.data?.items[0];
  const disabled = !canWrite || work.isPending;
  const active = trash ? recovery : query;
  return (
    <main className="flex-1 min-h-0 min-w-0 overflow-y-auto p-4 md:p-6 space-y-5">
      <header className="flex flex-wrap justify-between gap-3 items-center">
        <div>
          <button className="md:hidden text-sm text-primary" onClick={onBack}>
            Back to catalog
          </button>
          <h1 className="text-xl font-semibold">{trash ? "Recoverable Trash" : "Duplicate Review"}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={work.isPending}
            onClick={() => {
              work.reset();
              setTrash(!trash);
            }}
          >
            {trash ? "Review queue" : "Trash"}
          </Button>
          {!trash && (
            <Button disabled={disabled} onClick={() => work.mutate(api.scanDuplicates)}>
              Scan for duplicates
            </Button>
          )}
        </div>
      </header>
      {(active.error || work.error) && (
        <p role="alert" className="text-destructive">
          {(active.error ?? work.error)?.message}
        </p>
      )}
      {active.isLoading && <p role="status">Loading…</p>}
      {trash ? (
        <>
          {recovery.data?.items.length === 0 && <p>Trash is empty.</p>}
          {recovery.data?.items.map((item) => (
            <div
              className="flex items-center justify-between gap-3 border-b border-border py-2"
              key={item.fileId}
            >
              <span className="min-w-0 break-all">{item.path}</span>
              <Button
                disabled={disabled}
                variant="secondary"
                onClick={() =>
                  work.mutate(() =>
                    api.recoverDuplicate(item.fileId, item.state === "trashed" ? "restore" : "retry"),
                  )
                }
              >
                {item.state === "trashed" ? "Restore" : "Retry move"}
              </Button>
            </div>
          ))}
        </>
      ) : (
        <>
          {total > 0 && (
            <nav
              aria-label="Duplicate groups"
              className="flex items-center gap-3 text-sm text-muted-foreground"
            >
              <Button
                variant="secondary"
                size="sm"
                disabled={!offset || work.isPending}
                onClick={() => setOffset(offset - 1)}
              >
                Previous
              </Button>
              Group {offset + 1} of {total}
              <Button
                variant="secondary"
                size="sm"
                disabled={offset + 1 >= total || work.isPending}
                onClick={() => setOffset(offset + 1)}
              >
                Next
              </Button>
            </nav>
          )}
          {group && group.items.length >= 2 && (
            <GroupReview
              key={group.id}
              group={group}
              orgId={orgId}
              disabled={disabled}
              thumbnailMatching={canWrite && query.data?.thumbnailMatching === true}
              resolve={(action) => work.mutate(() => api.resolveDuplicate(group.id, action))}
            />
          )}
          {query.data && !total && <p>No duplicate groups to review.</p>}
        </>
      )}
    </main>
  );
}
