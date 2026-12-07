import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LICENSE_TAXONOMY, USAGE_RIGHTS_OPTIONS, type BulkFileEdit } from "@enmesh/shared";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@enmesh/ui";
import { api, type CreatorDto } from "../lib/api.js";

export function SmartCollectionForm({
  query,
  onClose,
  onSave,
}: {
  query: string;
  onClose: () => void;
  onSave: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [filter, setFilter] = useState(query);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      api.createCollection({ name: name.trim(), isSmart: true, filterQuery: filter.trim() }),
    onSuccess: async ({ id }) => {
      await client.invalidateQueries({ queryKey: ["collections"] });
      onSave(id);
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Save Smart Collection</DialogTitle>
          <DialogDescription>Files appear here when they match the saved search.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Collection name" htmlFor="collection-name">
            <Input
              id="collection-name"
              required
              maxLength={160}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Search filter" htmlFor="collection-filter">
            <Input
              id="collection-filter"
              maxLength={1000}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </Field>
          {save.error && (
            <p role="alert" className="text-destructive">
              {save.error.message}
            </p>
          )}
          <Button type="submit" disabled={!name.trim() || save.isPending}>
            Save collection
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function BulkFileEditor({
  ids,
  creators,
  onClose,
  onSave,
}: {
  ids: string[];
  creators: CreatorDto[];
  onClose: () => void;
  onSave: () => void;
}) {
  const [changes, setChanges] = useState<Omit<BulkFileEdit, "fileIds">>({});
  const [add, setAdd] = useState("");
  const [remove, setRemove] = useState("");
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: api.editFiles,
    onSuccess: async () => {
      await Promise.all(
        ["files", "file-detail", "tags"].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
      onSave();
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    const tags = (text: string) =>
      text
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean);
    save.mutate({
      ...changes,
      fileIds: ids,
      addTags: add.trim() ? tags(add) : undefined,
      removeTags: remove.trim() ? tags(remove) : undefined,
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit {ids.length} selected files</DialogTitle>
          <DialogDescription>Choose which fields to update across the selection.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={submit}>
          <Field label="Add tags" htmlFor="bulk-add">
            <Input
              id="bulk-add"
              placeholder="Separate tags with commas"
              value={add}
              onChange={(e) => setAdd(e.target.value)}
            />
          </Field>
          <Field label="Remove tags" htmlFor="bulk-remove">
            <Input
              id="bulk-remove"
              placeholder="Separate tags with commas"
              value={remove}
              onChange={(e) => setRemove(e.target.value)}
            />
          </Field>
          <Field label="Creator" htmlFor="bulk-creator">
            <Select
              value={changes.creatorId === undefined ? "keep" : (changes.creatorId ?? "clear")}
              onValueChange={(value) =>
                setChanges((current) => ({
                  ...current,
                  creatorId: value === "keep" ? undefined : value === "clear" ? null : value,
                }))
              }
            >
              <SelectTrigger id="bulk-creator">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="keep">Keep current</SelectItem>
                <SelectItem value="clear">Clear file creator</SelectItem>
                {creators.map((creator) => (
                  <SelectItem key={creator.id} value={creator.id}>
                    {creator.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Usage rights" htmlFor="bulk-rights">
            <Select
              value={changes.usageRights ?? "keep"}
              onValueChange={(value) =>
                setChanges((current) => ({
                  ...current,
                  usageRights: USAGE_RIGHTS_OPTIONS.find((option) => option.value === value)?.value,
                }))
              }
            >
              <SelectTrigger id="bulk-rights">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="keep">Keep current</SelectItem>
                {USAGE_RIGHTS_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <label className="flex gap-2 items-center text-sm">
            <input
              type="checkbox"
              checked={changes.rightsHolder !== undefined}
              onChange={(e) =>
                setChanges((current) => ({
                  ...current,
                  rightsHolder: e.target.checked ? "" : undefined,
                }))
              }
            />
            Update rights holder
          </label>
          {changes.rightsHolder !== undefined && (
            <Input
              aria-label="Rights holder"
              placeholder="Leave blank to clear"
              maxLength={200}
              value={changes.rightsHolder ?? ""}
              onChange={(e) => setChanges((current) => ({ ...current, rightsHolder: e.target.value }))}
            />
          )}
          <Field label="License" htmlFor="bulk-license">
            <Select
              value={changes.licenseSpdx ?? "keep"}
              onValueChange={(value) =>
                setChanges((current) => ({
                  ...current,
                  licenseSpdx: value === "keep" ? undefined : value,
                }))
              }
            >
              <SelectTrigger id="bulk-license">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="keep">Keep current</SelectItem>
                {LICENSE_TAXONOMY.map((license) => (
                  <SelectItem key={license.spdx} value={license.spdx}>
                    {license.spdx}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {save.error && (
            <p role="alert" className="text-destructive">
              {save.error.message}
            </p>
          )}
          <Button
            type="submit"
            disabled={
              save.isPending ||
              (!add.trim() &&
                !remove.trim() &&
                Object.values(changes).every((value) => value === undefined))
            }
          >
            Apply changes
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
