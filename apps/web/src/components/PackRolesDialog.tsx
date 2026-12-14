import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PACK_ROLE_LABELS, PACK_ROLE_PAGE_SIZE, PackRoleSchema, type PackRole, type PackRoleChanges } from "@enmesh/shared";
import {
  Button, Dialog, DialogContent, DialogDescription, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@enmesh/ui";
import { api } from "../lib/api.js";

export function PackRolesDialog({ orgId, id, name, onClose }: {
  orgId: string;
  id: string;
  name: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [draft, setDraft] = useState<PackRoleChanges>([]);
  const query = useQuery({
    queryKey: ["pack-roles", orgId, id, offset],
    queryFn: () => api.packRoles(id, offset),
    refetchOnMount: "always",
  });
  const suggest = useMutation({ mutationFn: () => api.suggestPackRoles(id, offset) });
  const save = useMutation({
    mutationFn: () => api.savePackRoles(id, draft),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["pack-roles", orgId, id] });
      setDraft([]);
      suggest.reset();
    },
    onError: () => void client.invalidateQueries({ queryKey: ["pack-roles", orgId, id] }),
  });
  const proposals = new Map(suggest.data?.members.map(row => [row.id, row]));
  const members = (query.data?.members ?? []).map(row => {
    const proposed = proposals.get(row.id);
    return proposed?.revision === row.revision ? { ...row, suggestion: proposed.suggestion } : row;
  });
  const hints = members.filter(row => row.suggestion && !draft.some(change => change.id === row.id));
  const pending = suggest.isPending || save.isPending;
  const changePage = (next: number) => {
    suggest.reset();
    save.reset();
    setOffset(next);
  };

  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="flex max-h-[90vh] min-w-0 flex-col overflow-y-auto sm:max-w-2xl">
        <DialogTitle>Pack roles</DialogTitle>
        <DialogDescription>{name}</DialogDescription>
        {query.isLoading && <p role="status" className="text-sm">Loading pack members…</p>}
        {query.data?.total === 0 && <p className="text-sm text-muted-foreground">This Model Set has no visible files.</p>}
        {(query.error || suggest.error || save.error) && (
          <p role="alert" className="text-sm text-destructive">{(query.error ?? suggest.error ?? save.error)?.message}</p>
        )}
        {suggest.data?.status === "unavailable" && (
          <p role="status" className="text-sm">The decision model is unavailable. You can still use local suggestions or set roles by hand.</p>
        )}
        {suggest.data?.status === "not_needed" && (
          <p role="status" className="text-sm">No files on this page need a second review.</p>
        )}
        {query.data?.canEdit && members.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={pending || !hints.length} onClick={() => {
              setDraft([...draft, ...hints.flatMap(row => row.suggestion ? [{ id: row.id, revision: row.revision, role: row.suggestion.role }] : [])]);
            }}>Use suggested roles</Button>
            {query.data.modelEnabled && (
              <Button variant="outline" size="sm" disabled={pending} onClick={() => suggest.mutate()}>
                {suggest.isPending ? "Reviewing files…" : "Suggest roles with AI"}
              </Button>
            )}
          </div>
        )}
        {query.data?.modelEnabled && members.length > 0 && (
          <p className="text-xs text-muted-foreground">For AI suggestions, Hub sends file names, relative paths, and up to six previews to TypeSafe.</p>
        )}
        {members.length > 0 && (
          <ul className="min-h-0 overflow-y-auto divide-y divide-border">
            {members.map(row => {
              const changed = draft.find(change => change.id === row.id);
              const selected = changed ? changed.role ?? "part" : row.role || "part";
              const role = PackRoleSchema.safeParse(row.role);
              return (
                <li key={row.id} className="grid min-w-0 gap-1 py-2 sm:grid-cols-[minmax(0,1fr)_170px] sm:items-center">
                  <div className="min-w-0">
                    <p className="break-words text-sm">{row.filename}</p>
                    <p className="break-all text-xs text-muted-foreground">{row.path}</p>
                    {row.suggestion && !changed && (
                      <p className="text-xs text-muted-foreground">
                        {PACK_ROLE_LABELS[row.suggestion.role]} · {row.suggestion.source === "rules" ? "Local rules" : "Decision model"}
                      </p>
                    )}
                  </div>
                  <Select value={selected} disabled={pending || !query.data?.canEdit} onValueChange={value => {
                    const other = draft.filter(change => change.id !== row.id);
                    save.reset();
                    setDraft(value === row.role ? other : [...other, {
                      id: row.id, revision: changed?.revision ?? row.revision, role: value === "part" ? null : value as PackRole,
                    }]);
                  }}>
                    <SelectTrigger aria-label={`Role for ${row.filename}`}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="part">Unclassified</SelectItem>
                      {!role.success && row.role && row.role !== "part" && <SelectItem value={row.role}>{row.role}</SelectItem>}
                      {PackRoleSchema.options.map(value => <SelectItem key={value} value={value}>{PACK_ROLE_LABELS[value]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </li>
              );
            })}
          </ul>
        )}
        {query.data && query.data.total > PACK_ROLE_PAGE_SIZE && (
          <nav className="flex flex-wrap items-center gap-2 text-xs" aria-label="Pack pages">
            <Button variant="outline" size="sm" disabled={pending || !!draft.length || offset === 0} onClick={() => changePage(offset - PACK_ROLE_PAGE_SIZE)}>Previous</Button>
            Page {1 + Math.floor(offset / PACK_ROLE_PAGE_SIZE)} of {Math.ceil(query.data.total / PACK_ROLE_PAGE_SIZE)}
            <Button variant="outline" size="sm" disabled={pending || !!draft.length || offset + PACK_ROLE_PAGE_SIZE >= query.data.total} onClick={() => changePage(offset + PACK_ROLE_PAGE_SIZE)}>Next</Button>
          </nav>
        )}
        {query.data?.canEdit && (
          <div className="flex flex-wrap justify-end gap-2">
            {draft.length > 0 && <Button size="sm" variant="ghost" disabled={pending} onClick={() => { setDraft([]); save.reset(); }}>Discard changes</Button>}
            {save.isSuccess && <p role="status" className="self-center text-xs text-muted-foreground">Roles saved.</p>}
            <Button size="sm" disabled={pending || !draft.length} onClick={() => save.mutate()}>
              {save.isPending ? "Saving roles…" : "Save roles"}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
