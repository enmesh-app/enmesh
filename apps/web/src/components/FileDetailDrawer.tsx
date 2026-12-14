import { ProjectHandoff } from "./ProjectHandoff.js";
import { LayerPreview } from "./LayerPreview.js";
import { SliceLink } from "./SliceRevisions.js";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  LICENSE_TAXONOMY,
  SLICER_PROTOCOLS,
  USAGE_RIGHTS_OPTIONS,
  findLicenseDefinition,
  getUsageRightsOption,
  is3DViewableFormat,
  isGcodeFile,
  type PrintbuddyHandoffResponse,
  type ProjectSlicer,
  type SlicerId,
  type UsageRightsStatus,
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
  DropdownMenuTrigger,
  Field,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@enmesh/ui";
import {
  Archive,
  Box,
  ChevronDown,
  Download,
  ExternalLink,
  FileText,
  Layers,
  Scale,
  Send,
  X,
} from "lucide-react";
import { api, type FileEntryDto } from "../lib/api.js";
import { LicenseReviewPanel } from "./LicenseReviewPanel.js";
import { ThreeViewer } from "./ThreeViewer.js";
import { PlateFilamentAssignments } from "./printing/FilamentLibrary.js";
import { SourceRecord } from "../printventory/SourceRecord.js";
import { PrintHistory } from "./printing/PrintHistory.js";

interface Props {
  file: FileEntryDto;
  preferences: UserPreferences;
  canWrite?: boolean;
  onClose: () => void;
  onSelectChild: (child: FileEntryDto) => void;
  onNotify: (msg: string) => void;
  onQueue?: (entry: FileEntryDto) => void;
  onShowFilaments?: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDim(mm: number, unit: "mm" | "in"): string {
  if (unit === "in") return (mm / 25.4).toFixed(2);
  return String(Math.round(mm * 10) / 10);
}

function launchProtocolUri(uri: string) {
  const link = document.createElement("a");
  link.href = uri;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function FileDetailDrawer({ file, preferences, canWrite = true, onClose, onSelectChild, onNotify, onQueue, onShowFilaments }: Props) {
  const queryClient = useQueryClient();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented &&
        !document.querySelector('[role="dialog"][data-state="open"]')) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const detailQuery = useQuery({
    queryKey: ["file-detail", file.id],
    refetchInterval: ({ state }) => {
      const current = state.data?.entry ?? file;
      return !current.nasSeenIn && isGcodeFile(current) && current.extractedMetaJson.gcode?.sha256 !== current.sha256
        && state.dataUpdateCount < 12 ? 3000 : false;
    },
    queryFn: () => api.getFile(file.id),
  });

  const entry = detailQuery.data?.entry ?? file;
  const children = detailQuery.data?.children ?? [];

  const [usageRights, setUsageRights] = useState<UsageRightsStatus>(
    entry.usageRights ?? "unverified",
  );
  const [rightsHolder, setRightsHolder] = useState(entry.rightsHolder ?? "");
  const [licenseSpdx, setLicenseSpdx] = useState(entry.licenseSpdx ?? "UNKNOWN");
  const [licenseGrantUrl, setLicenseGrantUrl] = useState(entry.licenseGrantUrl ?? "");
  const [licenseExpiresAt, setLicenseExpiresAt] = useState(
    entry.licenseExpiresAt ? entry.licenseExpiresAt.slice(0, 10) : "",
  );

  useEffect(() => {
    setUsageRights(entry.usageRights ?? "unverified");
    setRightsHolder(entry.rightsHolder ?? "");
    setLicenseSpdx(entry.licenseSpdx ?? "UNKNOWN");
    setLicenseGrantUrl(entry.licenseGrantUrl ?? "");
    setLicenseExpiresAt(entry.licenseExpiresAt ? entry.licenseExpiresAt.slice(0, 10) : "");
  }, [
    entry.id,
    entry.usageRights,
    entry.rightsHolder,
    entry.licenseSpdx,
    entry.licenseGrantUrl,
    entry.licenseExpiresAt,
  ]);

  const saveRights = useMutation({
    mutationFn: () =>
      api.updateFile(entry.id, {
        usageRights,
        rightsHolder: rightsHolder.trim() || null,
        licenseSpdx,
        licenseGrantUrl: licenseGrantUrl.trim() || null,
        licenseExpiresAt: licenseExpiresAt ? new Date(licenseExpiresAt).toISOString() : null,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["file-detail", entry.id] });
      onNotify("Rights & license saved");
    },
  });

