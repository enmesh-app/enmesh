export type SlicerId = "orcaslicer" | "bambustudio" | "prusaslicer" | "cura";

export interface SlicerProtocolInfo {
  id: SlicerId;
  name: string;
  scheme: string;
  requires3mf: boolean;
  prefers3mf: boolean;
}

export const SLICER_PROTOCOLS: readonly SlicerProtocolInfo[] = [
  {
    id: "orcaslicer",
    name: "OrcaSlicer",
    scheme: "orcaslicer://open?file=",
    requires3mf: false,
    prefers3mf: true,
  },
  {
    id: "bambustudio",
    name: "Bambu Studio",
    scheme: "bambustudio://open?file=",
    requires3mf: true,
    prefers3mf: true,
  },
  {
    id: "prusaslicer",
    name: "PrusaSlicer",
    scheme: "prusaslicer://open?file=",
    requires3mf: false,
    prefers3mf: false,
  },
  {
    id: "cura",
    name: "UltiMaker Cura",
    scheme: "cura://open?file=",
    requires3mf: false,
    prefers3mf: false,
  },
] as const;

export function slicerPrefers3mf(slicerId: SlicerId, sourceFormat: string): boolean {
  if (sourceFormat.toLowerCase() !== "stl") {
    return false;
  }
  const protocol = SLICER_PROTOCOLS.find((p) => p.id === slicerId);
  return Boolean(protocol && (protocol.requires3mf || protocol.prefers3mf));
}

export function buildSlicerUri(slicerId: SlicerId, signedDownloadUrl: string): string {
  const protocol = SLICER_PROTOCOLS.find((p) => p.id === slicerId);
  if (!protocol) {
    throw new Error(`Unsupported slicer protocol: ${slicerId}`);
  }
  return `${protocol.scheme}${encodeURIComponent(signedDownloadUrl)}`;
}
