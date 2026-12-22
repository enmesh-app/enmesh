import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ModelSetSources, modelSetLink } from "./components/ModelSetSources.js";
import {
  UserPreferencesSchema,
  getUsageRightsOption,
  type LiveEvent,
  type UserPreferences,
} from "@enmesh/shared";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@enmesh/ui";
import {
  Activity,
  Archive,
  ArrowUpDown,
  Box,
  Check,
  ChevronsUpDown,
  ExternalLink,
  FileText,
  FolderOpen,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  Layers,
  LogOut,
  Menu,
  Moon,
  Plus,
  Printer,
  CircleDot,
  Scale,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  Tag,
  Upload,
  User,
  Users,
  X,
} from "lucide-react";
import { ProjectBatch } from "./components/ProjectBatch.js";
import { BulkFileEditor, SmartCollectionForm } from "./components/CatalogTools.js";
import { DuplicateReview } from "./components/DuplicateReview.js";
import { AuthScreen } from "./components/AuthScreen.js";
import { FileDetailDrawer } from "./components/FileDetailDrawer.js";
import { ModelSetModal } from "./components/ModelSetModal.js";
import { SettingsView, type SettingsSection } from "./components/SettingsView.js";
import { SetupWizard } from "./components/SetupWizard.js";
import { SuiteSwitcher } from "./components/SuiteSwitcher.js";
import { FilamentLibrary } from "./components/printing/FilamentLibrary.js";
import { PrintHistory } from "./components/printing/PrintHistory.js";
import { PrintQueueView } from "./components/printing/PrintQueueView.js";
import { QueueItemDialog, type QueueSource } from "./components/printing/QueueItemDialog.js";
import { SliceHistory } from "./components/SliceRevisions.js";
import { ProjectGuide } from "./components/ProjectGuide.js";
import { Workshop } from "./components/printing/Workshop.js";
import { ReviewHandoff } from "./components/guide/ReviewHandoff.js";
import { reviewRequestId } from "./components/guide/studio-transfer.js";
import { PackRolesDialog } from "./components/PackRolesDialog.js";
import { WorkspaceHardware } from "./components/guide/Hardware.js";
import { RelinkDialog } from "./components/RelinkDialog.js";
import { PrintventoryDialog } from "./printventory/PrintventoryDialog.js";
import { StorageModal } from "./components/StorageModal.js";
import {
  ApiError,
  api,
  setActiveOrgId,
  subscribeLiveEvents,
  type FileEntryDto,
} from "./lib/api.js";

type ActiveTab = "duplicates" | "files" | "model-sets" | "settings" | "print-queue" | "filaments" | "workshop";

const FORMAT_FILTERS = ["stl", "3mf", "obj", "glb", "ply", "zip"] as const;
const DEFAULT_PREFS: UserPreferences = UserPreferencesSchema.parse({});

