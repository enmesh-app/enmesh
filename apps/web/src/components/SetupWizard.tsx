import { useState, type FormEvent } from "react";
import { FolderLock, ShieldCheck } from "lucide-react";
import { Button, Card, Field, Input, Switch } from "@enmesh/ui";
import { api, type SetupStatus } from "../lib/api.js";

interface Props {
  status: SetupStatus;
  onComplete: () => void;
}

export function SetupWizard({ status, onComplete }: Props) {
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [organizationName, setOrganizationName] = useState("Personal Workshop");
  const [nasLibraryPath, setNasLibraryPath] = useState(status.allowedLibraryRoots[0] ?? "");
  const [mountNas, setMountNas] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await api.initSetup({
        adminName,
        adminEmail,
        adminPassword,
        organizationName,
        nasLibraryPath: mountNas && nasLibraryPath.trim() ? nasLibraryPath.trim() : undefined,
      });
      onComplete();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
      <Card className="w-full max-w-lg p-7 flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <img src="/favicon.svg" alt="" width={36} height={36} className="size-9 rounded-lg" />
            <div>
              <h1 className="text-lg font-semibold tracking-tight">Welcome to Enmesh</h1>
              <p className="text-xs text-muted-foreground">
                First-Run Instance Admin &amp; Workspace Setup
              </p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Create your Instance Admin account and initial workshop workspace. A writable Managed
            Inbox is provisioned automatically for uploads and browser captures.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <Field label="Admin name" htmlFor="setup-name">
              <Input
                id="setup-name"
                required
                autoComplete="name"
                placeholder="Alex Maker…"
                value={adminName}
                onChange={(e) => setAdminName(e.target.value)}
              />
            </Field>
            <Field label="Workspace name" htmlFor="setup-org">
              <Input
                id="setup-org"
                required
                placeholder="Personal Workshop…"
                value={organizationName}
                onChange={(e) => setOrganizationName(e.target.value)}
              />
            </Field>
          </div>

          <Field label="Admin email" htmlFor="setup-email">
            <Input
              id="setup-email"
              type="email"
              required
              autoComplete="email"
              spellCheck={false}
              placeholder="you@enmesh.app…"
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
            />
          </Field>

          <Field label="Password (8+ characters)" htmlFor="setup-pw">
            <Input
              id="setup-pw"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              placeholder="••••••••••••"
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
            />
          </Field>

          <div className="rounded-xl border border-border bg-background/60 p-3.5 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                <FolderLock className="size-4 text-emerald-500" aria-hidden="true" />
                <span>Attach a Read-Only Local / NAS Library</span>
              </div>
              <Switch checked={mountNas} onCheckedChange={setMountNas} />
            </div>
            {mountNas && (
              <Field
                label="Library folder path"
                description="Indexed strictly read-only — Enmesh never modifies or writes sidecars into your NAS folders."
              >
                <Input
                  spellCheck={false}
                  placeholder="/library…"
                  value={nasLibraryPath}
                  onChange={(e) => setNasLibraryPath(e.target.value)}
                />
              </Field>
            )}
          </div>

          {error && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          <Button type="submit" className="w-full" size="lg" disabled={submitting}>
            <ShieldCheck className="size-4" aria-hidden="true" />
            {submitting ? "Initializing Enmesh…" : "Initialize Enmesh Instance"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
