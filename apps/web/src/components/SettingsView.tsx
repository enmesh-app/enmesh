import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CAPTURE_SCOPE,
  CAPTURE_PROJECTS_SCOPE,
  NAS_SYNC_SCOPE,
  LICENSE_TAXONOMY,
  SEARCH_EMBEDDING_DEFAULT_MODELS,
  SLICER_PROTOCOLS,
  WORKSPACE_KEY_PROVIDER_NAMES,
  WorkspaceCaptionProviderSchema,
  type AiProvider,
  type AiVisionProvider,
  type CommercialMembershipStatus,
  type IntegrationKind,
  type StorageSourceKind,
  type UserPreferences,
  type WorkspaceSettings,
} from "@enmesh/shared";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Switch,
  Textarea,
} from "@enmesh/ui";
import {
  ArrowLeft,
  Building2,
  Check,
  Cloud,
  Copy,
  FolderLock,
  HardDrive,
  KeyRound,
  Plug,
  Plus,
  RefreshCw,
  Scale,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  User,
  Zap,
} from "lucide-react";
import { api, type JobDto, type StorageSourceDto } from "../lib/api.js";
import { CreatorLinks } from "./CreatorLinks.js";
import { WorkspaceProviderKeys } from "./WorkspaceProviderKeys.js";

export type SettingsSection =
  | "profile"
  | "preferences"
  | "workspace"
  | "creators"
  | "libraries"
  | "ai"
  | "integrations"
  | "api-keys";

interface Props {
  initialSection: SettingsSection;
  sources: StorageSourceDto[];
  jobs: JobDto[];
  onBack: () => void;
  onNotify: (message: string) => void;
  onOrgCreated: (orgId: string) => void;
}

const FILAMENT_SWATCHES = [
  { name: "Anodized Teal", hex: "#2dd4bf" },
  { name: "Signal Blue", hex: "#3b82f6" },
  { name: "Prusa Orange", hex: "#f97316" },
  { name: "Matte Slate", hex: "#94a3b8" },
  { name: "Sage Green", hex: "#10b981" },
  { name: "Amber Gold", hex: "#f59e0b" },
];

const ARCHIVE_FORMATS = ["zip", "rar", "7z", "tar"] as const;