  const downloadUrl = api.fileDownloadUrl(entry.id);
  const remote = Boolean(entry.nasSeenIn);
  const isGcodeAsset = !remote && isGcodeFile(entry);
  const hasPreview = !remote && !isGcodeAsset && (is3DViewableFormat(entry.format) || Boolean(entry.extractedMetaJson.webDerivativeKey));
  const screenshots = useQuery({
    queryKey: ["screenshots", entry.id], queryFn: () => api.listScreenshots(entry.id),
    enabled: hasPreview,
  });
  const saveScreenshot = useMutation({
    mutationFn: (image: Blob) => api.saveScreenshot(entry.id, image),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["screenshots", entry.id] });
      onNotify("Screenshot saved");
    },
  });
  const isTextDocument = entry.format === "md" || entry.format === "txt";
  const isImageAsset = ["png", "jpg", "jpeg", "webp"].includes(entry.format);
  const canSendToPrintbuddy = is3DViewableFormat(entry.format) || isGcodeAsset;

  const [printbuddyResult, setPrintbuddyResult] = useState<PrintbuddyHandoffResponse | null>(null);

  useEffect(() => {
    setPrintbuddyResult(null);
  }, [entry.id]);

  const integrationsQuery = useQuery({
    queryKey: ["integrations"],
    queryFn: api.listIntegrations,
  });

  const printbuddyIntegration = integrationsQuery.data?.items.find(
    (conn) => conn.kind === "printbuddy" && conn.enabled,
  );

  const openInSlicer = useMutation({
    mutationFn: (slicerId: SlicerId) => api.createSlicerToken(entry.id, { slicer: slicerId }),
    onSuccess: (res, slicerId) => {
      if (res.slicerUri) {
        launchProtocolUri(res.slicerUri);
        const label = SLICER_PROTOCOLS.find((s) => s.id === slicerId)?.name ?? slicerId;
        onNotify(`Opening in ${label} (${res.format.toUpperCase()})`);
      }
    },
    onError: (err) => {
      onNotify((err as Error).message || "Failed to mint slicer download link");
    },
  });

  const [handoff, setHandoff] = useState<{ id: string; target: ProjectSlicer }>();
  const project = entry.format === "3mf" && !isGcodeAsset && !remote;
  function chooseSlicer(target: SlicerId) {
    if (project && target !== "cura") setHandoff({ id: entry.id, target });
    else openInSlicer.mutate(target);
  }

  const sendToPrintbuddy = useMutation({
    mutationFn: () =>
      api.handoffToPrintbuddy(entry.id, {
        integrationId: printbuddyIntegration?.id,
        addToQueue: isGcodeAsset,
      }),
    onSuccess: (res) => {
      setPrintbuddyResult(res);
      onNotify(
        res.reconciled
          ? `Verified existing file on ${res.integrationName}`
          : `Sent to ${res.integrationName} (SHA-256 verified)`,
      );
    },
    onError: (err) => {
      onNotify((err as Error).message || "Printbuddy handoff failed");
    },
  });

  const textPreviewQuery = useQuery({
    queryKey: ["file-text-preview", entry.id],
    queryFn: async () => {
      const res = await fetch(downloadUrl, { credentials: "include" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.text()).slice(0, 32_000);
    },
    enabled: !remote && isTextDocument,
  });

  const meta = entry.extractedMetaJson ?? {};
  const unit = preferences.measurementUnit;
  const primarySlicer =
    SLICER_PROTOCOLS.find((s) => s.id === preferences.defaultSlicer) ?? SLICER_PROTOCOLS[0]!;
  const prepare = project && primarySlicer.id !== "cura";
  const rightsMeta = getUsageRightsOption(entry.usageRights);
  const selectedRightsMeta = getUsageRightsOption(usageRights);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={entry.filename}
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl h-full bg-card border-l border-border flex flex-col overflow-hidden shadow-2xl overscroll-contain">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-border">
          <div className="min-w-0 flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="accent" className="uppercase font-mono">
                {entry.format}
              </Badge>
              {entry.usageRights !== "unverified" && (
                <Badge tone={rightsMeta.tone}>{rightsMeta.label}</Badge>
              )}
              {entry.rightsHolder && (
                <Badge tone="neutral">Holder: {entry.rightsHolder}</Badge>
              )}
              {entry.plateCount && entry.plateCount > 1 && (
                <Badge tone="neutral">{entry.plateCount} Plates</Badge>
              )}
              {meta.partCount && meta.partCount > 1 && (
                <Badge tone="neutral">{meta.partCount} Parts</Badge>
              )}
              {meta.cadEval?.engine === "solidcraft" && (
                <Badge tone="accent">SolidCraft CAD</Badge>
              )}
            </div>
            <h2 className="text-base font-semibold text-foreground truncate">{entry.filename}</h2>
            <p className="text-xs text-muted-foreground font-mono truncate">
              {entry.innerPath ? `${entry.relativePath} / ${entry.innerPath}` : entry.relativePath}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close detail drawer">
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 flex flex-col gap-5">
          {remote ? (
            <div className="flex shrink-0 flex-col items-center gap-3 rounded-xl border border-border bg-background/60 p-4">
              {entry.thumbnailKey && (
                <img src={api.fileThumbnailUrl(entry.id)} alt={entry.filename} width={256} height={256}
                  className="max-w-full rounded-lg" />
              )}
              <p className="text-sm text-muted-foreground">The original file stays on your NAS.</p>
            </div>
          ) : isGcodeAsset ? (
            <LayerPreview key={entry.id + entry.sha256} file={entry} />
          ) : hasPreview ? (
            <>
            <ThreeViewer
              measurementUnit={unit}
              thumbnailUrl={entry.thumbnailKey ? api.fileThumbnailUrl(entry.id) : undefined}
              derivative={!is3DViewableFormat(entry.format)}
              onScreenshot={canWrite ? saveScreenshot.mutate : undefined}
              screenshotPending={saveScreenshot.isPending}
              url={
                is3DViewableFormat(entry.format)
                  ? downloadUrl
                  : api.fileDerivativeUrl(entry.id)
              }
              format={is3DViewableFormat(entry.format) ? entry.format : "glb"}
              assemblyParts={meta.assemblyParts}
              defaultShading={preferences.viewerDefaultShading}
              defaultShowGrid={preferences.viewerShowGrid}
              defaultAutoRotate={preferences.viewerAutoRotate}
              materialColor={preferences.viewerMaterialColor}
              className="h-[380px]"
            />
            {saveScreenshot.error && <p role="alert" className="text-destructive">{saveScreenshot.error.message}</p>}
            {screenshots.isError && <p className="text-sm text-muted-foreground">Could not load screenshots.</p>}
            {!!screenshots.data?.items.length && (
              <section><h3 className="text-sm font-medium">Screenshots</h3>
                <ul className="mt-2 space-y-1 text-sm">
                  {screenshots.data.items.map(name => (
                    <li key={name}><a className="text-primary underline" href={api.screenshotUrl(entry.id, name)}
                      target="_blank" rel="noreferrer">{name.slice(0, 10)} · {name.slice(11, 19).replaceAll("-", ":")} UTC</a></li>
                  ))}
                </ul>
              </section>
            )}
            </>
          ) : isTextDocument ? (
            <div className="shrink-0 rounded-xl border border-border bg-background overflow-hidden">
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-card/60">
                <span className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <FileText className="size-3.5 text-primary" aria-hidden="true" />
                  {entry.filename}
                </span>
                <span className="text-[11px] font-mono text-muted-foreground uppercase">
                  {entry.format}
                </span>
              </div>
              <div className="p-5 max-h-80 overflow-y-auto text-xs leading-relaxed text-foreground/90 font-mono whitespace-pre-wrap">
                {textPreviewQuery.isLoading
                  ? "Loading document…"
                  : textPreviewQuery.data ?? "Unable to load document preview."}
              </div>
            </div>
          ) : isImageAsset ? (
            <div className="rounded-xl border border-border bg-[#0d0f14] overflow-hidden flex items-center justify-center max-h-[380px]">
              <img
                src={downloadUrl}
                alt={entry.filename}
                className="max-h-[380px] w-auto object-contain"
              />
            </div>
          ) : (
            <div className="h-40 rounded-xl border border-border bg-background/60 flex flex-col items-center justify-center gap-2 text-muted-foreground">
              {entry.category === "archive" ? (
                <Archive className="size-8 text-primary" aria-hidden="true" />
              ) : (
                <Box className="size-8 text-muted-foreground" aria-hidden="true" />
              )}
              <p className="text-xs">
                {entry.category === "archive"
                  ? `In-place ZIP Archive (${children.length} indexed entries)`
                  : `Companion ${entry.format.toUpperCase()} file`}
              </p>
            </div>
          )}

          {isGcodeAsset && canWrite && entry.sha256 && <SliceLink key={entry.id + entry.sha256} file={entry} />}

          {/* Action Bar: Download + Primary Slicer + Slicer DropdownMenu */}
          {!remote && <div className="flex flex-wrap items-center gap-2">
            <a href={downloadUrl} download={entry.filename}>
              <Button variant="primary" size="sm">
                <Download className="size-3.5" aria-hidden="true" />
                Download ({formatBytes(entry.sizeBytes)})
              </Button>
            </a>

            {!isGcodeAsset && is3DViewableFormat(entry.format) && (
              <div className="inline-flex items-center">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-r-none border-r-0"
                  disabled={openInSlicer.isPending}
                  title={`${prepare ? "Review for" : "Open directly in"} ${primarySlicer.name}`}
                  onClick={() => chooseSlicer(primarySlicer.id)}
                >
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  {openInSlicer.isPending ? "Preparing…" : `${prepare ? "Prepare for" : "Open in"} ${primarySlicer.name}`}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-l-none px-2"
                      aria-label="Choose another slicer"
                      disabled={openInSlicer.isPending}
                    >
                      <ChevronDown className="size-3.5" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuLabel>Send to Desktop Slicer</DropdownMenuLabel>
                    <DropdownMenuGroup>
                      {SLICER_PROTOCOLS.map((slicer) => (
                        <DropdownMenuItem
                          key={slicer.id}
                          onSelect={() => chooseSlicer(slicer.id)}
                        >
                          <ExternalLink
                            className="size-3.5 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span>{slicer.name}</span>
                          {slicer.id === primarySlicer.id && (
                            <Badge tone="accent" className="ml-auto">
                              Default
                            </Badge>
                          )}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}

            {project && handoff?.id === entry.id && (
              <ProjectHandoff key={entry.id} id={entry.id} filename={entry.filename}
                target={handoff.target} close={() => setHandoff(undefined)} />
            )}

            {printbuddyIntegration && canSendToPrintbuddy && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={sendToPrintbuddy.isPending}
                  onClick={() => sendToPrintbuddy.mutate()}
                >
                  <Send className="size-3.5" aria-hidden="true" />
                  {sendToPrintbuddy.isPending ? "Sending…" : "Send to Printbuddy"}
                </Button>
                {printbuddyResult && (
                  <a
                    href={printbuddyResult.viewerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Button type="button" variant="secondary" size="sm">
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                      Open in Printbuddy
                    </Button>
                  </a>
                )}
              </>
            )}
          </div>}

          {/* Geometry Metrics */}
          {!isGcodeAsset && <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-lg border border-border bg-background/60 p-3">
              <p className="text-[11px] text-muted-foreground">Dimensions ({unit})</p>
              <p className="mt-1 text-sm font-mono font-medium text-foreground tabular-nums">
                {entry.dimensionsMm
                  ? `${formatDim(entry.dimensionsMm.x, unit)} × ${formatDim(entry.dimensionsMm.y, unit)} × ${formatDim(entry.dimensionsMm.z, unit)}`
                  : "—"}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-background/60 p-3">
              <p className="text-[11px] text-muted-foreground">Triangles</p>
              <p className="mt-1 text-sm font-mono font-medium text-foreground tabular-nums">
                {meta.triangleCount ? new Intl.NumberFormat().format(meta.triangleCount) : "—"}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-background/60 p-3">
              <p className="text-[11px] text-muted-foreground">Volume</p>
              <p className="mt-1 text-sm font-mono font-medium text-foreground tabular-nums">
                {meta.volumeMm3 ? `${(meta.volumeMm3 / 1000).toFixed(1)} cm³` : "—"}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-background/60 p-3">
              <p className="text-[11px] text-muted-foreground">Source Format</p>
              <p className="mt-1 text-sm font-medium text-foreground truncate">
                {meta.slicerName ?? entry.format.toUpperCase()}
              </p>
            </div>
          </div>}

          <section className="space-y-2 rounded-xl border border-border bg-background/50 p-4">
            {canWrite && onQueue && <Button variant="outline" size="sm" onClick={() => onQueue(entry)}>Add to queue</Button>}
            <PrintHistory key={entry.id} orgId={entry.orgId} target={{ fileEntryId: entry.id }} canWrite={canWrite} />
          </section>

          {detailQuery.data?.printventory && <SourceRecord record={detailQuery.data.printventory} />}

          {/* Multi-Plate 3MF Breakdown */}
          {!isGcodeAsset && meta.plates && meta.plates.length > 0 && (
            <div className="rounded-xl border border-border bg-background/50 p-4 flex flex-col gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <Layers className="size-4 text-primary" aria-hidden="true" />
                <span>3MF Multi-Plate Configuration ({meta.plates.length} plates)</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {meta.plates.map((plate) => (
                  <div
                    key={plate.index}
                    className="rounded-lg border border-border bg-card p-3 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-foreground truncate">
                        {plate.name || `Plate ${plate.index}`}
                      </p>
                      <p className="text-muted-foreground font-mono tabular-nums mt-0.5">
                        {plate.filamentGrams ? `${plate.filamentGrams.toFixed(1)} g` : ""}
                        {plate.printTimeSeconds
                          ? ` · ${Math.round(plate.printTimeSeconds / 60)} min`
                          : ""}
                      </p>
                    </div>
                    {plate.filamentColors && plate.filamentColors.length > 0 && (
                      <div className="flex items-center gap-1 shrink-0">
                        {plate.filamentColors.slice(0, 4).map((hex, i) => (
                          <span
                            key={i}
                            className="size-3.5 rounded-full border border-black/20 dark:border-white/20"
                            style={{ backgroundColor: hex }}
                            title={hex}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {onShowFilaments && meta.plates.some(plate => plate.filamentColors?.length) && (
                <PlateFilamentAssignments key={entry.id} orgId={entry.orgId} fileId={entry.id}
                  plates={meta.plates} canWrite={canWrite} onShowLibrary={onShowFilaments} />
              )}
            </div>
          )}

          {/* Rights & Licensing Section (Distinguishes License Terms vs. Rights Holder vs. Your Usage Rights) */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveRights.mutate();
            }}
            className="rounded-xl border border-border bg-background/50 p-4 flex flex-col gap-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <Scale className="size-4 text-primary" aria-hidden="true" />
                <span>Rights &amp; Licensing</span>
              </div>
              <Badge tone={selectedRightsMeta.tone}>{selectedRightsMeta.shortLabel}</Badge>
            </div>

            {canWrite && !!detailQuery.data?.licenseDocuments?.length && (
              <LicenseReviewPanel key={entry.id} documents={detailQuery.data.licenseDocuments} />
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Field
                label="Usage rights (this workspace)"
                description={selectedRightsMeta.description}
              >
                <Select
                  value={usageRights}
                  onValueChange={(v) => setUsageRights(v as UsageRightsStatus)}
                >
                  <SelectTrigger aria-label="Workspace usage rights">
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

              <Field
                label="Rights holder / licensor"
                htmlFor="file-rights-holder"
                description="Who owns the rights or granted this license (e.g., Self, creator, or client)."
              >
                <Input
                  id="file-rights-holder"
                  placeholder="Self, Creator Studio, or Client name…"
                  value={rightsHolder}
                  onChange={(e) => setRightsHolder(e.target.value)}
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Field label="License terms (SPDX / type)">
                <Select
                  value={licenseSpdx}
                  onValueChange={(spdx) => {
                    setLicenseSpdx(spdx);
                    if (usageRights === "unverified") {
                      const def = findLicenseDefinition(spdx);
                      if (def) setUsageRights(def.defaultUsageRights);
                    }
                  }}
                >
                  <SelectTrigger aria-label="License terms">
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

              <Field
                label="License expiration (optional)"
                htmlFor="file-license-exp"
                description="Optional renewal date for merchant tiers or term grants."
              >
                <Input
                  id="file-license-exp"
                  type="date"
                  value={licenseExpiresAt}
                  onChange={(e) => setLicenseExpiresAt(e.target.value)}
                />
              </Field>
            </div>

            <Field label="License / terms URL (optional)" htmlFor="file-license-url">
              <Input
                id="file-license-url"
                type="url"
                spellCheck={false}
                placeholder="https://patreon.com/… or contract reference…"
                value={licenseGrantUrl}
                onChange={(e) => setLicenseGrantUrl(e.target.value)}
              />
            </Field>

            <div className="flex justify-end pt-1">
              <Button type="submit" size="sm" disabled={saveRights.isPending}>
                {saveRights.isPending ? "Saving…" : "Save Rights"}
              </Button>
            </div>
          </form>

          {/* In-Place ZIP Archive Members */}
          {children.length > 0 && (
            <div className="rounded-xl border border-border bg-background/50 p-4 flex flex-col gap-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <Archive className="size-4 text-primary" aria-hidden="true" />
                <span>In-Place Archive Contents ({children.length})</span>
              </div>
              <div className="divide-y divide-border max-h-64 overflow-y-auto">
                {children.map((child) => (
                  <button
                    key={child.id}
                    type="button"
                    onClick={() => onSelectChild(child)}
                    className="w-full flex items-center justify-between py-2 px-2 hover:bg-accent rounded-md text-left text-xs transition-colors cursor-pointer"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <Badge tone="neutral" className="uppercase font-mono shrink-0">
                        {child.format}
                      </Badge>
                      <span className="text-foreground truncate">{child.innerPath}</span>
                    </div>
                    <span className="text-muted-foreground font-mono tabular-nums shrink-0 ml-2">
                      {formatBytes(child.sizeBytes)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
