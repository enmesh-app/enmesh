import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  LICENSE_TAXONOMY,
  USAGE_RIGHTS_OPTIONS,
  findLicenseDefinition,
  type UsageRightsStatus,
} from "@enmesh/shared";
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
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@enmesh/ui";
import { api } from "../lib/api.js";

interface Props {
  open: boolean;
  selectedFileIds: string[];
  defaultLicenseSpdx?: string;
  onClose: () => void;
  onCreated: () => void;
}

export function ModelSetModal({
  open,
  selectedFileIds,
  defaultLicenseSpdx = "UNKNOWN",
  onClose,
  onCreated,
}: Props) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [licenseSpdx, setLicenseSpdx] = useState(defaultLicenseSpdx);
  const [usageRights, setUsageRights] = useState<UsageRightsStatus>(
    findLicenseDefinition(defaultLicenseSpdx)?.defaultUsageRights ?? "unverified",
  );
  const [rightsHolder, setRightsHolder] = useState("");
  const [tagsRaw, setTagsRaw] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      api.createModelSet({
        name,
        description: description || undefined,
        sourceUrl: sourceUrl || undefined,
        licenseSpdx,
        usageRights,
        rightsHolder: rightsHolder.trim() || null,
        attributionRequired: licenseSpdx.includes("BY"),
        fileEntryIds: selectedFileIds,
        tags: tagsRaw
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      }),
    onSuccess: () => {
      setName("");
      setDescription("");
      setSourceUrl("");
      setRightsHolder("");
      setTagsRaw("");
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["model-sets"] });
      void queryClient.invalidateQueries({ queryKey: ["tags"] });
      onCreated();
    },
    onError: (err) => setError((err as Error).message),
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Create Virtual Model Set</DialogTitle>
          <DialogDescription>
            Group{" "}
            {selectedFileIds.length > 0
              ? `${selectedFileIds.length} selected files`
              : "related 3D parts, 3MFs, and companion media"}{" "}
            into one unified card without moving files on disk.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="p-5 flex flex-col gap-4">
          <Field label="Model Set name" htmlFor="ms-name">
            <Input
              id="ms-name"
              required
              placeholder="Gridfinity Tool Caddy…"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>

          <Field label="Description" htmlFor="ms-desc">
            <Input
              id="ms-desc"
              placeholder="Optional summary or assembly notes…"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <Field label="Usage rights (this workspace)">
              <Select
                value={usageRights}
                onValueChange={(v) => setUsageRights(v as UsageRightsStatus)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {USAGE_RIGHTS_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field label="Rights holder / licensor" htmlFor="ms-holder">
              <Input
                id="ms-holder"
                placeholder="Self, Creator, or Client…"
                value={rightsHolder}
                onChange={(e) => setRightsHolder(e.target.value)}
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <Field label="License terms">
              <Select
                value={licenseSpdx}
                onValueChange={(spdx) => {
                  setLicenseSpdx(spdx);
                  const def = findLicenseDefinition(spdx);
                  if (def && usageRights === "unverified") {
                    setUsageRights(def.defaultUsageRights);
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {LICENSE_TAXONOMY.map((lic) => (
                      <SelectItem key={lic.spdx} value={lic.spdx}>
                        {lic.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field label="Source URL" htmlFor="ms-url">
              <Input
                id="ms-url"
                type="url"
                spellCheck={false}
                placeholder="https://www.printables.com/model/…"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
              />
            </Field>
          </div>

          <Field label="Tags" htmlFor="ms-tags" description="Comma-separated labels.">
            <Input
              id="ms-tags"
              placeholder="gridfinity, functional, no-supports…"
              value={tagsRaw}
              onChange={(e) => setTagsRaw(e.target.value)}
            />
          </Field>

          {error && <p className="text-xs text-destructive">{error}</p>}

          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? "Creating…" : "Create Model Set"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