export function SettingsView({
  initialSection,
  sources,
  jobs,
  onBack,
  onNotify,
  onOrgCreated,
}: Props) {
  const [section, setSection] = useState<SettingsSection>(initialSection);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  const navGroups: {
    heading: string;
    items: { id: SettingsSection; label: string; icon: typeof User }[];
  }[] = [
    {
      heading: "Personal",
      items: [
        { id: "profile", label: "Account & Profile", icon: User },
        { id: "preferences", label: "Preferences & Viewer", icon: SlidersHorizontal },
      ],
    },
    {
      heading: "Workspace",
      items: [
        { id: "workspace", label: "General & Access", icon: Building2 },
        { id: "creators", label: "Creators & Licensors", icon: Scale },
        { id: "libraries", label: "Libraries & Scanner", icon: HardDrive },
        { id: "ai", label: "AI & Semantic Search", icon: Sparkles },
        { id: "integrations", label: "Integrations", icon: Plug },
        { id: "api-keys", label: "API Keys", icon: KeyRound },
      ],
    },
  ];

  return (
    <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-background">
      {/* Top Bar */}
      <header className="px-6 py-3.5 border-b border-border bg-card/80 backdrop-blur flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            Back to Catalog
          </Button>
          <Separator orientation="vertical" className="h-4" />
          <h1 className="text-sm font-semibold text-foreground">Settings &amp; Profile</h1>
        </div>
      </header>

      {/* Two-Column Body */}
      <div className="flex-1 flex min-h-0 flex-col overflow-hidden sm:flex-row">
        {/* Settings Left Navigation */}
        <nav
          aria-label="Settings sections"
          className="grid max-h-40 shrink-0 grid-cols-2 gap-3 overflow-y-auto border-b border-border bg-card/40 p-3 sm:flex sm:max-h-none sm:w-60 sm:flex-col sm:gap-5 sm:border-b-0 sm:border-r sm:p-4"
        >
          {navGroups.map((group) => (
            <div key={group.heading} className="flex flex-col gap-1">
              <p className="px-2.5 pb-1 text-xs font-medium text-muted-foreground">
                {group.heading}
              </p>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id)}
                    className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      active
                        ? "bg-primary/12 text-primary"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground"
                    }`}
                  >
                    <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Settings Main Panel */}
        <div className="min-w-0 flex-1 overflow-y-auto px-4 py-6 sm:px-10">
          <div className="max-w-3xl flex flex-col gap-6 pb-12">
            {section === "profile" && <ProfileSection onNotify={onNotify} />}
            {section === "preferences" && <PreferencesSection onNotify={onNotify} />}
            {section === "workspace" && (
              <WorkspaceSection onNotify={onNotify} onOrgCreated={onOrgCreated} />
            )}
            {section === "creators" && <CreatorsSection onNotify={onNotify} />}
            {section === "libraries" && (
              <LibrariesScannerSection sources={sources} jobs={jobs} onNotify={onNotify} />
            )}
            {section === "ai" && <AiSection onNotify={onNotify} />}
            {section === "integrations" && <IntegrationsSection onNotify={onNotify} />}
            {section === "api-keys" && <ApiKeysSection onNotify={onNotify} />}
          </div>
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// 1. Account & Profile
// =============================================================================

function ProfileSection({ onNotify }: { onNotify: (m: string) => void }) {
  const queryClient = useQueryClient();
  const profileQuery = useQuery({ queryKey: ["profile"], queryFn: api.getProfile });

  const [name, setName] = useState("");
  const [bio, setBio] = useState("");
  const [image, setImage] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwError, setPwError] = useState<string | null>(null);

  useEffect(() => {
    if (profileQuery.data?.user) {
      setName(profileQuery.data.user.name);
      setBio(profileQuery.data.user.bio ?? "");
      setImage(profileQuery.data.user.image ?? "");
    }
  }, [profileQuery.data]);

  const saveProfile = useMutation({
    mutationFn: () => api.updateProfile({ name, bio: bio || null, image: image || null }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
      void queryClient.invalidateQueries({ queryKey: ["auth-me"] });
      onNotify("Profile saved");
    },
  });

  const updatePassword = useMutation({
    mutationFn: () => api.changePassword(currentPassword, newPassword),
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setPwError(null);
      onNotify("Password updated");
    },
    onError: (err) => setPwError((err as Error).message),
  });

  const user = profileQuery.data?.user;
  const initials = (name || user?.name || "U")
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">Account &amp; Profile</h2>
        <p className="text-xs text-muted-foreground mt-1">
          Manage your identity across workspaces, attribution metadata, and sign-in security.
        </p>
      </div>

      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveProfile.mutate();
          }}
        >
          <CardHeader>
            <div className="flex items-center gap-3.5">
              {image ? (
                <img
                  src={image}
                  alt={name || "User avatar"}
                  width={48}
                  height={48}
                  className="size-12 rounded-xl object-cover border border-border"
                />
              ) : (
                <div className="size-12 rounded-xl bg-primary/15 border border-primary/30 text-primary font-semibold text-sm flex items-center justify-center">
                  {initials}
                </div>
              )}
              <div className="min-w-0 flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <CardTitle>{user?.name ?? "Loading…"}</CardTitle>
                  {user?.isInstanceAdmin && (
                    <Badge tone="accent">
                      <Shield className="size-3" aria-hidden="true" />
                      Instance Admin
                    </Badge>
                  )}
                </div>
                <CardDescription>
                  {user?.email} · Signed in via {user?.authMethod ?? "session"}
                </CardDescription>
              </div>
            </div>
          </CardHeader>

          <CardContent className="flex flex-col gap-4 pt-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Display name" htmlFor="profile-name">
                <Input
                  id="profile-name"
                  name="name"
                  autoComplete="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Maker…"
                />
              </Field>
              <Field label="Avatar URL" htmlFor="profile-avatar">
                <Input
                  id="profile-avatar"
                  name="image"
                  type="url"
                  autoComplete="off"
                  spellCheck={false}
                  value={image}
                  onChange={(e) => setImage(e.target.value)}
                  placeholder="https://example.com/avatar.png…"
                />
              </Field>
            </div>
            <Field
              label="Maker bio"
              htmlFor="profile-bio"
              description="Shown alongside shared collections and internal workshop notes."
            >
              <Textarea
                id="profile-bio"
                name="bio"
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Voron 2.4 & Bambu X1C builder, functional Gridfinity & CAD parts…"
              />
            </Field>
          </CardContent>

          <CardFooter>
            <span className="text-xs text-muted-foreground">
              Member since{" "}
              {user?.createdAt
                ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
                    new Date(user.createdAt),
                  )
                : "—"}
            </span>
            <Button type="submit" size="sm" disabled={saveProfile.isPending}>
              {saveProfile.isPending ? "Saving…" : "Save Profile"}
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            updatePassword.mutate();
          }}
        >
          <CardHeader>
            <CardTitle>Change Password</CardTitle>
            <CardDescription>
              Update your local Better Auth password. Reverse-proxy SSO accounts manage credentials
              in their identity provider.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Current password" htmlFor="current-pw">
                <Input
                  id="current-pw"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
              </Field>
              <Field label="New password (8+ chars)" htmlFor="new-pw">
                <Input
                  id="new-pw"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </Field>
            </div>
            {pwError && <p className="text-xs text-destructive">{pwError}</p>}
          </CardContent>
          <CardFooter>
            <span className="text-xs text-muted-foreground">Existing sessions remain active.</span>
            <Button type="submit" size="sm" variant="outline" disabled={updatePassword.isPending}>
              {updatePassword.isPending ? "Updating…" : "Update Password"}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </>
  );
}

// =============================================================================
// 2. Personal Preferences & 3D Viewer Defaults (Meshory-inspired)
// =============================================================================

function PreferencesSection({ onNotify }: { onNotify: (m: string) => void }) {
  const queryClient = useQueryClient();
  const profileQuery = useQuery({ queryKey: ["profile"], queryFn: api.getProfile });
  const [prefs, setPrefs] = useState<UserPreferences | null>(null);

  useEffect(() => {
    if (profileQuery.data?.preferences) {
      setPrefs(profileQuery.data.preferences);
    }
  }, [profileQuery.data]);

  const savePrefs = useMutation({
    mutationFn: (next: UserPreferences) => api.updatePreferences(next),
    onSuccess: (res) => {
      queryClient.setQueryData(["profile"], (prev: unknown) =>
        prev ? { ...(prev as object), preferences: res.preferences } : prev,
      );
      onNotify("Preferences saved");
    },
  });

  if (!prefs) {
    return <p className="text-xs text-muted-foreground">Loading preferences…</p>;
  }

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Preferences &amp; 3D Viewer
        </h2>
        <p className="text-xs text-muted-foreground mt-1">
          Tailor catalog density, default desktop slicer handoff, measurement units, and Three.js
          viewport behavior.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Interface &amp; Catalog</CardTitle>
          <CardDescription>Synced to your account across every browser session.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Appearance theme">
              <Select
                value={prefs.theme}
                onValueChange={(v) => setPrefs({ ...prefs, theme: v as UserPreferences["theme"] })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="dark">Anodized Dark</SelectItem>
                    <SelectItem value="light">Drafting Light</SelectItem>
                    <SelectItem value="system">Match System</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field label="Catalog grid density">
              <Select
                value={prefs.gridDensity}
                onValueChange={(v) =>
                  setPrefs({ ...prefs, gridDensity: v as UserPreferences["gridDensity"] })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="compact">Compact (5 columns)</SelectItem>
                    <SelectItem value="comfortable">Comfortable (4 columns)</SelectItem>
                    <SelectItem value="spacious">Spacious (3 columns)</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field label="Default catalog sort">
              <Select
                value={prefs.defaultSort}
                onValueChange={(v) =>
                  setPrefs({ ...prefs, defaultSort: v as UserPreferences["defaultSort"] })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="relevance">Relevance</SelectItem>
                    <SelectItem value="newest">Recently Added</SelectItem>
                    <SelectItem value="name_asc">Name (A → Z)</SelectItem>
                    <SelectItem value="size_desc">Largest First</SelectItem>
                    <SelectItem value="format">File Format</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field label="Default desktop slicer">
              <Select
                value={prefs.defaultSlicer}
                onValueChange={(v) =>
                  setPrefs({ ...prefs, defaultSlicer: v as UserPreferences["defaultSlicer"] })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {SLICER_PROTOCOLS.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Separator />

          <div className="flex items-center justify-between gap-4">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-medium text-foreground">
                Show archive members inline in search
              </span>
              <span className="text-[11px] text-muted-foreground">
                Surface models inside ZIP archives directly in top-level catalog views.
              </span>
            </div>
            <Switch
              checked={prefs.showArchiveContentsInline}
              onCheckedChange={(checked) =>
                setPrefs({ ...prefs, showArchiveContentsInline: checked })
              }
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>3D Viewport Defaults</CardTitle>
          <CardDescription>
            Applied whenever you inspect an STL, 3MF, OBJ, PLY, or GLB model.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Default shading mode">
              <Select
                value={prefs.viewerDefaultShading}
                onValueChange={(v) =>
                  setPrefs({
                    ...prefs,
                    viewerDefaultShading: v as UserPreferences["viewerDefaultShading"],
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="solid">Solid Studio Shaded</SelectItem>
                    <SelectItem value="wireframe">Wireframe Topology</SelectItem>
                    <SelectItem value="xray">X-Ray Translucent</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field label="Measurement display units">
              <Select
                value={prefs.measurementUnit}
                onValueChange={(v) =>
                  setPrefs({ ...prefs, measurementUnit: v as UserPreferences["measurementUnit"] })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="mm">Millimeters (mm)</SelectItem>
                    <SelectItem value="in">Inches (in)</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Field label="Default filament preview color">
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {FILAMENT_SWATCHES.map((swatch) => {
                const selected = prefs.viewerMaterialColor.toLowerCase() === swatch.hex;
                return (
                  <button
                    key={swatch.hex}
                    type="button"
                    onClick={() => setPrefs({ ...prefs, viewerMaterialColor: swatch.hex })}
                    className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      selected
                        ? "border-primary bg-primary/10 text-foreground font-medium"
                        : "border-border bg-background text-muted-foreground hover:bg-accent"
                    }`}
                  >
                    <span
                      className="size-3.5 rounded-full border border-black/20 dark:border-white/20"
                      style={{ backgroundColor: swatch.hex }}
                    />
                    {swatch.name}
                  </button>
                );
              })}
            </div>
          </Field>

          <Separator />

          <div className="flex items-center justify-between gap-4">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-medium text-foreground">Show build plate grid</span>
              <span className="text-[11px] text-muted-foreground">
                Render a 256 × 256 mm reference print bed underneath models.
              </span>
            </div>
            <Switch
              checked={prefs.viewerShowGrid}
              onCheckedChange={(checked) => setPrefs({ ...prefs, viewerShowGrid: checked })}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-medium text-foreground">Turntable auto-rotate</span>
              <span className="text-[11px] text-muted-foreground">
                Slowly orbit models when opened (paused automatically under reduced motion).
              </span>
            </div>
            <Switch
              checked={prefs.viewerAutoRotate}
              onCheckedChange={(checked) => setPrefs({ ...prefs, viewerAutoRotate: checked })}
            />
          </div>
        </CardContent>
        <CardFooter>
          <span className="text-xs text-muted-foreground">Changes apply immediately after saving.</span>
          <Button
            size="sm"
            onClick={() => savePrefs.mutate(prefs)}
            disabled={savePrefs.isPending}
          >
            {savePrefs.isPending ? "Saving…" : "Save Preferences"}
          </Button>
        </CardFooter>
      </Card>
    </>
  );
}