function getInitialModelSetId() {
  const url = new URL(window.location.href);
  const id = url.searchParams.get("modelSetId") ?? url.pathname.match(/^\/models\/([^/]+)$/)?.[1];
  return id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

function getInitialTab(): ActiveTab {
  if (typeof window === "undefined") return "files";
  const params = new URLSearchParams(window.location.search);
  const requestedTab = params.get("tab");
  if (requestedTab === "duplicates" || requestedTab === "model-sets" || requestedTab === "settings" ||
    requestedTab === "files" || requestedTab === "print-queue" || requestedTab === "filaments" || requestedTab === "workshop") {
    return requestedTab;
  }
  if (/^\/models\/[0-9a-f-]+$/i.test(window.location.pathname)) {
    return "model-sets";
  }
  return "files";
}

export function App() {
  const queryClient = useQueryClient();
  const [tab, setActiveTab] = useState<ActiveTab>(getInitialTab);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const navigationToggle = useRef<HTMLButtonElement>(null);
  function setTab(next: ActiveTab) {
    setActiveTab(next);
    setNavigationOpen(false);
  }
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("profile");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<string>("newest");
  const [sortInitialized, setSortInitialized] = useState(false);
  const [rightsFilter, setRightsFilter] = useState<string>("all");
  const [activeStorageId, setActiveStorageId] = useState<string | null>(null);
  const [archiveTrail, setArchiveTrail] = useState<FileEntryDto[]>([]);
  const [selectedFile, setSelectedFile] = useState<FileEntryDto | null>(null);
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [showCollectionForm, setShowCollectionForm] = useState(false);
  const [showBulkEditor, setShowBulkEditor] = useState(false);
  const [batch, setBatch] = useState<FileEntryDto[]>([]);
  const [checkedFileIds, setCheckedFileIds] = useState<string[]>([]);
  const [showRelink, setShowRelink] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showStorageModal, setShowStorageModal] = useState(false);
  const [showModelSetModal, setShowModelSetModal] = useState(false);
  const [queueSource, setQueueSource] = useState<QueueSource | null>(null);
  const [sliceTarget, setSliceTarget] = useState<{ id: string; name: string } | null>(null);
  const [guide, setGuide] = useState<{ id: string; name: string; orgId: string; buildId?: string }>();
  const [wall, setWall] = useState(false);
  const [reviewRequest, setReviewRequest] = useState(reviewRequestId);
  const [packTarget, setPackTarget] = useState<{ id: string; name: string } | null>(null);
  const [lastEvent, setLastEvent] = useState<LiveEvent | null>(null);
  const [currentOrgId, setCurrentOrgId] = useState<string | null>(null);
  const [focusedModelSetId, setFocusedModelSetId] = useState(getInitialModelSetId);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const gridParentRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(null), 3200);
  }, []);

  const setupQuery = useQuery({
    queryKey: ["setup-status"],
    queryFn: api.getSetupStatus,
  });

  const meQuery = useQuery({
    queryKey: ["auth-me", currentOrgId],
    queryFn: api.getMe,
    enabled: setupQuery.data?.initialized === true,
    retry: false,
  });
  const workspaceReady = currentOrgId !== null && meQuery.data?.activeOrgId === currentOrgId;

  const profileQuery = useQuery({
    queryKey: ["profile"],
    queryFn: api.getProfile,
    enabled: Boolean(meQuery.data),
  });

  const preferences = profileQuery.data?.preferences ?? DEFAULT_PREFS;

  // Apply theme preference (dark / light / system) to <html> and theme-color meta
  useEffect(() => {
    const applyTheme = () => {
      const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      const isDark =
        preferences.theme === "dark" || (preferences.theme === "system" && prefersDark);
      document.documentElement.classList.toggle("dark", isDark);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", isDark ? "#101216" : "#f5f6f8");
    };
    applyTheme();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", applyTheme);
    return () => mq.removeEventListener("change", applyTheme);
  }, [preferences.theme]);

  useEffect(() => {
    if (profileQuery.data?.preferences && !sortInitialized) {
      setSortBy(profileQuery.data.preferences.defaultSort);
      setSortInitialized(true);
    }
  }, [profileQuery.data?.preferences, sortInitialized]);

  const quickToggleTheme = useMutation({
    mutationFn: () => {
      const nextTheme = preferences.theme === "dark" ? "light" : "dark";
      return api.updatePreferences({ theme: nextTheme });
    },
    onSuccess: (res) => {
      queryClient.setQueryData(["profile"], (prev: unknown) =>
        prev ? { ...(prev as object), preferences: res.preferences } : prev,
      );
    },
  });

  useEffect(() => {
    if (!meQuery.data || currentOrgId) return;
    const requestedOrg = new URLSearchParams(window.location.search).get("org_id");
    const linkedOrg = meQuery.data.organizations.find((org) => org.id === requestedOrg);
    const orgId = linkedOrg?.id ?? meQuery.data.activeOrgId;
    setActiveOrgId(orgId);
    setCurrentOrgId(orgId);
  }, [meQuery.data, currentOrgId]);

  // Live SSE progress backed by PostgreSQL LISTEN/NOTIFY
  useEffect(() => {
    if (!workspaceReady) return;
    const unsubscribe = subscribeLiveEvents((evt) => {
      setLastEvent(evt);
      if (evt.type === "thumbnail.ready" || evt.type === "job.completed") {
        if (evt.fileEntryId) {
          void queryClient.invalidateQueries({ queryKey: ["file-detail", evt.fileEntryId] });
        }
        void queryClient.invalidateQueries({ queryKey: ["files"] });
        void queryClient.invalidateQueries({ queryKey: ["jobs"] });
        void queryClient.invalidateQueries({ queryKey: ["storage-sources"] });
      }
      if (evt.type === "hardware.changed") {
        void queryClient.invalidateQueries({ queryKey: ["hardware", currentOrgId] });
      }
      if (evt.type === "prints.changed") {
        void queryClient.invalidateQueries({ queryKey: ["print-runs", currentOrgId] });
        void queryClient.invalidateQueries({ queryKey: ["model-sets", currentOrgId] });
      }
    });
    return unsubscribe;
  }, [workspaceReady, currentOrgId, queryClient]);

  const activeArchive = archiveTrail.at(-1) ?? null;
  const [relevanceQuery, setRelevanceQuery] = useState(searchQuery);
  useEffect(() => {
    if (sortBy !== "relevance") {
      setRelevanceQuery(searchQuery);
      return;
    }
    const timer = window.setTimeout(() => setRelevanceQuery(searchQuery), 300);
    return () => window.clearTimeout(timer);
  }, [searchQuery, sortBy]);
  const fileSearchQuery = sortBy === "relevance" ? relevanceQuery : searchQuery;

  const filesQuery = useQuery({
    queryKey: [
      "files",
      currentOrgId,
      fileSearchQuery,
      sortBy,
      rightsFilter,
      activeStorageId,
      activeArchive?.id,
      collectionId,
    ],
    queryFn: () =>
      api.listFiles({
        q: fileSearchQuery,
        sort: sortBy,
        rights: rightsFilter,
        collectionId,
        storageSourceId: activeStorageId,
        parentArchiveId: activeArchive?.id ?? null,
      }),
    enabled: workspaceReady,
  });

  const recent = useQuery({ queryKey: ["recent-builds", currentOrgId], queryFn: api.recentBuilds,
    enabled: workspaceReady && tab === "model-sets" && !focusedModelSetId, refetchOnMount: "always" });
  const modelSetsQuery = useQuery({
    queryKey: ["model-sets", currentOrgId, searchQuery, rightsFilter, focusedModelSetId],
    queryFn: () => api.listModelSets({ q: searchQuery, rights: rightsFilter, modelSetId: focusedModelSetId }),
    enabled: workspaceReady,
  });

  const storageQuery = useQuery({
    queryKey: ["storage-sources", currentOrgId],
    queryFn: api.listStorageSources,
    enabled: workspaceReady,
  });

  const collectionsQuery = useQuery({
    queryKey: ["collections", currentOrgId],
    queryFn: api.listCollections,
    enabled: workspaceReady,
  });

  const tagsQuery = useQuery({
    queryKey: ["tags", currentOrgId],
    queryFn: api.listTags,
    enabled: workspaceReady,
  });

  const creatorsQuery = useQuery({
    queryKey: ["creators", currentOrgId],
    queryFn: api.listCreators,
    enabled: workspaceReady,
  });

  const jobsQuery = useQuery({
    queryKey: ["jobs", currentOrgId],
    queryFn: api.listJobs,
    enabled: workspaceReady,
  });

  const uploadMutation = useMutation({
    mutationFn: (files: FileList) =>
      Promise.all(Array.from(files).map((f) => api.uploadFile(f, "uploads"))),
    onSuccess: (uploaded) => {
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      notify(`Uploaded ${uploaded.length} file${uploaded.length === 1 ? "" : "s"} to Managed Inbox`);
    },
    onError: (err) => notify(`Upload failed: ${(err as Error).message}`),
  });

  const rawItems = filesQuery.data?.items ?? [];
  const items = useMemo(() => {
    if (activeArchive || preferences.showArchiveContentsInline || searchQuery.trim().length > 0) {
      return rawItems;
    }
    return rawItems.filter((item) => !item.parentArchiveId);
  }, [rawItems, activeArchive, preferences.showArchiveContentsInline, searchQuery]);

  const selectedProjects = rawItems.filter(item => checkedFileIds.includes(item.id) && !item.nasSeenIn && item.format === "3mf" && !/\.gcode\.3mf$/i.test(item.filename));
  const columns =
    preferences.gridDensity === "compact" ? 5 : preferences.gridDensity === "spacious" ? 3 : 4;

  const gridColsClass =
    columns === 5
      ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5"
      : columns === 3
        ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
        : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4";

  const rows = useMemo(() => {
    const chunked: FileEntryDto[][] = [];
    for (let i = 0; i < items.length; i += columns) {
      chunked.push(items.slice(i, i + columns));
    }
    return chunked;
  }, [items, columns]);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => gridParentRef.current,
    estimateSize: () => (columns === 5 ? 228 : columns === 3 ? 296 : 256),
    overscan: 4,
  });

  const openSettings = (sec: SettingsSection) => {
    setSettingsSection(sec);
    setTab("settings");
  };

  const switchOrg = (orgId: string) => {
    setActiveOrgId(orgId);
    setCurrentOrgId(orgId);
    setArchiveTrail([]);
    setFocusedModelSetId(null);
    setQueueSource(null);
    setSliceTarget(null);
    setPackTarget(null);
    setSelectedFile(null);
    setActiveStorageId(null);
    setBatch([]);
    setCheckedFileIds([]);
    setCollectionId(null);
    setShowCollectionForm(false);
    setShowBulkEditor(false);
    void queryClient.invalidateQueries();
  };

  // Loading / Error / Setup Wizard / Auth Gates
  if (setupQuery.isLoading) {
    return (
      <div className="h-screen flex items-center justify-center bg-background text-muted-foreground text-sm">
        Connecting to Enmesh…
      </div>
    );
  }

  if (setupQuery.isError) {
    return (
      <div className="h-screen flex items-center justify-center bg-background text-foreground p-6">
        <div className="max-w-md w-full rounded-xl border border-border bg-card p-6 flex flex-col items-center gap-3 text-center">
          <h1 className="text-base font-semibold">Unable to reach Enmesh API</h1>
          <p className="text-xs text-muted-foreground">
            {(setupQuery.error as Error)?.message || "API request failed"}
          </p>
          <Button size="sm" onClick={() => void setupQuery.refetch()}>
            Retry Connection
          </Button>
        </div>
      </div>
    );
  }

  if (setupQuery.data && !setupQuery.data.initialized) {
    return (
      <SetupWizard
        status={setupQuery.data}
        onComplete={() => {
          void queryClient.invalidateQueries({ queryKey: ["setup-status"] });
          void queryClient.invalidateQueries({ queryKey: ["auth-me"] });
        }}
      />
    );
  }

  if (meQuery.isError && (meQuery.error as ApiError).status === 401) {
    return (
      <AuthScreen
        trustedProxyHeaders={setupQuery.data?.trustedProxyHeaders ?? false}
        onSignedIn={() => {
          void queryClient.invalidateQueries({ queryKey: ["auth-me"] });
        }}
      />
    );
  }

  if (!meQuery.data) {
    return (
      <div className="h-screen flex items-center justify-center bg-background text-muted-foreground text-sm">
        Loading workspace…
      </div>
    );
  }

  const me = meQuery.data;
  const activeOrg =
    me.organizations.find((o) => o.id === (currentOrgId ?? me.activeOrgId)) ??
    me.organizations[0];
  const sources = storageQuery.data?.items ?? [];
  const jobs = jobsQuery.data?.items ?? [];
  const runningJobs = jobs.filter((j) => j.status === "running" || j.status === "queued").length;

  const userInitials = (profileQuery.data?.user.name ?? me.user.name)
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const toggleFormatToken = (fmt: string) => {
    const token = `format:${fmt}`;
    setSearchQuery((prev) =>
      prev.includes(token) ? prev.replace(token, "").trim() : `${prev} ${token}`.trim(),
    );
  };

  const toggleCheck = (id: string) => {
    setCheckedFileIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const collapsed = navigationOpen ? "" : "max-md:hidden";

  return (
    <div className="h-dvh flex max-md:flex-col bg-background text-foreground overflow-hidden">
      {/* Left Sidebar */}
      <aside className="w-full max-md:max-h-[75dvh] md:w-64 shrink-0 md:border-r border-border bg-card flex flex-col"
        style={tab === "workshop" && wall ? { display: "none" } : undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape" && navigationOpen && !event.defaultPrevented) {
            setNavigationOpen(false);
            navigationToggle.current?.focus();
          }
        }}>
        {/* Brand & Radix Workspace Switcher */}
        <div className="p-3.5 max-md:py-2 border-b border-border flex flex-col gap-3">
          <div className="flex items-center">
            <SuiteSwitcher studio={me.companionUrls.studio} />
            <Button
              variant="ghost"
              size="icon"
              className="ml-auto"
              onClick={() => quickToggleTheme.mutate()}
              aria-label="Toggle color theme"
              title={preferences.theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            >
              {preferences.theme === "dark" ? (
                <Sun className="size-3.5" aria-hidden="true" />
              ) : (
                <Moon className="size-3.5" aria-hidden="true" />
              )}
            </Button>
            <Button ref={navigationToggle} variant="ghost" size="icon" className="md:hidden"
              aria-label="Hub navigation" aria-expanded={navigationOpen} aria-controls="hub-navigation"
              onClick={(event) => {
                // Keep Escape inside the sidebar even when a click leaves focus elsewhere.
                event.currentTarget.focus({ preventScroll: true });
                setNavigationOpen(open => !open);
              }}>
              {navigationOpen ? <X className="size-4" aria-hidden="true" /> : <Menu className="size-4" aria-hidden="true" />}
            </Button>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Switch workspace"
                className={`w-full flex items-center justify-between gap-2 rounded-lg border border-border bg-background/70 px-2.5 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer ${collapsed}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="size-6 rounded-md bg-primary/15 border border-primary/25 text-primary text-[11px] font-semibold flex items-center justify-center shrink-0">
                    {(activeOrg?.name ?? "W").slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground truncate">
                      {activeOrg?.name ?? "Workspace"}
                    </p>
                    <p className="text-[10px] text-muted-foreground capitalize">
                      {activeOrg?.role ?? "member"}
                    </p>
                  </div>
                </div>
                <ChevronsUpDown className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={currentOrgId ?? me.activeOrgId}
                onValueChange={switchOrg}
              >
                {me.organizations.map((org) => (
                  <DropdownMenuRadioItem key={org.id} value={org.id}>
                    <span className="truncate flex-1">{org.name}</span>
                    <span className="text-[10px] text-muted-foreground capitalize ml-2">
                      {org.role}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => openSettings("workspace")}>
                  <Plus className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>New Workspace…</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openSettings("workspace")}>
                  <Settings className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>Workspace Settings</span>
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Navigation */}
        <div id="hub-navigation" className={`flex-1 overflow-y-auto p-3 flex flex-col gap-5 text-xs ${collapsed}`}>
          <div className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => {
                setTab("files");
                setCollectionId(null);
                setActiveStorageId(null);
                setArchiveTrail([]);
              }}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === "files" && !activeStorageId && !collectionId
                  ? "bg-primary/12 text-primary font-medium"
                  : "hover:bg-accent text-muted-foreground hover:text-foreground"
              }`}
            >
              <span className="flex items-center gap-2">
                <FolderOpen className="size-3.5" aria-hidden="true" /> All Catalog Files
              </span>
              <span className="text-[11px] font-mono tabular-nums opacity-75">
                {filesQuery.data?.total ?? 0}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setTab("model-sets")}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === "model-sets"
                  ? "bg-primary/12 text-primary font-medium"
                  : "hover:bg-accent text-muted-foreground hover:text-foreground"
              }`}
            >
              <span className="flex items-center gap-2">
                <Layers className="size-3.5" aria-hidden="true" /> Virtual Model Sets
              </span>
              <span className="text-[11px] font-mono tabular-nums opacity-75">
                {modelSetsQuery.data?.items.length ?? 0}
              </span>
            </button>

            <button type="button" onClick={() => setTab("duplicates")}
              className={`flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-accent ${tab === "duplicates" ? "text-primary bg-primary/12" : "text-muted-foreground"}`}>
              <Scale className="size-3.5" aria-hidden="true" /> Duplicate Review
            </button>

            <button type="button" onClick={() => setTab("workshop")}
              className={`flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring ${tab === "workshop" ? "text-primary bg-primary/12" : "text-muted-foreground"}`}>
              <LayoutDashboard className="size-3.5" aria-hidden="true" /> Workshop
            </button>
            <button type="button" onClick={() => setTab("print-queue")}
              className={`flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring ${tab === "print-queue" ? "text-primary bg-primary/12" : "text-muted-foreground"}`}>
              <Printer className="size-3.5" aria-hidden="true" /> Print Queue
            </button>
            <button type="button" onClick={() => setTab("filaments")}
              className={`flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring ${tab === "filaments" ? "text-primary bg-primary/12" : "text-muted-foreground"}`}>
              <CircleDot className="size-3.5" aria-hidden="true" /> Filament Library
            </button>

            <button
              type="button"
              onClick={() => openSettings("preferences")}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === "settings"
                  ? "bg-primary/12 text-primary font-medium"
                  : "hover:bg-accent text-muted-foreground hover:text-foreground"
              }`}
            >
              <span className="flex items-center gap-2">
                <Settings className="size-3.5" aria-hidden="true" /> Settings &amp; Profile
              </span>
            </button>
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between px-2.5 text-muted-foreground">
              <span>Smart Collections</span>
              {activeOrg?.role !== "viewer" && <Button variant="ghost" size="icon" aria-label="Save Smart Collection"
                onClick={() => setShowCollectionForm(true)}><Plus className="size-3.5" aria-hidden="true" /></Button>}
            </div>
            {collectionsQuery.data?.items.filter(collection => collection.isSmart).map(collection => (
              <button key={collection.id} type="button" aria-pressed={collectionId === collection.id && tab === "files"}
                className="px-2.5 py-1.5 text-left truncate rounded-lg hover:bg-accent aria-pressed:bg-primary/12 aria-pressed:text-primary"
                onClick={() => {
                  setCollectionId(collection.id);
                  setTab("files");
                  setActiveStorageId(null);
                  setArchiveTrail([]);
                  setSearchQuery("");
                  setRightsFilter("all");
                  setCheckedFileIds([]);
                }}>{collection.name}</button>
            ))}
            {collectionsQuery.isError && <p className="px-2.5 text-muted-foreground">Could not load collections.</p>}
          </div>

          {/* Storage Sources */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between px-2.5 pb-0.5 text-[11px] font-medium text-muted-foreground">
              <span>Libraries</span>
              <button
                type="button"
                onClick={() => setShowStorageModal(true)}
                aria-label="Manage storage sources"
                className="rounded p-0.5 hover:bg-accent hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </button>
            </div>
            {sources.map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => {
                  setTab("files");
                  setCollectionId(null);
                  setActiveStorageId(activeStorageId === src.id ? null : src.id);
                  setArchiveTrail([]);
                }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  activeStorageId === src.id && tab === "files"
                    ? "bg-accent text-foreground font-medium"
                    : "hover:bg-accent/70 text-muted-foreground hover:text-foreground"
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <HardDrive className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{src.name}</span>
                </span>
                <span className="text-[11px] font-mono tabular-nums opacity-65">
                  {src.fileCount}
                </span>
              </button>
            ))}
          </div>

          {/* Creators & Tags */}
          {(creatorsQuery.data?.items.length ?? 0) > 0 && (
            <div className="flex flex-col gap-1">
              <div className="px-2.5 pb-0.5 text-[11px] font-medium text-muted-foreground flex items-center gap-1.5">
                <Users className="size-3" aria-hidden="true" /> Creators
              </div>
              {creatorsQuery.data!.items.slice(0, 8).map((cr) => (
                <button
                  key={cr.id}
                  type="button"
                  onClick={() => {
                    setTab("files");
                    setCollectionId(null);
                    setSearchQuery(`creator:"${cr.name}"`);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground truncate cursor-pointer"
                >
                  {cr.name}
                </button>
              ))}
            </div>
          )}

          {(tagsQuery.data?.items.length ?? 0) > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="px-2.5 text-[11px] font-medium text-muted-foreground flex items-center gap-1.5">
                <Tag className="size-3" aria-hidden="true" /> Tags
              </div>
              <div className="flex flex-wrap gap-1 px-2">
                {tagsQuery.data!.items.slice(0, 12).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setTab("files");
                      setCollectionId(null);
                      setSearchQuery(`tag:${t.name}`);
                    }}
                    className="cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Badge tone="neutral">#{t.name}</Badge>
                  </button>
                ))}
              </div>
            </div>
          )}

          {me.companionUrls.printbuddy && (
            <div className="flex flex-col gap-1 pt-3 border-t border-border">
              <div className="px-2.5 pb-0.5 text-[11px] font-medium text-muted-foreground">
                External tools
              </div>
              <a
                href={me.companionUrls.printbuddy}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground"
              >
                <span>Printbuddy</span>
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            </div>
          )}
        </div>

        {/* Bottom Worker Activity & Profile Menu */}
        <div className={`p-3 border-t border-border flex flex-col gap-2 ${collapsed}`}>
          <button
            type="button"
            onClick={() => setShowStorageModal(true)}
            className="w-full flex items-center justify-between rounded-lg border border-border bg-background/60 px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground hover:border-primary/40 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex items-center gap-1.5 truncate">
              <Activity
                className={`size-3.5 shrink-0 ${runningJobs > 0 ? "text-primary animate-pulse" : "text-emerald-500"}`}
                aria-hidden="true"
              />
              <span className="truncate">
                {lastEvent?.message ??
                  (runningJobs > 0 ? `${runningJobs} active jobs` : "Workers ready")}
              </span>
            </span>
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Open account menu"
                className="w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-accent transition-colors text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {profileQuery.data?.user.image ? (
                    <img
                      src={profileQuery.data.user.image}
                      alt={profileQuery.data.user.name}
                      width={28}
                      height={28}
                      className="size-7 rounded-lg object-cover border border-border shrink-0"
                    />
                  ) : (
                    <span className="size-7 rounded-lg bg-secondary border border-border text-foreground text-[11px] font-semibold flex items-center justify-center shrink-0">
                      {userInitials}
                    </span>
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground truncate">
                      {profileQuery.data?.user.name ?? me.user.name}
                    </p>
                    <p className="text-[10px] text-muted-foreground truncate">{me.user.email}</p>
                  </div>
                </div>
                <ChevronsUpDown className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-56">
              <DropdownMenuLabel>
                {me.user.isInstanceAdmin ? "Instance Admin" : "Account"}
              </DropdownMenuLabel>
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => openSettings("profile")}>
                  <User className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>Account &amp; Profile</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openSettings("preferences")}>
                  <SlidersHorizontal className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>Preferences &amp; 3D Viewer</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openSettings("api-keys")}>
                  <KeyRound className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>API Keys</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openSettings("workspace")}>
                  <Settings className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>Workspace Config</span>
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem
                  destructive
                  onSelect={async () => {
                    await api.signOut();
                    void queryClient.invalidateQueries({ queryKey: ["auth-me"] });
                  }}
                >
                  <LogOut className="size-3.5" aria-hidden="true" />
                  <span>Sign Out</span>
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>

      {/* Main Content Area */}
      {tab === "duplicates" ? (
        <DuplicateReview key={activeOrg?.id} orgId={activeOrg?.id ?? me.activeOrgId}
          canWrite={activeOrg?.role !== "viewer"} onBack={() => setTab("files")} />
      ) : tab === "workshop" ? (
        <Workshop key={me.activeOrgId} orgId={me.activeOrgId} wall={wall} setWall={setWall}
          canWrite={!!activeOrg && activeOrg.role !== "viewer"} onBack={() => setTab("files")} onQueue={() => setTab("print-queue")}
          onBuild={(id, buildId, name) => setGuide({ id, buildId, name, orgId: me.activeOrgId })} />
      ) : tab === "print-queue" ? (
        <PrintQueueView key={activeOrg?.id} orgId={activeOrg?.id ?? me.activeOrgId}
          studio={me.companionUrls.studio ?? null} defaultSlicer={preferences.defaultSlicer}
          onWorkshop={() => setTab("workshop")}
          canWrite={activeOrg?.role !== "viewer"} onBack={() => setTab("files")} onShowFilaments={() => setTab("filaments")} />
      ) : tab === "filaments" ? (
        <FilamentLibrary key={activeOrg?.id} orgId={activeOrg?.id ?? me.activeOrgId}
          canWrite={activeOrg?.role !== "viewer"} onShowQueue={() => setTab("print-queue")} />
      ) : tab === "settings" ? (
        <SettingsView
          initialSection={settingsSection}
          sources={sources}
          jobs={jobs}
          onBack={() => setTab("files")}
          onNotify={notify}
          onOrgCreated={(orgId) => {
            switchOrg(orgId);
            setTab("files");
          }}
        />
      ) : (
        <main className="flex-1 flex flex-col min-h-0 min-w-0 overflow-y-auto">
          {/* Top Catalog Toolbar */}
          <header className="px-3 sm:px-5 py-3 border-b border-border bg-card/80 backdrop-blur flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 max-sm:basis-full min-w-[220px]">
              <Search
                className="size-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <Input
                aria-label="Search catalog"
                className="pl-9"
                placeholder="Search models (format:3mf license:commercial -tag:unsupported)…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            {/* Format Quick-Filters */}
            <div className="hidden xl:flex items-center gap-1">
              {FORMAT_FILTERS.map((fmt) => {
                const active = searchQuery.includes(`format:${fmt}`);
                return (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => toggleFormatToken(fmt)}
                    className={`px-2 py-1 rounded-md text-[11px] font-mono uppercase border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      active
                        ? "bg-primary text-primary-foreground border-primary font-medium"
                        : "border-border bg-background/60 text-muted-foreground hover:text-foreground hover:bg-accent"
                    }`}
                  >
                    {fmt}
                  </button>
                );
              })}
            </div>

            {/* Usage Rights Filter Dropdown (Radix Select) */}
            <div className="w-44 max-sm:flex-1 max-sm:min-w-0">
              <Select value={rightsFilter} onValueChange={setRightsFilter}>
                <SelectTrigger size="sm" aria-label="Filter by usage rights" className="max-sm:gap-1 max-sm:px-2">
                  <span className="flex items-center gap-1.5 truncate">
                    <Scale className="size-3 text-muted-foreground shrink-0 max-sm:hidden" aria-hidden="true" />
                    <SelectValue />
                  </span>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">All Rights</SelectItem>
                    <SelectItem value="commercial_ready">Commercial Ready</SelectItem>
                    <SelectItem value="owned">Owned / Original</SelectItem>
                    <SelectItem value="licensed">Licensed (Held)</SelectItem>
                    <SelectItem value="personal_only">Personal Only</SelectItem>
                    <SelectItem value="third_party_exclusive">3rd-Party Exclusive</SelectItem>
                    <SelectItem value="unverified">Unverified</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>

            {/* Sort Dropdown (Radix Select) */}
            {tab === "files" && (
              <div className="w-40 max-sm:flex-1 max-sm:min-w-0">
                <Select value={sortBy} onValueChange={setSortBy}>
                  <SelectTrigger size="sm" aria-label="Sort catalog" className="max-sm:gap-1 max-sm:px-2">
                    <span className="flex items-center gap-1.5 truncate">
                      <ArrowUpDown className="size-3 text-muted-foreground shrink-0 max-sm:hidden" aria-hidden="true" />
                      <SelectValue />
                    </span>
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
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 max-sm:basis-full max-sm:[&>button]:flex-1">
              {tab === "files" && activeOrg?.role !== "viewer" && checkedFileIds.length > 0 && (
                <>
                {selectedProjects.length > 0 && <Button size="sm" variant="secondary" onClick={() => setBatch(selectedProjects)}>
                  Prepare 3MFs ({selectedProjects.length})
                </Button>}
                <Button size="sm" variant="secondary" onClick={() => setShowBulkEditor(true)}>Edit selected ({checkedFileIds.length})</Button>
                <Button size="sm" variant="secondary" onClick={() => setShowModelSetModal(true)}>
                  <Layers className="size-3.5" aria-hidden="true" />
                  Group ({checkedFileIds.length})
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setCheckedFileIds([])}>Clear selection</Button>
                </>
              )}
              <Button size="sm" variant="outline" onClick={() => setShowStorageModal(true)}>
                <HardDrive className="size-3.5" aria-hidden="true" />
                Libraries
              </Button>
              <Button
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadMutation.isPending}
              >
                <Upload className="size-3.5" aria-hidden="true" />
                {uploadMutation.isPending ? "Uploading…" : "Upload"}
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".stl,.3mf,.obj,.glb,.gltf,.ply,.zip,.step,.stp,.png,.jpg,.pdf"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    uploadMutation.mutate(e.target.files);
                    e.target.value = "";
                  }
                }}
              />
            </div>
          </header>

          {/* Archive Breadcrumb */}
          {archiveTrail.length > 0 && (
            <div className="px-5 py-2 border-b border-border bg-primary/8 flex items-center gap-2 text-xs">
              <Archive className="size-3.5 text-primary" aria-hidden="true" />
              <button
                type="button"
                onClick={() => setArchiveTrail([])}
                className="text-primary hover:underline cursor-pointer"
              >
                Catalog
              </button>
              {archiveTrail.map((arch, idx) => (
                <span key={arch.id} className="flex items-center gap-2">
                  <span className="text-muted-foreground">/</span>
                  <button
                    type="button"
                    onClick={() => setArchiveTrail((t) => t.slice(0, idx + 1))}
                    className="font-medium text-foreground hover:underline cursor-pointer"
                  >
                    {arch.filename}
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Main Workspace Canvas */}
          {tab === "files" ? (
            <div ref={gridParentRef} className="flex-1 overflow-y-auto p-5">
              {items.length === 0 ? (
                <div className="h-full min-h-[360px] flex flex-col items-center justify-center text-center gap-3.5 border border-dashed border-border rounded-2xl p-4 sm:p-10 bg-card/40">
                  <div className="size-12 rounded-xl bg-primary/12 text-primary flex items-center justify-center">
                    <Box className="size-6" aria-hidden="true" />
                  </div>
                  <div className="flex flex-col gap-1 max-w-md">
                    <h2 className="text-base font-semibold text-foreground">
                      Your 3D Parts Catalog is ready
                    </h2>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Upload <code>.stl</code>, <code>.3mf</code>, <code>.obj</code>,{" "}
                      <code>.glb</code>, <code>.ply</code>, or <code>.zip</code> packs to your
                      Managed Inbox, or attach a read-only NAS library to scan in place.
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center items-center gap-2">
                    <Button size="sm" onClick={() => fileInputRef.current?.click()}>
                      <Upload className="size-3.5" aria-hidden="true" /> Upload Models
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setShowStorageModal(true)}>
                      <HardDrive className="size-3.5" aria-hidden="true" /> Attach NAS / S3
                    </Button>
                  </div>
                </div>
              ) : (
                <div
                  style={{
                    height: `${rowVirtualizer.getTotalSize()}px`,
                    width: "100%",
                    position: "relative",
                  }}
                >
                  {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                    const rowItems = rows[virtualRow.index] ?? [];
                    return (
                      <div
                        key={virtualRow.key}
                        data-index={virtualRow.index}
                        ref={rowVirtualizer.measureElement}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                        className={`grid ${gridColsClass} gap-4 pb-4`}
                      >
                        {rowItems.map((item) => {
                          const checked = checkedFileIds.includes(item.id);
                          return (
                            <div
                              key={item.id}
                              className={`group relative rounded-xl border bg-card overflow-hidden transition-[border-color,box-shadow] duration-150 hover:border-primary/50 ${
                                checked ? "border-primary ring-1 ring-primary/40" : "border-border"
                              }`}
                            >
                              {/* Checkbox overlay */}
                              <button
                                type="button"
                                aria-label={
                                  checked ? `Deselect ${item.filename}` : `Select ${item.filename}`
                                }
                                onClick={() => toggleCheck(item.id)}
                                className={`absolute top-2.5 left-2.5 z-10 size-5 rounded-md border flex items-center justify-center transition-opacity cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                  checked
                                    ? "bg-primary border-primary text-primary-foreground opacity-100"
                                    : "bg-card/80 border-border text-transparent opacity-0 group-hover:opacity-100"
                                }`}
                              >
                                <Check className="size-3" aria-hidden="true" />
                              </button>

                              {/* Clickable Thumbnail + Info Button */}
                              <button
                                type="button"
                                onClick={() => {
                                  if (item.category === "archive" && !item.nasSeenIn) {
                                    setArchiveTrail((prev) => [...prev, item]);
                                  } else {
                                    setSelectedFile(item);
                                  }
                                }}
                                className="w-full text-left flex flex-col cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              >
                                <div className="relative aspect-[4/3] w-full bg-[#13161c] flex items-center justify-center overflow-hidden">
                                  {item.thumbnailKey ? (
                                    <img
                                      src={api.fileThumbnailUrl(item.id)}
                                      alt={item.filename}
                                      width={512}
                                      height={512}
                                      loading="lazy"
                                      className="w-full h-full object-contain p-1 transition-transform duration-200 group-hover:scale-[1.03]"
                                    />
                                  ) : item.category === "archive" &&
                                    item.archivePreviewIds &&
                                    item.archivePreviewIds.length > 0 ? (
                                    <div
                                      className={`w-full h-full grid gap-px bg-border/60 ${
                                        item.archivePreviewIds.length === 1
                                          ? "grid-cols-1"
                                          : "grid-cols-2"
                                      }`}
                                    >
                                      {item.archivePreviewIds.slice(0, 4).map((childId) => (
                                        <div
                                          key={childId}
                                          className="relative bg-[#13161c] overflow-hidden flex items-center justify-center"
                                        >
                                          <img
                                            src={api.fileThumbnailUrl(childId)}
                                            alt=""
                                            width={256}
                                            height={256}
                                            loading="lazy"
                                            className="w-full h-full object-contain p-1"
                                          />
                                        </div>
                                      ))}
                                    </div>
                                  ) : item.category === "archive" ? (
                                    <div className="flex flex-col items-center gap-2 text-primary/80">
                                      <Archive className="size-9" aria-hidden="true" />
                                      <span className="text-[11px] font-mono text-muted-foreground">
                                        Archive Pack
                                      </span>
                                    </div>
                                  ) : item.category === "document" ? (
                                    <div className="w-[74%] h-[82%] rounded-lg border border-white/10 bg-[#1a1f29] shadow-lg p-3.5 flex flex-col gap-2 text-left">
                                      <div className="flex items-center gap-1.5 text-[10px] font-mono text-primary">
                                        <FileText className="size-3 shrink-0" aria-hidden="true" />
                                        <span className="truncate">{item.filename}</span>
                                      </div>
                                      <div className="h-1.5 w-3/4 rounded-full bg-white/18" />
                                      <div className="h-1 w-full rounded-full bg-white/10" />
                                      <div className="h-1 w-5/6 rounded-full bg-white/10" />
                                      <div className="h-1 w-2/3 rounded-full bg-white/10" />
                                      <div className="mt-auto pt-2 border-t border-white/8 flex items-center justify-between text-[9px] font-mono text-muted-foreground">
                                        <span>Companion Doc</span>
                                        <span className="uppercase">{item.format}</span>
                                      </div>
                                    </div>
                                  ) : (
                                    <Box
                                      className="size-10 text-muted-foreground/40"
                                      aria-hidden="true"
                                    />
                                  )}

                                  <div className="absolute top-2.5 right-2.5 flex items-center gap-1">
                                    <Badge
                                      tone="accent"
                                      className="uppercase font-mono backdrop-blur bg-[#111318]/85 border-white/10"
                                    >
                                      {item.format}
                                    </Badge>
                                    {item.plateCount && item.plateCount > 1 && (
                                      <Badge
                                        tone="neutral"
                                        className="bg-[#111318]/85 border-white/10 text-zinc-200"
                                      >
                                        {item.plateCount}P
                                      </Badge>
                                    )}
                                  </div>

                                  {item.usageRights && item.usageRights !== "unverified" && (() => {
                                    const r = getUsageRightsOption(item.usageRights);
                                    return (
                                      <Badge
                                        tone={r.tone}
                                        title={
                                          item.rightsHolder
                                            ? `${r.label} — Holder: ${item.rightsHolder}`
                                            : r.label
                                        }
                                        className="absolute bottom-2.5 left-2.5 backdrop-blur bg-[#111318]/90"
                                      >
                                        {r.shortLabel}
                                      </Badge>
                                    );
                                  })()}
                                </div>

                                <div className="w-full min-w-0 p-3 flex flex-col gap-1">
                                  <p className="text-xs font-medium truncate text-foreground">
                                    {item.filename}
                                  </p>
                                  <div className="flex items-center justify-between text-[11px] text-muted-foreground font-mono tabular-nums">
                                    <span className="truncate">
                                      {item.nasSeenIn ? "NAS · catalog only" : item.extractedMetaJson.gcode && item.extractedMetaJson.gcode.sha256 === item.sha256
                                        ? `${item.extractedMetaJson.gcode.layerCount} layers`
                                        : item.dimensionsMm
                                          ? `${Math.round(item.dimensionsMm.x)}×${Math.round(item.dimensionsMm.y)}×${Math.round(item.dimensionsMm.z)} mm`
                                          : item.category === "archive"
                                            ? `${item.extractedMetaJson.archiveMemberCount ?? "?"} entries`
                                            : item.category === "document"
                                              ? "Document"
                                              : item.category === "media"
                                                ? "Media"
                                                : "Indexing…"}
                                    </span>
                                    <span className="shrink-0 ml-2">
                                      {item.sizeBytes < 1024
                                        ? `${item.sizeBytes} B`
                                        : `${(item.sizeBytes / 1024).toFixed(0)} KB`}
                                    </span>
                                  </div>
                                </div>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            /* Virtual Model Sets View */
            <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-foreground">Virtual Model Sets</h2>
                  <p className="text-xs text-muted-foreground">
                    Cross-folder and cross-archive multi-part groupings without moving files on
                    disk.
                  </p>
                </div>
                {focusedModelSetId ? (
                  <Button size="sm" variant="outline" onClick={() => setFocusedModelSetId(null)}>
                    All Model Sets
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => setShowModelSetModal(true)}>
                    <Plus className="size-3.5" aria-hidden="true" /> New Model Set
                  </Button>
                )}
              </div>

              {!focusedModelSetId && activeOrg && <WorkspaceHardware key={activeOrg.id} orgId={activeOrg.id} canWrite={activeOrg.role !== "viewer"} />}
              {!focusedModelSetId && !!recent.data?.items.length && (
                <section className="shrink-0">
                  <h3 className="mb-2 text-sm font-medium">Resume a build</h3>
                  <div className="grid max-h-44 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                    {recent.data.items.map(row =>
                      <Button key={row.id + row.buildId} variant="outline" className="h-auto min-w-0 justify-start p-3 text-left"
                        onClick={() => setGuide({ ...row, orgId: me.activeOrgId })}>
                        <span className="min-w-0 truncate">{row.title} · {row.name}</span>
                      </Button>)}
                  </div>
                </section>
              )}
              {focusedModelSetId && !modelSetsQuery.data ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {modelSetsQuery.isError ? "Unable to load Model Set." : "Loading Model Set…"}
                </p>
              ) : focusedModelSetId && modelSetsQuery.data?.items.length === 0 ? (
                <p role="status" className="text-sm text-muted-foreground">Model Set unavailable.</p>
              ) : (modelSetsQuery.data?.items.length ?? 0) === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-card/40 p-10 text-center flex flex-col items-center gap-2">
                  <Layers className="size-7 text-muted-foreground" aria-hidden="true" />
                  <p className="text-sm font-medium text-foreground">No Model Sets yet</p>
                  <p className="text-xs text-muted-foreground max-w-sm">
                    Select one or more files in the catalog and click Group, or create a new Model
                    Set to track creator attribution and commercial print rights.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {(modelSetsQuery.data?.items ?? []).map((ms) => {
                    const r = getUsageRightsOption(ms.usageRights);
                    return (
                      <div
                        key={ms.id}
                        className="rounded-xl border border-border bg-card p-4 flex flex-col gap-2.5"
                      >
                        {ms.coverThumbnailKey && currentOrgId && (
                          <img
                            src={api.modelSetCoverUrl(ms.id, currentOrgId)}
                            alt=""
                            loading="lazy"
                            className="aspect-video w-full rounded-lg bg-muted object-contain"
                          />
                        )}
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold text-foreground min-w-0">
                            <a className="hover:text-primary underline-offset-2 hover:underline break-words" href={modelSetLink(ms.id, currentOrgId ?? me.activeOrgId)}>{ms.name}</a>
                          </h3>
                          <Badge tone={r.tone}>{r.shortLabel}</Badge>
                        </div>
                        {ms.rightsHolder && (
                          <p className="text-[11px] text-muted-foreground">
                            Rights holder: <span className="text-foreground">{ms.rightsHolder}</span>
                          </p>
                        )}
                        {ms.description && (
                          <p className="text-xs text-muted-foreground line-clamp-2">
                            {ms.description}
                          </p>
                        )}
                        <ModelSetSources modelSet={ms} orgId={currentOrgId ?? me.activeOrgId} />
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1 tabular-nums">
                          <span>{ms.itemCount} linked files</span>
                          <span>{ms.creatorName ?? "No creator"}</span>
                        </div>
                        {ms.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {ms.tags.map((t) => (
                              <Badge key={t} tone="neutral">
                                #{t}
                              </Badge>
                            ))}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" onClick={() => setGuide({ id: ms.id, name: ms.name, orgId: me.activeOrgId })}>Build guide</Button>
                          <Button variant="outline" size="sm" onClick={() => setPackTarget({ id: ms.id, name: ms.name })}>Pack roles</Button>
                          <Button variant="outline" size="sm" onClick={() => setSliceTarget(ms)}>Slices</Button>
                          {activeOrg?.role !== "viewer" &&
                            <Button variant="outline" size="sm"
                              onClick={() => setQueueSource({ modelSetId: ms.id, name: ms.name })}>Add to queue</Button>}
                        </div>
                        <PrintHistory orgId={activeOrg?.id ?? me.activeOrgId}
                          target={{ modelSetId: ms.id }} stats={ms.printStats} canWrite={activeOrg?.role !== "viewer"} />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </main>
      )}

      {/* Drawers & Dialogs */}
      {selectedFile && (
        <FileDetailDrawer
          file={selectedFile}
          canWrite={activeOrg?.role !== "viewer"}
          preferences={preferences}
          onClose={() => setSelectedFile(null)}
          onSelectChild={(child) => setSelectedFile(child)}
          onNotify={notify}
          onQueue={(entry) => setQueueSource({ fileEntryId: entry.id, name: entry.filename })}
          onShowFilaments={() => { setSelectedFile(null); setTab("filaments"); }}
        />
      )}
      {queueSource && <QueueItemDialog orgId={activeOrg?.id ?? me.activeOrgId}
        source={queueSource} onClose={() => setQueueSource(null)} />}
      {sliceTarget && <SliceHistory orgId={activeOrg?.id ?? me.activeOrgId} target={sliceTarget}
        onClose={() => setSliceTarget(null)} onOpen={(file) => { setSliceTarget(null); setSelectedFile(file); }} />}
      {reviewRequest && workspaceReady && activeOrg && <ReviewHandoff key={activeOrg.id} requestId={reviewRequest}
        studio={me.companionUrls.studio} org={activeOrg} organizations={me.organizations} switchOrg={switchOrg}
        close={destination => {
          window.history.replaceState(null, "", window.location.pathname + window.location.search);
          setReviewRequest(undefined);
          if (destination) setGuide({ ...destination, orgId: activeOrg.id });
        }} />}
      {guide && guide.orgId === currentOrgId && <ProjectGuide canWrite={activeOrg?.role !== "viewer"}
        studio={me.companionUrls.studio} {...guide} onClose={() => setGuide(undefined)} />}
      {packTarget && <PackRolesDialog orgId={activeOrg?.id ?? me.activeOrgId}
        id={packTarget.id} name={packTarget.name} onClose={() => setPackTarget(null)} />}

      {showImport && activeOrg && activeOrg.role !== "viewer" && (
        <PrintventoryDialog key={activeOrg.id} orgId={activeOrg.id} sources={sources}
          initial={activeStorageId} close={() => setShowImport(false)} />
      )}
      {showRelink && activeOrg && activeOrg.role !== "viewer" && (
        <RelinkDialog key={activeOrg.id} orgId={activeOrg.id} sources={sources}
          initial={activeStorageId} close={() => setShowRelink(false)} />
      )}
      <StorageModal
        onRelink={activeOrg?.role === "viewer" ? undefined : () => {
          setShowStorageModal(false);
          setShowRelink(true);
        }}
        onImport={activeOrg?.role === "viewer" ? undefined : () => {
          setShowStorageModal(false);
          setShowImport(true);
        }}
        open={showStorageModal}
        sources={sources}
        jobs={jobs}
        onClose={() => setShowStorageModal(false)}
        onOpenFullSettings={() => openSettings("libraries")}
      />

      {showCollectionForm && <SmartCollectionForm
        query={[collectionsQuery.data?.items.find(collection => collection.id === collectionId)?.filterAstJson?.raw,
          searchQuery, rightsFilter !== "all" ? `rights:${rightsFilter}` : ""].filter(Boolean).join(" ")}
        onClose={() => setShowCollectionForm(false)}
        onSave={(id) => {
          setCollectionId(id);
          setTab("files");
          setActiveStorageId(null);
          setArchiveTrail([]);
          setSearchQuery("");
          setRightsFilter("all");
          setCheckedFileIds([]);
          setShowCollectionForm(false);
        }} />}
      {batch.length > 0 && <ProjectBatch files={batch} close={() => setBatch([])} />}
      {showBulkEditor && <BulkFileEditor ids={checkedFileIds} creators={creatorsQuery.data?.items ?? []}
        onClose={() => setShowBulkEditor(false)}
        onSave={() => {
          setShowBulkEditor(false);
          setCheckedFileIds([]);
          notify("Selected files updated");
        }} />}

      <ModelSetModal
        open={showModelSetModal}
        selectedFileIds={checkedFileIds}
        defaultLicenseSpdx={preferences.defaultLicenseSpdx}
        onClose={() => setShowModelSetModal(false)}
        onCreated={() => {
          setShowModelSetModal(false);
          setCheckedFileIds([]);
          setTab("model-sets");
          notify("Model Set created");
        }}
      />

      {/* Polite Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 rounded-xl border border-border bg-popover px-4 py-2.5 text-xs font-medium text-popover-foreground shadow-xl flex items-center gap-2"
        >
          <Check className="size-3.5 text-primary" aria-hidden="true" />
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
}
