import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { WORKSPACE_KEY_PROVIDER_NAMES, WorkspaceKeyProviderSchema, type WorkspaceKeyProvider } from "@enmesh/shared";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@enmesh/ui";
import { api } from "../lib/api.js";

const testMessages = {
  valid: "The provider accepted the saved key.",
  rejected: "The provider rejected the request. Review the key and its permissions.",
  unavailable: "The provider is unavailable. Try again later.",
  missing: "Save a key before testing.",
  unreadable: "The server could not read the saved key. Enter the key again.",
};

function ProviderKeyForm({ orgId, provider, configured, storageReady }: {
  orgId: string;
  provider: WorkspaceKeyProvider;
  configured: boolean;
  storageReady: boolean;
}) {
  const name = WORKSPACE_KEY_PROVIDER_NAMES[provider];
  const [input, setInput] = useState("");
  const client = useQueryClient();
  const test = useMutation({ mutationFn: () => api.testWorkspaceProviderKey(provider) });
  const refresh = () => client.invalidateQueries({ queryKey: ["workspace-provider-keys", orgId] });
  const save = useMutation({
    mutationFn: () => api.saveWorkspaceProviderKey(provider, input.trim()),
    onSuccess: async () => {
      setInput("");
      test.reset();
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.removeWorkspaceProviderKey(provider),
    onSuccess: async () => {
      setInput("");
      test.reset();
      save.reset();
      await refresh();
    },
  });
  const pending = save.isPending || remove.isPending || test.isPending;
  const error = save.error ?? remove.error ?? test.error;

  return (
    <section aria-label={name} className="min-w-0 space-y-2">
      <label className="block text-sm font-medium" htmlFor={`provider-key-${provider}`}>{name}</label>
      <Input
        id={`provider-key-${provider}`}
        type="password"
        autoComplete="off"
        spellCheck={false}
        maxLength={500}
        disabled={pending || !storageReady}
        value={input}
        placeholder={configured ? "Key saved" : "Enter API key"}
        onChange={event => { setInput(event.target.value); save.reset(); remove.reset(); test.reset(); }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" disabled={pending || !storageReady || !input.trim()} onClick={() => save.mutate()}>
          {configured ? "Replace key" : "Save key"}
        </Button>
        {configured && (
          <>
            <Button size="sm" variant="outline" disabled={pending || !storageReady || !!input.trim()} onClick={() => test.mutate()}>
              {test.isPending ? "Testing key…" : "Test saved key"}
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => remove.mutate()}>Remove key</Button>
          </>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error.message}</p>}
      {test.data && <p role="status" className="text-xs text-muted-foreground">{testMessages[test.data.status]}</p>}
      {save.isSuccess && !test.data && !error && <p role="status" className="text-xs text-muted-foreground">Key saved.</p>}
      {remove.isSuccess && !configured && !error && <p role="status" className="text-xs text-muted-foreground">Key removed.</p>}
    </section>
  );
}

export function WorkspaceProviderKeys({ orgId }: { orgId: string }) {
  const query = useQuery({ queryKey: ["workspace-provider-keys", orgId], queryFn: api.workspaceProviderKeys });
  const status = query.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Workspace provider keys</CardTitle>
        <CardDescription>Save a separate key for each provider. A test sends only the saved key to that provider.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {query.isLoading && <p role="status" className="text-sm">Loading provider keys…</p>}
        {query.error && <p role="alert" className="text-sm text-destructive">{query.error.message}</p>}
        {status && !status.storageReady && (
          <p className="text-sm text-muted-foreground sm:col-span-2 lg:col-span-3">
            Set a private BETTER_AUTH_SECRET on the Hub server before saving provider keys.
          </p>
        )}
        {status && WorkspaceKeyProviderSchema.options.map(provider => (
          <ProviderKeyForm key={provider} orgId={orgId} provider={provider}
            configured={status.configured.includes(provider)} storageReady={status.storageReady} />
        ))}
      </CardContent>
    </Card>
  );
}