// =============================================================================
// 3. Workspace General, Visibility (Manyfold-inspired) & Members
// =============================================================================

function WorkspaceSection({
  onNotify,
  onOrgCreated,
}: {
  onNotify: (m: string) => void;
  onOrgCreated: (orgId: string) => void;
}) {
  const queryClient = useQueryClient();
  const wsQuery = useQuery({
    queryKey: ["workspace-settings"],
    queryFn: api.getWorkspaceSettings,
  });

  const [wsName, setWsName] = useState("");
  const [wsSlug, setWsSlug] = useState("");
  const [description, setDescription] = useState("");
  const [defaultLicenseSpdx, setDefaultLicenseSpdx] = useState("UNKNOWN");
  const [publicCatalogEnabled, setPublicCatalogEnabled] = useState(false);

  const [newOrgName, setNewOrgName] = useState("");
  const [newOrgSlug, setNewOrgSlug] = useState("");

  useEffect(() => {
    if (wsQuery.data) {
      setWsName(wsQuery.data.workspace.name);
      setWsSlug(wsQuery.data.workspace.slug);
      setDescription(wsQuery.data.settings.description);
      setDefaultLicenseSpdx(wsQuery.data.settings.defaultLicenseSpdx);
      setPublicCatalogEnabled(wsQuery.data.settings.publicCatalogEnabled);
    }
  }, [wsQuery.data]);

  const saveWorkspace = useMutation({
    mutationFn: () =>
      api.updateWorkspaceSettings({
        workspaceName: wsName,
        workspaceSlug: wsSlug,
        description,
        defaultLicenseSpdx,
        publicCatalogEnabled,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["workspace-settings"] });
      void queryClient.invalidateQueries({ queryKey: ["auth-me"] });
      onNotify("Workspace settings saved");
    },
  });

  const createOrg = useMutation({
    mutationFn: () => api.createOrg(newOrgName, newOrgSlug),
    onSuccess: (org) => {
      setNewOrgName("");
      setNewOrgSlug("");
      void queryClient.invalidateQueries({ queryKey: ["auth-me"] });
      onOrgCreated(org.id);
      onNotify(`Switched to workspace “${org.name}”`);
    },
  });

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Workspace &amp; Access
        </h2>
        <p className="text-xs text-muted-foreground mt-1">
          Strict PostgreSQL RLS tenant isolation keeps each workspace’s catalog, licenses, and
          storage sources completely separate.
        </p>
      </div>

      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveWorkspace.mutate();
          }}
        >
          <CardHeader>
            <CardTitle>General Configuration</CardTitle>
            <CardDescription>Identity, default licensing, and sharing behavior.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Workspace name" htmlFor="ws-name">
                <Input
                  id="ws-name"
                  required
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                />
              </Field>
              <Field label="Workspace slug" htmlFor="ws-slug">
                <Input
                  id="ws-slug"
                  required
                  spellCheck={false}
                  value={wsSlug}
                  onChange={(e) =>
                    setWsSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))
                  }
                />
              </Field>
            </div>

            <Field label="Description" htmlFor="ws-desc">
              <Textarea
                id="ws-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Shared parts catalog for prototyping, studio prints, and merchant models…"
              />
            </Field>

            <Field
              label="Default license for newly indexed models"
              description="Applied when incoming files don’t embed license metadata."
            >
              <Select value={defaultLicenseSpdx} onValueChange={setDefaultLicenseSpdx}>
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

            <Separator />

            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-col gap-0.5">
                <span className="text-xs font-medium text-foreground">
                  Allow read-only catalog sharing links
                </span>
                <span className="text-[11px] text-muted-foreground">
                  Manyfold-style opt-in visibility for sharing specific Model Sets without exposing
                  private NAS paths.
                </span>
              </div>
              <Switch
                checked={publicCatalogEnabled}
                onCheckedChange={setPublicCatalogEnabled}
              />
            </div>
          </CardContent>
          <CardFooter>
            <span className="text-xs text-muted-foreground">
              Your role: <strong className="text-foreground">{wsQuery.data?.role ?? "—"}</strong>
            </span>
            <Button type="submit" size="sm" disabled={saveWorkspace.isPending}>
              {saveWorkspace.isPending ? "Saving…" : "Save Workspace"}
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Members ({wsQuery.data?.members.length ?? 0})</CardTitle>
          <CardDescription>Users with access to this tenant workspace.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {(wsQuery.data?.members ?? []).map((m) => (
            <div
              key={m.userId}
              className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-3 py-2"
            >
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground truncate">{m.name}</p>
                <p className="text-[11px] text-muted-foreground truncate">{m.email}</p>
              </div>
              <Badge tone="neutral">{m.role}</Badge>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createOrg.mutate();
          }}
        >
          <CardHeader>
            <CardTitle>Create Additional Workspace</CardTitle>
            <CardDescription>
              Separate personal hobby models from commercial print-farm or client libraries.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="New workspace name" htmlFor="new-org-name">
              <Input
                id="new-org-name"
                required
                placeholder="Print Farm Studio…"
                value={newOrgName}
                onChange={(e) => {
                  setNewOrgName(e.target.value);
                  setNewOrgSlug(
                    e.target.value
                      .toLowerCase()
                      .replace(/[^a-z0-9]+/g, "-")
                      .replace(/^-|-$/g, ""),
                  );
                }}
              />
            </Field>
            <Field label="URL slug" htmlFor="new-org-slug">
              <Input
                id="new-org-slug"
                required
                spellCheck={false}
                placeholder="print-farm-studio…"
                value={newOrgSlug}
                onChange={(e) =>
                  setNewOrgSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))
                }
              />
            </Field>
          </CardContent>
          <CardFooter>
            <span className="text-xs text-muted-foreground">
              Automatically provisions an isolated Managed Inbox.
            </span>
            <Button type="submit" size="sm" variant="secondary" disabled={createOrg.isPending}>
              <Plus className="size-3.5" aria-hidden="true" />
              {createOrg.isPending ? "Creating…" : "Create Workspace"}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </>
  );
}

// =============================================================================
// 3b. Creators, Licensors & Merchant Tier Memberships
// =============================================================================

function CreatorsSection({ onNotify }: { onNotify: (m: string) => void }) {
  const queryClient = useQueryClient();
  const listQuery = useQuery({ queryKey: ["creators"], queryFn: api.listCreators });

  const [name, setName] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [membershipStatus, setMembershipStatus] = useState<CommercialMembershipStatus>("none");
  const [tierName, setTierName] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [termsUrl, setTermsUrl] = useState("");

  const createMutation = useMutation({
    mutationFn: () =>
      api.createCreator({
        name,
        websiteUrl: websiteUrl || undefined,
        commercialMembershipStatus: membershipStatus,
        commercialTierName: tierName.trim() || null,
        commercialExpiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
        commercialTermsUrl: termsUrl || undefined,
      }),
    onSuccess: () => {
      setName("");
      setWebsiteUrl("");
      setMembershipStatus("none");
      setTierName("");
      setExpiresAt("");
      setTermsUrl("");
      void queryClient.invalidateQueries({ queryKey: ["creators"] });
      onNotify("Creator / licensor added");
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: CommercialMembershipStatus }) =>
      api.updateCreator(id, { commercialMembershipStatus: status }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["creators"] });
      onNotify("Merchant membership status updated");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteCreator(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["creators"] });
      onNotify("Creator removed");
    },
  });

  const creators = listQuery.data?.items ?? [];

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Creators &amp; Licensors
        </h2>
        <p className="text-xs text-muted-foreground mt-1">
          Track model designers, clients, and active Patreon / Tribes / Thangs merchant tiers so you
          always know which commercial licenses you currently hold.
        </p>
      </div>

      {listQuery.data?.canLink && creators.length >= 2 && (
        <CreatorLinks creators={creators} links={listQuery.data.links} matchingEnabled={listQuery.data.matchingEnabled} />
      )}

      {creators.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Tracked Creators &amp; Rights Holders ({creators.length})</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2.5">
            {creators.map((cr) => (
              <div
                key={cr.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-border bg-background/60 p-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-foreground">{cr.name}</span>
                    <Badge
                      tone={
                        cr.commercialMembershipStatus === "active"
                          ? "success"
                          : cr.commercialMembershipStatus === "expired"
                            ? "danger"
                            : "neutral"
                      }
                    >
                      {cr.commercialMembershipStatus === "active"
                        ? "Active Merchant Tier"
                        : cr.commercialMembershipStatus === "expired"
                          ? "Expired Merchant Tier"
                          : "No Merchant Tier"}
                    </Badge>
                    {cr.commercialTierName && (
                      <span className="text-[11px] text-muted-foreground">
                        {cr.commercialTierName}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-0.5 truncate">
                    {cr.websiteUrl ?? "No URL"}
                    {cr.commercialExpiresAt
                      ? ` · Renews/Expires ${new Intl.DateTimeFormat(undefined, {
                          dateStyle: "medium",
                        }).format(new Date(cr.commercialExpiresAt))}`
                      : ""}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <div className="w-36">
                    <Select
                      value={cr.commercialMembershipStatus}
                      onValueChange={(v) =>
                        updateStatusMutation.mutate({
                          id: cr.id,
                          status: v as CommercialMembershipStatus,
                        })
                      }
                    >
                      <SelectTrigger size="sm" aria-label={`Membership status for ${cr.name}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="none">No Merchant</SelectItem>
                          <SelectItem value="active">Active Merchant</SelectItem>
                          <SelectItem value="expired">Expired</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Delete ${cr.name}`}
                    onClick={() => deleteMutation.mutate(cr.id)}
                  >
                    <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
        >
          <CardHeader>
            <CardTitle>Add Creator / Rights Holder</CardTitle>
            <CardDescription>
              Record a designer, Patreon/Tribes studio, or client organization.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Name" htmlFor="creator-name">
                <Input
                  id="creator-name"
                  required
                  placeholder="Cinderwing3D, Printables Creator, or Client Corp…"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field label="Commercial merchant status">
                <Select
                  value={membershipStatus}
                  onValueChange={(v) => setMembershipStatus(v as CommercialMembershipStatus)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="none">No Commercial Tier (Personal / Client)</SelectItem>
                      <SelectItem value="active">Active Merchant License Held</SelectItem>
                      <SelectItem value="expired">Expired Merchant License</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Merchant tier name (optional)" htmlFor="creator-tier">
                <Input
                  id="creator-tier"
                  placeholder="Patreon Commercial Seller Tier…"
                  value={tierName}
                  onChange={(e) => setTierName(e.target.value)}
                />
              </Field>
              <Field label="Renewal / expiration date (optional)" htmlFor="creator-exp">
                <Input
                  id="creator-exp"
                  type="date"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Creator profile / website URL" htmlFor="creator-web">
                <Input
                  id="creator-web"
                  type="url"
                  spellCheck={false}
                  placeholder="https://www.patreon.com/…"
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                />
              </Field>
              <Field label="License terms URL (optional)" htmlFor="creator-terms">
                <Input
                  id="creator-terms"
                  type="url"
                  spellCheck={false}
                  placeholder="https://…/merchant-terms"
                  value={termsUrl}
                  onChange={(e) => setTermsUrl(e.target.value)}
                />
              </Field>
            </div>
          </CardContent>
          <CardFooter>
            <span className="text-xs text-muted-foreground">
              Available for attribution on Model Sets and filter queries.
            </span>
            <Button type="submit" size="sm" disabled={createMutation.isPending}>
              {createMutation.isPending ? "Saving…" : "Add Creator"}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </>
  );
}

// =============================================================================
// 4. Libraries, Dual Storage & Scanner Rules
// =============================================================================

function LibrariesScannerSection({
  sources,
  jobs,
  onNotify,
}: {
  sources: StorageSourceDto[];
  jobs: JobDto[];
  onNotify: (m: string) => void;
}) {
  const queryClient = useQueryClient();
  const wsQuery = useQuery({
    queryKey: ["workspace-settings"],
    queryFn: api.getWorkspaceSettings,
  });

  const [srcName, setSrcName] = useState("");
  const [srcKind, setSrcKind] = useState<StorageSourceKind>("local_ro");
  const [rootPath, setRootPath] = useState("");
  const [s3Bucket, setS3Bucket] = useState("");
  const [s3Endpoint, setS3Endpoint] = useState("");
  const [s3Prefix, setS3Prefix] = useState("");
  const [srcError, setSrcError] = useState<string | null>(null);

  const [scanner, setScanner] = useState<WorkspaceSettings | null>(null);
  const [ignoreText, setIgnoreText] = useState("");

  useEffect(() => {
    if (wsQuery.data?.settings) {
      setScanner(wsQuery.data.settings);
      setIgnoreText(wsQuery.data.settings.ignorePatterns.join(", "));
    }
  }, [wsQuery.data]);

  const addSource = useMutation({
    mutationFn: () =>
      api.createStorageSource({
        name: srcName,
        kind: srcKind,
        isManagedInbox: false,
        rootPath: srcKind !== "s3" ? rootPath : undefined,
        s3Bucket: srcKind === "s3" ? s3Bucket : undefined,
        s3Endpoint: srcKind === "s3" ? s3Endpoint : undefined,
        s3Prefix: srcKind === "s3" ? s3Prefix : undefined,
      }),
    onSuccess: () => {
      setSrcName("");
      setSrcError(null);
      void queryClient.invalidateQueries({ queryKey: ["storage-sources"] });
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      onNotify("Storage source added & scan queued");
    },
    onError: (err) => setSrcError((err as Error).message),
  });

  const triggerScan = useMutation({
    mutationFn: (id: string) => api.triggerScan(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      onNotify("Library scan queued");
    },
  });

  const saveScanner = useMutation({
    mutationFn: () => {
      if (!scanner) throw new Error("Scanner state not loaded");
      const ignorePatterns = ignoreText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      return api.updateWorkspaceSettings({
        autoScanEnabled: scanner.autoScanEnabled,
        scanIntervalMinutes: scanner.scanIntervalMinutes,
        indexArchivesInPlace: scanner.indexArchivesInPlace,
        ignorePatterns,
        thumbnailResolution: scanner.thumbnailResolution,
        thumbnailStyle: scanner.thumbnailStyle,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["workspace-settings"] });
      onNotify("Scanner & thumbnail config saved");
    },
  });

  const toggleArchiveFmt = (fmt: (typeof ARCHIVE_FORMATS)[number]) => {
    if (!scanner) return;
    const exists = scanner.indexArchivesInPlace.includes(fmt);
    setScanner({
      ...scanner,
      indexArchivesInPlace: exists
        ? scanner.indexArchivesInPlace.filter((f) => f !== fmt)
        : [...scanner.indexArchivesInPlace, fmt],
    });
  };

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Libraries &amp; Scanner
        </h2>
        <p className="text-xs text-muted-foreground mt-1">
          Attach read-only NAS folders (never modified) alongside S3/R2 buckets and your writable
          Managed Inbox.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Connected Storage Sources ({sources.length})</CardTitle>
          <CardDescription>
            Every source resolves through a unified storage driver with strict path confinement.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2.5">
          {sources.map((src) => (
            <div
              key={src.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background/60 p-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                {src.kind === "s3" ? (
                  <Cloud className="size-4 text-sky-400 shrink-0" aria-hidden="true" />
                ) : src.kind === "local_ro" ? (
                  <FolderLock className="size-4 text-emerald-400 shrink-0" aria-hidden="true" />
                ) : (
                  <HardDrive className="size-4 text-primary shrink-0" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-foreground truncate">
                      {src.name}
                    </span>
                    <Badge tone={src.kind === "local_ro" ? "success" : "accent"}>
                      {src.kind === "local_ro"
                        ? "Read-Only"
                        : src.isManagedInbox
                          ? "Managed Inbox"
                          : src.kind.toUpperCase()}
                    </Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground font-mono truncate tabular-nums mt-0.5">
                    {src.configJson.nasSync === true ? "NAS sync" : String(src.configJson.rootPath ?? src.configJson.s3Bucket ?? "")} ({src.fileCount}{" "}
                    entries)
                  </p>
                </div>
              </div>
              {src.configJson.nasSync === true ? (
                <span className="text-xs text-muted-foreground">
                  Catalog only · {src.lastScannedAt ? new Date(src.lastScannedAt).toLocaleString() : "No completed scan"}
                  <br />Select Refresh now in Enmesh NAS.
                </span>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => triggerScan.mutate(src.id)}
                  disabled={triggerScan.isPending}
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  Scan Now
                </Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addSource.mutate();
          }}
        >
          <CardHeader>
            <CardTitle>Attach Storage Source</CardTitle>
            <CardDescription>
              Read-only local/NAS roots must reside under <code>ENMESH_LIBRARY_ROOTS</code>.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Library name" htmlFor="src-name">
                <Input
                  id="src-name"
                  required
                  placeholder="Synology 3D Models…"
                  value={srcName}
                  onChange={(e) => setSrcName(e.target.value)}
                />
              </Field>
              <Field label="Storage adapter">
                <Select
                  value={srcKind}
                  onValueChange={(v) => setSrcKind(v as StorageSourceKind)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="local_ro">Local / NAS Volume (Read-Only)</SelectItem>
                      <SelectItem value="local_rw">Local Writable Folder</SelectItem>
                      <SelectItem value="s3">S3 / Cloudflare R2 Bucket</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </div>

            {srcKind === "s3" ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Field label="Bucket name">
                  <Input
                    required
                    spellCheck={false}
                    placeholder="enmesh-models…"
                    value={s3Bucket}
                    onChange={(e) => setS3Bucket(e.target.value)}
                  />
                </Field>
                <Field label="Custom endpoint">
                  <Input
                    spellCheck={false}
                    placeholder="https://<account>.r2.cloudflarestorage.com…"
                    value={s3Endpoint}
                    onChange={(e) => setS3Endpoint(e.target.value)}
                  />
                </Field>
                <Field label="Key prefix">
                  <Input
                    spellCheck={false}
                    placeholder="library/…"
                    value={s3Prefix}
                    onChange={(e) => setS3Prefix(e.target.value)}
                  />
                </Field>
              </div>
            ) : (
              <Field label="Absolute folder path">
                <Input
                  required
                  spellCheck={false}
                  placeholder="/library/models…"
                  value={rootPath}
                  onChange={(e) => setRootPath(e.target.value)}
                />
              </Field>
            )}

            {srcError && <p className="text-xs text-destructive">{srcError}</p>}
          </CardContent>
          <CardFooter>
            <span className="text-xs text-muted-foreground">
              Initial scan starts automatically via the Rust worker.
            </span>
            <Button type="submit" size="sm" disabled={addSource.isPending}>
              {addSource.isPending ? "Attaching…" : "Attach & Scan"}
            </Button>
          </CardFooter>
        </form>
      </Card>

      {scanner && (
        <Card>
          <CardHeader>
            <CardTitle>Indexer &amp; Thumbnail Pipeline</CardTitle>
            <CardDescription>
              Configure background scans, in-place archive VFS formats, and Rust derivative output.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-col gap-0.5">
                <span className="text-xs font-medium text-foreground">
                  Scheduled background scans
                </span>
                <span className="text-[11px] text-muted-foreground">
                  Periodically detect new or updated files on read-only NAS volumes.
                </span>
              </div>
              <Switch
                checked={scanner.autoScanEnabled}
                onCheckedChange={(checked) => setScanner({ ...scanner, autoScanEnabled: checked })}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Field label="Scan interval">
                <Select
                  value={String(scanner.scanIntervalMinutes)}
                  onValueChange={(v) => setScanner({ ...scanner, scanIntervalMinutes: Number(v) })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="15">Every 15 minutes</SelectItem>
                      <SelectItem value="60">Hourly</SelectItem>
                      <SelectItem value="360">Every 6 hours</SelectItem>
                      <SelectItem value="1440">Daily</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>

              <Field label="Thumbnail resolution">
                <Select
                  value={String(scanner.thumbnailResolution)}
                  onValueChange={(v) =>
                    setScanner({ ...scanner, thumbnailResolution: Number(v) as 256 | 512 | 1024 })
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="256">256 × 256 px (Fast)</SelectItem>
                      <SelectItem value="512">512 × 512 px (Balanced)</SelectItem>
                      <SelectItem value="1024">1024 × 1024 px (HiDPI)</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>

              <Field label="Thumbnail backdrop">
                <Select
                  value={scanner.thumbnailStyle}
                  onValueChange={(v) =>
                    setScanner({
                      ...scanner,
                      thumbnailStyle: v as WorkspaceSettings["thumbnailStyle"],
                    })
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="studio_dark">Studio Graphite</SelectItem>
                      <SelectItem value="studio_light">Drafting Light</SelectItem>
                      <SelectItem value="blueprint">CAD Blueprint</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <Field
              label="In-place archive inspection"
              description="Browse and stream models inside compressed packs without extracting to disk."
            >
              <div className="flex flex-wrap gap-2 pt-1">
                {ARCHIVE_FORMATS.map((fmt) => {
                  const active = scanner.indexArchivesInPlace.includes(fmt);
                  return (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => toggleArchiveFmt(fmt)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-mono uppercase transition-colors cursor-pointer ${
                        active
                          ? "border-primary bg-primary/12 text-primary font-medium"
                          : "border-border bg-background text-muted-foreground hover:bg-accent"
                      }`}
                    >
                      {active && <Check className="size-3" aria-hidden="true" />}
                      .{fmt}
                    </button>
                  );
                })}
              </div>
            </Field>

            <Field
              label="Ignored filename patterns"
              description="Comma-separated globs skipped during directory walks."
            >
              <Input
                spellCheck={false}
                value={ignoreText}
                onChange={(e) => setIgnoreText(e.target.value)}
                placeholder="__MACOSX, .DS_Store, Thumbs.db, *.tmp…"
              />
            </Field>
          </CardContent>
          <CardFooter>
            <span className="text-xs text-muted-foreground">
              {jobs.filter((j) => j.status === "completed").length} completed jobs recorded.
            </span>
            <Button size="sm" onClick={() => saveScanner.mutate()} disabled={saveScanner.isPending}>
              {saveScanner.isPending ? "Saving…" : "Save Scanner Config"}
            </Button>
          </CardFooter>
        </Card>
      )}
    </>
  );
}

// =============================================================================
// 5. AI Tagging & Semantic Search (BYOK + Local Ollama)
// =============================================================================

function AiSection({ onNotify }: { onNotify: (m: string) => void }) {
  const queryClient = useQueryClient();
  const wsQuery = useQuery({
    queryKey: ["workspace-settings"],
    queryFn: api.getWorkspaceSettings,
  });

  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiProvider, setAiProvider] = useState<AiProvider>("ollama");
  const [aiBaseUrl, setAiBaseUrl] = useState("http://localhost:11434/v1");
  const [aiVisionEnabled, setAiVisionEnabled] = useState(false);
  const [jevThumbnailMatchingEnabled, setJevThumbnailMatchingEnabled] = useState(false);
  const [jevCreatorMatchingEnabled, setJevCreatorMatchingEnabled] = useState(false);
  const [jevPackClassificationEnabled, setJevPackClassificationEnabled] = useState(false);
  const [jevLicenseTriageEnabled, setJevLicenseTriageEnabled] = useState(false);
  const [aiVisionProvider, setAiVisionProvider] = useState<AiVisionProvider>("ollama");
  const [aiVisionModel, setAiVisionModel] = useState("llava:13b");
  const [aiEmbeddingModel, setAiEmbeddingModel] = useState<string>(SEARCH_EMBEDDING_DEFAULT_MODELS.ollama);
  const [aiApiKey, setAiApiKey] = useState("");
  const indexController = useRef<AbortController | null>(null);
  const workspaceId = wsQuery.data?.workspace.id;
  useEffect(() => () => indexController.current?.abort(), [workspaceId]);

  useEffect(() => {
    if (wsQuery.data?.settings) {
      const s = wsQuery.data.settings;
      setAiEnabled(s.aiEnabled);
      setAiProvider(s.aiProvider === "none" ? "ollama" : s.aiProvider);
      setAiBaseUrl(s.aiBaseUrl);
      setAiVisionEnabled(s.aiVisionEnabled);
      setJevThumbnailMatchingEnabled(s.jevThumbnailMatchingEnabled);
      setJevCreatorMatchingEnabled(s.jevCreatorMatchingEnabled);
      setJevPackClassificationEnabled(s.jevPackClassificationEnabled);
      setJevLicenseTriageEnabled(s.jevLicenseTriageEnabled);
      setAiVisionProvider(s.aiVisionProvider);
      setAiVisionModel(s.aiVisionModel);
      setAiEmbeddingModel(s.aiEmbeddingModel);
    }
  }, [wsQuery.data]);

  const saveAi = useMutation({
    mutationFn: () =>
      api.updateWorkspaceSettings({
        aiEnabled,
        aiProvider: aiEnabled ? aiProvider : "none",
        aiBaseUrl,
        aiVisionEnabled,
        jevThumbnailMatchingEnabled,
        jevCreatorMatchingEnabled,
        jevPackClassificationEnabled,
        jevLicenseTriageEnabled,
        aiVisionProvider,
        aiVisionModel,
        aiEmbeddingModel,
        ...((aiProvider === "openai" || aiProvider === "openai_compatible") && aiApiKey.trim()
          ? { aiApiKey: aiApiKey.trim() } : {}),
      }),
    onSuccess: () => {
      setAiApiKey("");
      void queryClient.invalidateQueries({ queryKey: ["workspace-settings"] });
      void queryClient.invalidateQueries({ queryKey: ["duplicate-review"] });
      void queryClient.invalidateQueries({ queryKey: ["creators"] });
      void queryClient.invalidateQueries({ queryKey: ["pack-roles"] });
      void queryClient.invalidateQueries({ queryKey: ["file-detail"] });
      onNotify("AI configuration saved");
    },
    onError: (error) => onNotify(error.message),
  });
  const clearLegacyKey = useMutation({
    mutationFn: () => api.updateWorkspaceSettings({ clearAiApiKey: true }),
    onSuccess: () => {
      setAiApiKey("");
      void queryClient.invalidateQueries({ queryKey: ["workspace-settings"] });
      onNotify("Legacy key removed");
    },
    onError: (error) => onNotify(error.message),
  });
  const indexSearch = useMutation({
    mutationFn: async (orgId: string) => {
      const controller = new AbortController();
      indexController.current = controller;
      let indexed = 0;
      try {
        let hasMore = true;
        while (hasMore) {
          const result = await api.indexWorkspaceSearch(orgId, controller.signal);
          indexed += result.indexed;
          hasMore = result.hasMore;
        }
        return indexed;
      } finally {
        indexController.current = null;
      }
    },
    onSuccess: (indexed) => onNotify(indexed ? `Indexed ${indexed} files for search` : "Search index is up to date"),
    onError: (error) => onNotify(error.name === "AbortError" ? "Search indexing stopped" : error.message),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["files"] }),
  });
  const queueCaptions = useMutation({
    mutationFn: api.queueThumbnailCaptions,
    onSuccess: ({ queued }) => onNotify(queued ? `Queued ${queued} thumbnails for captions` : "No thumbnails need captions"),
    onError: (error) => onNotify(error.message),
  });
  const canManageAi = wsQuery.data?.role === "owner" || wsQuery.data?.role === "admin";
  const savedProvider = wsQuery.data?.settings.aiProvider;
  const providerKeys = useQuery({
    queryKey: ["workspace-provider-keys", workspaceId],
    queryFn: api.workspaceProviderKeys,
    enabled: canManageAi && !!workspaceId,
  });
  const savedCloudProvider = savedProvider === "gemini" || savedProvider === "openrouter";
  const hasSearchKey = savedCloudProvider && providerKeys.data?.configured.includes(savedProvider) && providerKeys.data.storageReady;
  const canIndex = canManageAi && wsQuery.data?.settings.aiEnabled && (savedProvider === "ollama" || hasSearchKey);
  const savedCaptionKeyProvider = WorkspaceCaptionProviderSchema.safeParse(wsQuery.data?.settings.aiVisionProvider);
  const captionKeyProvider = WorkspaceCaptionProviderSchema.safeParse(aiVisionProvider);
  const hasCaptionKey = savedCaptionKeyProvider.success && providerKeys.data?.storageReady &&
    providerKeys.data.configured.includes(savedCaptionKeyProvider.data);
  const captionsEnabled = canManageAi && wsQuery.data?.settings.aiEnabled && wsQuery.data.settings.aiVisionEnabled;
  const canQueueCaptions = captionsEnabled && (!savedCaptionKeyProvider.success || hasCaptionKey);

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          AI Tagging &amp; Semantic Search
        </h2>
        <p className="text-xs text-muted-foreground mt-1">
          Full-text search works without AI. An optional search index helps Relevance find related names and paths.
        </p>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle>Enable workspace AI</CardTitle>
              <CardDescription>
                Ollama, Gemini, and OpenRouter can index files for search. Indexing sends file names and paths to the selected service.
              </CardDescription>
            </div>
            <Switch aria-label="Enable workspace AI" checked={aiEnabled} onCheckedChange={setAiEnabled} />
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Provider">
              <Select
                value={aiProvider}
                onValueChange={(v) => {
                  const next = v as AiProvider;
                  setAiProvider(next);
                  setAiApiKey("");
                  if (next === "ollama") {
                    setAiBaseUrl("http://localhost:11434/v1");
                    setAiEmbeddingModel(SEARCH_EMBEDDING_DEFAULT_MODELS.ollama);
                  } else if (next === "openrouter") {
                    setAiEmbeddingModel(SEARCH_EMBEDDING_DEFAULT_MODELS.openrouter);
                  } else if (next === "gemini") {
                    setAiEmbeddingModel(SEARCH_EMBEDDING_DEFAULT_MODELS.gemini);
                  } else if (next === "openai") {
                    setAiBaseUrl("https://api.openai.com/v1");
                    setAiEmbeddingModel("text-embedding-3-small");
                  }
                }}
              >
                <SelectTrigger aria-label="Embedding provider">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="ollama">Local Ollama (Private)</SelectItem>
                    <SelectItem value="openrouter">OpenRouter (BYOK)</SelectItem>
                    <SelectItem value="openai">OpenAI (BYOK)</SelectItem>
                    <SelectItem value="anthropic">Anthropic (BYOK)</SelectItem>
                    <SelectItem value="gemini">Google Gemini (BYOK)</SelectItem>
                    <SelectItem value="openai_compatible">OpenAI-Compatible Endpoint</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            {aiProvider !== "gemini" && aiProvider !== "openrouter" && <Field label="Base URL">
              <Input
                spellCheck={false}
                value={aiBaseUrl}
                onChange={(e) => setAiBaseUrl(e.target.value)}
                placeholder="http://localhost:11434/v1…"
              />
            </Field>}

            <Field label="Text embedding model (pgvector)">
              <Input
                aria-label="Text embedding model"
                spellCheck={false}
                value={aiEmbeddingModel}
                onChange={(e) => setAiEmbeddingModel(e.target.value)}
                placeholder="nomic-embed-text…"
              />
            </Field>
          </div>

          {canManageAi && (aiProvider === "openai" || aiProvider === "openai_compatible") && (
            <Field
              label="Legacy API key"
              description={
                wsQuery.data?.aiApiKeyConfigured
                  ? "An API key is stored server-side. Enter a new value to rotate it."
                  : "Stored server-side and never returned to the browser."
              }
            >
              <div className="flex items-center gap-2">
                <Input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={aiApiKey}
                  onChange={(e) => setAiApiKey(e.target.value)}
                  placeholder={wsQuery.data?.aiApiKeyConfigured ? "••••••••••••••••" : "sk-…"}
                />
                {wsQuery.data?.aiApiKeyConfigured && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => clearLegacyKey.mutate()}
                  >
                    Clear Key
                  </Button>
                )}
              </div>
            </Field>
          )}
          {canManageAi && wsQuery.data?.aiApiKeyConfigured && aiProvider !== "openai" && aiProvider !== "openai_compatible" && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">Earlier settings saved a single workspace key.</p>
              <Button variant="outline" size="sm" disabled={clearLegacyKey.isPending} onClick={() => clearLegacyKey.mutate()}>
                Remove legacy key
              </Button>
            </div>
          )}
        </CardContent>

        <CardContent className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle>Thumbnail captions</CardTitle>
              <CardDescription>
                Send rendered previews to the selected endpoint to add captions and suggested tags to search.
              </CardDescription>
            </div>
            <Switch aria-label="Enable thumbnail captions" checked={aiVisionEnabled} onCheckedChange={setAiVisionEnabled} disabled={!aiEnabled} />
          </div>
          {aiEnabled && aiVisionEnabled && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Caption provider">
                <Select value={aiVisionProvider} onValueChange={(value) => {
                  const next = value as AiVisionProvider;
                  setAiVisionProvider(next);
                  if (WorkspaceCaptionProviderSchema.safeParse(next).success || captionKeyProvider.success) setAiVisionModel("");
                }}>
                  <SelectTrigger aria-label="Caption provider"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ollama">Ollama</SelectItem>
                    <SelectItem value="openai_compatible">OpenAI-compatible endpoint</SelectItem>
                    {WorkspaceCaptionProviderSchema.options.map(provider => (
                      <SelectItem key={provider} value={provider}>{WORKSPACE_KEY_PROVIDER_NAMES[provider]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Vision model">
                <Input
                  aria-label="Vision model"
                  spellCheck={false}
                  value={aiVisionModel}
                  onChange={(e) => setAiVisionModel(e.target.value)}
                  maxLength={120}
                />
              </Field>
              <p className="text-xs text-muted-foreground sm:col-span-2">
                {captionKeyProvider.success
                  ? `Save a ${WORKSPACE_KEY_PROVIDER_NAMES[captionKeyProvider.data]} key below. Enter a model that accepts images.`
                  : "The server operator sets the endpoint."} Save this configuration to caption newly rendered previews.
              </p>
            </div>
          )}
        </CardContent>
        <CardContent>
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle>Jev thumbnail matching</CardTitle>
              <CardDescription>
                Allow duplicate review to send two selected previews to TypeSafe on request. The server requires a TypeSafe API key.
              </CardDescription>
            </div>
            <Switch
              aria-label="Enable Jev thumbnail matching"
              checked={jevThumbnailMatchingEnabled}
              onCheckedChange={setJevThumbnailMatchingEnabled}
              disabled={!aiEnabled || !canManageAi}
            />
          </div>
        </CardContent>
        <CardContent>
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle>Jev creator matching</CardTitle>
              <CardDescription>
                Allow TypeSafe to compare names and supported platform profiles for selected creators.
              </CardDescription>
            </div>
            <Switch
              aria-label="Enable Jev creator matching"
              checked={jevCreatorMatchingEnabled}
              onCheckedChange={setJevCreatorMatchingEnabled}
              disabled={!aiEnabled || !canManageAi}
            />
          </div>
        </CardContent>
        <CardContent>
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle>Jev pack classification</CardTitle>
              <CardDescription>
                Send names, relative paths, and up to six rendered previews from a Model Set page to TypeSafe on request.
              </CardDescription>
            </div>
            <Switch
              aria-label="Enable Jev pack classification"
              checked={jevPackClassificationEnabled}
              onCheckedChange={setJevPackClassificationEnabled}
              disabled={!aiEnabled || !canManageAi}
            />
          </div>
        </CardContent>
        <CardContent>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <CardTitle>Jev license review</CardTitle>
              <CardDescription>
                Send passages, links, and dates to TypeSafe when you request a review. Hub saves the request and answers.
                The server requires a TypeSafe key and <code>ENMESH_TYPESAFE_LICENSE_TRIAGE=true</code>.
              </CardDescription>
            </div>
            <Switch
              aria-label="Enable Jev license review"
              checked={jevLicenseTriageEnabled}
              onCheckedChange={setJevLicenseTriageEnabled}
              disabled={!aiEnabled || !canManageAi}
            />
          </div>
        </CardContent>
        <CardFooter>
          <div className="flex items-center gap-2">
            <Badge tone={aiEnabled ? "success" : "neutral"}>
              {aiEnabled ? "Workspace AI enabled" : "Disabled"}
            </Badge>
          </div>
          <Button size="sm" onClick={() => saveAi.mutate()} disabled={!canManageAi || saveAi.isPending || (aiEnabled && aiVisionEnabled && !aiVisionModel.trim())}>
            {saveAi.isPending ? "Saving…" : "Save AI Config"}
          </Button>
        </CardFooter>
      </Card>
      {canManageAi && workspaceId && <WorkspaceProviderKeys key={workspaceId} orgId={workspaceId} />}
      {canManageAi && wsQuery.data?.settings.aiEnabled && savedCloudProvider && !hasSearchKey && providerKeys.isSuccess && (
        <p className="text-xs text-muted-foreground">Save a key for the selected search provider before updating its index.</p>
      )}
      {captionsEnabled && savedCaptionKeyProvider.success && !hasCaptionKey && providerKeys.isSuccess && (
        <p className="text-xs text-muted-foreground">Save a key for the selected caption provider before you queue captions.</p>
      )}
      {canQueueCaptions && workspaceId && (
        <Button variant="outline" size="sm" onClick={() => queueCaptions.mutate(workspaceId)} disabled={queueCaptions.isPending}>
          {queueCaptions.isPending ? "Queueing captions…" : "Queue captions for existing thumbnails"}
        </Button>
      )}
      {canIndex && workspaceId && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => indexSearch.mutate(workspaceId)} disabled={indexSearch.isPending}>
            {indexSearch.isPending ? "Indexing files…" : "Update search index"}
          </Button>
          {indexSearch.isPending && (
            <Button variant="ghost" size="sm" onClick={() => indexController.current?.abort()}>
              Stop indexing
            </Button>
          )}
        </div>
      )}
    </>
  );
}

// =============================================================================
// 6. Connected Suite & Fleet Integrations (Printbuddy, Enmesh Studio, Spoolman)
// =============================================================================

function IntegrationsSection({ onNotify }: { onNotify: (m: string) => void }) {
  const queryClient = useQueryClient();
  const listQuery = useQuery({ queryKey: ["integrations"], queryFn: api.listIntegrations });

  const [kind, setKind] = useState<IntegrationKind>("printbuddy");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  const createMutation = useMutation({
    mutationFn: () =>
      api.createIntegration({
        kind,
        name: name || (kind === "printbuddy" ? "Printbuddy Fleet" : kind === "enmesh_studio" ? "Enmesh Studio" : "Custom Webhook"),
        baseUrl,
        apiKey: apiKey || undefined,
        enabled: true,
      }),
    onSuccess: () => {
      setName("");
      setBaseUrl("");
      setApiKey("");
      void queryClient.invalidateQueries({ queryKey: ["integrations"] });
      onNotify("Integration connected");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteIntegration(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["integrations"] });
      onNotify("Integration removed");
    },
  });

  const testMutation = useMutation({
    mutationFn: (id: string) => api.testIntegration(id),
    onSuccess: (res, id) => {
      setTestResults((prev) => ({ ...prev, [id]: { ok: res.ok, message: res.message } }));
      onNotify(res.ok ? res.message : `Test failed: ${res.message}`);
    },
  });

  const items = listQuery.data?.items ?? [];

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Connected Integrations
        </h2>
        <p className="text-xs text-muted-foreground mt-1">
          Connect Printbuddy and Enmesh Studio here. To import spools from Spoolman, open the Filament Library.
        </p>
      </div>

      {items.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Active Connections ({items.length})</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2.5">
            {items.map((conn) => {
              const probe = testResults[conn.id];
              return (
                <div
                  key={conn.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-border bg-background/60 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">{conn.name}</span>
                      <Badge tone="accent">{conn.kind.replace("_", " ")}</Badge>
                      {conn.apiKeyConfigured && <Badge tone="neutral">API key set</Badge>}
                    </div>
                    <p className="text-[11px] text-muted-foreground font-mono truncate mt-0.5">
                      {conn.baseUrl}
                    </p>
                    {probe && (
                      <p
                        className={`text-[11px] mt-1 ${probe.ok ? "text-emerald-400" : "text-destructive"}`}
                      >
                        {probe.message}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => testMutation.mutate(conn.id)}
                      disabled={testMutation.isPending}
                    >
                      <Zap className="size-3.5" aria-hidden="true" />
                      Test
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove ${conn.name}`}
                      onClick={() => deleteMutation.mutate(conn.id)}
                    >
                      <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
        >
          <CardHeader>
            <CardTitle>Add Integration</CardTitle>
            <CardDescription>
              Redirects are disabled when probing or pushing API keys for origin safety.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Service type">
                <Select value={kind} onValueChange={(v) => setKind(v as IntegrationKind)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="printbuddy">Printbuddy (Fleet &amp; Slicer)</SelectItem>
                      <SelectItem value="enmesh_studio">Enmesh Studio (CAD Workbench)</SelectItem>
                      <SelectItem value="webhook">Custom Webhook</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Display name">
                <Input
                  required
                  placeholder="Workshop Printbuddy…"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Base URL">
                <Input
                  type="url"
                  required
                  spellCheck={false}
                  placeholder="https://printbuddy.home.arpa…"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              </Field>
              <Field label="API key (optional)">
                <Input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="bb_…"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
              </Field>
            </div>
          </CardContent>
          <CardFooter>
            <span className="text-xs text-muted-foreground">
              Secrets are stored server-side and never returned in listings.
            </span>
            <Button type="submit" size="sm" disabled={createMutation.isPending}>
              {createMutation.isPending ? "Saving…" : "Save Integration"}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </>
  );
}

// =============================================================================
// 7. Scoped Revocable API Keys (Enmesh Capture, Printbuddy, Studio, MCP)
// =============================================================================

function ApiKeysSection({ onNotify }: { onNotify: (m: string) => void }) {
  const queryClient = useQueryClient();
  const keysQuery = useQuery({ queryKey: ["api-keys"], queryFn: api.listApiKeys });

  const [name, setName] = useState("");
  const [scopePreset, setScopePreset] = useState("read_write");
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const createKey = useMutation({
    mutationFn: () => {
      const presets: Record<string, string[]> = {
        nas: [NAS_SYNC_SCOPE],
        capture: [CAPTURE_SCOPE],
        captureProjects: [CAPTURE_SCOPE, CAPTURE_PROJECTS_SCOPE],
        read_only: ["read"],
        studio_upload: ["upload", "write"],
        read_write: ["read", "write", "upload"],
      };
      return api.createApiKey(name, presets[scopePreset]!);
    },
    onSuccess: (created) => {
      setName("");
      setRevealedKey(created.key);
      setCopied(false);
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
      onNotify("API key created");
    },
    onError: error => onNotify(error.message),
  });

  const revokeKey = useMutation({
    mutationFn: (id: string) => api.revokeApiKey(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
      onNotify("API key revoked");
    },
  });

  const keys = keysQuery.data?.items ?? [];

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">API Keys</h2>
        <p className="text-xs text-muted-foreground mt-1">
          Issue workspace-scoped <code>enm_</code> tokens for Enmesh Capture, Printbuddy browse/pull,
          Enmesh Studio revision ingest, or MCP clients.
        </p>
      </div>

      {revealedKey && (
        <Card className="border-primary/40 bg-primary/8">
          <CardHeader>
            <CardTitle>Copy your new API key now</CardTitle>
            <CardDescription>
              For security, the full token is only displayed once.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex items-center gap-2">
            <code className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-xs font-mono text-foreground truncate">
              {revealedKey}
            </code>
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                await navigator.clipboard.writeText(revealedKey);
                setCopied(true);
                onNotify("API key copied to clipboard");
              }}
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createKey.mutate();
          }}
        >
          <CardHeader>
            <CardTitle>Create API Key</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Key label" htmlFor="apikey-name">
              <Input
                id="apikey-name"
                required
                placeholder="Chrome Enmesh Capture…"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label="Permissions">
              <Select value={scopePreset} onValueChange={setScopePreset}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="read_write">Read, Write &amp; Upload</SelectItem>
                    <SelectItem value="capture">Enmesh Capture only</SelectItem>
                    <SelectItem value="captureProjects">Enmesh Capture with project search</SelectItem>
                    <SelectItem value="nas">NAS sync only</SelectItem>
                    <SelectItem value="studio_upload">Studio Upload (Manyfold &amp; Ingest)</SelectItem>
                    <SelectItem value="read_only">Read Only (Printbuddy Browse)</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </CardContent>
          <CardFooter>
            <span className="text-xs text-muted-foreground">
              {scopePreset === "nas"
                ? "Use the library name for the key label. Pair this key with one folder in Enmesh NAS. Hub receives details and previews. Originals stay on the NAS."
                : scopePreset === "captureProjects"
                ? "Capture can search Model Set names for the same Printables or MakerWorld project in this workspace."
                : <>Send via <code>X-API-Key</code> or <code>Authorization: Bearer</code>.</>}
            </span>
            <Button type="submit" size="sm" disabled={createKey.isPending}>
              {createKey.isPending ? "Creating…" : "Create API Key"}
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Active Keys ({keys.length})</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {keys.length === 0 ? (
            <p className="text-xs text-muted-foreground">No API keys created for this workspace.</p>
          ) : (
            keys.map((k) => (
              <div
                key={k.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background/60 px-3 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-foreground">{k.name}</span>
                    <code className="text-[11px] font-mono text-muted-foreground">
                      {k.keyPrefix}…
                    </code>
                    {k.scopes.map((s) => (
                      <Badge key={s} tone="neutral">
                        {s}
                      </Badge>
                    ))}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Created{" "}
                    {new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
                      new Date(k.createdAt),
                    )}
                    {k.lastUsedAt
                      ? ` · Last used ${new Intl.DateTimeFormat(undefined, {
                          dateStyle: "short",
                          timeStyle: "short",
                        }).format(new Date(k.lastUsedAt))}`
                      : " · Never used"}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => revokeKey.mutate(k.id)}
                  disabled={revokeKey.isPending}
                >
                  Revoke
                </Button>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </>
  );
}
