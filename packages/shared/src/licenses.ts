export type UsageRightsStatus =
  | "owned"
  | "licensed"
  | "personal_only"
  | "third_party_exclusive"
  | "unverified";

export interface UsageRightsOption {
  value: UsageRightsStatus;
  label: string;
  shortLabel: string;
  description: string;
  commercialReady: boolean;
  tone: "accent" | "success" | "warning" | "danger" | "neutral";
}

export const USAGE_RIGHTS_OPTIONS: readonly UsageRightsOption[] = [
  {
    value: "owned",
    label: "Owned / Original Design",
    shortLabel: "Owned",
    description: "Created by you or this workspace; full commercial and personal rights owned.",
    commercialReady: true,
    tone: "accent",
  },
  {
    value: "licensed",
    label: "Commercial License Held",
    shortLabel: "Licensed",
    description: "Open commercial license (CC0/CC-BY) or an active merchant license you hold.",
    commercialReady: true,
    tone: "success",
  },
  {
    value: "personal_only",
    label: "Personal Use Only",
    shortLabel: "Personal",
    description: "Non-commercial license (CC-BY-NC or Standard Digital File License).",
    commercialReady: false,
    tone: "warning",
  },
  {
    value: "third_party_exclusive",
    label: "Third-Party / Client Exclusive",
    shortLabel: "3rd-Party",
    description: "Another party or client holds commercial rights — cannot sell prints.",
    commercialReady: false,
    tone: "danger",
  },
  {
    value: "unverified",
    label: "Unverified",
    shortLabel: "Unverified",
    description: "Rights holder and commercial permissions have not been verified yet.",
    commercialReady: false,
    tone: "neutral",
  },
] as const;

export function getUsageRightsOption(status: string | null | undefined): UsageRightsOption {
  return (
    USAGE_RIGHTS_OPTIONS.find((opt) => opt.value === status) ??
    USAGE_RIGHTS_OPTIONS[USAGE_RIGHTS_OPTIONS.length - 1]!
  );
}

export function isCommercialReadyRights(status: UsageRightsStatus | string | null | undefined): boolean {
  return status === "owned" || status === "licensed";
}

export interface LicenseDefinition {
  spdx: string;
  label: string;
  shortLabel: string;
  commercialPrintsAllowed: boolean | null;
  defaultUsageRights: UsageRightsStatus;
  attributionRequired: boolean;
  shareAlike: boolean;
  summary: string;
}

export const LICENSE_TAXONOMY: readonly LicenseDefinition[] = [
  {
    spdx: "ORIGINAL-OWNED",
    label: "Original Design (All Rights Owned)",
    shortLabel: "Original",
    commercialPrintsAllowed: true,
    defaultUsageRights: "owned",
    attributionRequired: false,
    shareAlike: false,
    summary: "Self-designed or owned outright by your workspace.",
  },
  {
    spdx: "CC0-1.0",
    label: "CC0 1.0 Public Domain",
    shortLabel: "CC0",
    commercialPrintsAllowed: true,
    defaultUsageRights: "licensed",
    attributionRequired: false,
    shareAlike: false,
    summary: "Public domain dedication. Commercial prints allowed without attribution.",
  },
  {
    spdx: "CC-BY-4.0",
    label: "CC BY 4.0 Attribution",
    shortLabel: "CC-BY",
    commercialPrintsAllowed: true,
    defaultUsageRights: "licensed",
    attributionRequired: true,
    shareAlike: false,
    summary: "Commercial prints allowed with creator attribution.",
  },
  {
    spdx: "CC-BY-SA-4.0",
    label: "CC BY-SA 4.0 Attribution-ShareAlike",
    shortLabel: "CC-BY-SA",
    commercialPrintsAllowed: true,
    defaultUsageRights: "licensed",
    attributionRequired: true,
    shareAlike: true,
    summary: "Commercial prints allowed with attribution; remixes must use the same license.",
  },
  {
    spdx: "CC-BY-ND-4.0",
    label: "CC BY-ND 4.0 Attribution-NoDerivatives",
    shortLabel: "CC-BY-ND",
    commercialPrintsAllowed: true,
    defaultUsageRights: "licensed",
    attributionRequired: true,
    shareAlike: false,
    summary: "Commercial prints of unmodified model allowed with attribution.",
  },
  {
    spdx: "ENMESH-COMMERCIAL-MERCHANT",
    label: "Commercial Merchant Tier (Patreon / Tribes / Club)",
    shortLabel: "Merchant",
    commercialPrintsAllowed: true,
    defaultUsageRights: "licensed",
    attributionRequired: true,
    shareAlike: false,
    summary: "Commercial print sales permitted while holding an active creator merchant tier.",
  },
  {
    spdx: "THIRD-PARTY-EXCLUSIVE",
    label: "Third-Party / Client Exclusive License",
    shortLabel: "3rd-Party",
    commercialPrintsAllowed: false,
    defaultUsageRights: "third_party_exclusive",
    attributionRequired: false,
    shareAlike: false,
    summary: "Commercial rights belong exclusively to another party or client.",
  },
  {
    spdx: "CC-BY-NC-4.0",
    label: "CC BY-NC 4.0 NonCommercial",
    shortLabel: "CC-BY-NC",
    commercialPrintsAllowed: false,
    defaultUsageRights: "personal_only",
    attributionRequired: true,
    shareAlike: false,
    summary: "Personal use only; commercial print sales are not permitted.",
  },
  {
    spdx: "CC-BY-NC-SA-4.0",
    label: "CC BY-NC-SA 4.0 NonCommercial-ShareAlike",
    shortLabel: "CC-BY-NC-SA",
    commercialPrintsAllowed: false,
    defaultUsageRights: "personal_only",
    attributionRequired: true,
    shareAlike: true,
    summary: "Personal use only; remixes must remain NonCommercial ShareAlike.",
  },
  {
    spdx: "CC-BY-NC-ND-4.0",
    label: "CC BY-NC-ND 4.0 NonCommercial-NoDerivatives",
    shortLabel: "CC-BY-NC-ND",
    commercialPrintsAllowed: false,
    defaultUsageRights: "personal_only",
    attributionRequired: true,
    shareAlike: false,
    summary: "Personal unmodified use only.",
  },
  {
    spdx: "PROPRIETARY-PERSONAL",
    label: "Standard Digital File License (Personal Only)",
    shortLabel: "Personal",
    commercialPrintsAllowed: false,
    defaultUsageRights: "personal_only",
    attributionRequired: false,
    shareAlike: false,
    summary: "Digital files and physical prints restricted to personal non-commercial use.",
  },
  {
    spdx: "UNKNOWN",
    label: "Unknown / Unverified",
    shortLabel: "Unknown",
    commercialPrintsAllowed: null,
    defaultUsageRights: "unverified",
    attributionRequired: false,
    shareAlike: false,
    summary: "License has not been verified yet.",
  },
] as const;

export function findLicenseDefinition(spdx: string | null | undefined): LicenseDefinition | undefined {
  if (!spdx) return undefined;
  const normalized = spdx.trim().toUpperCase();
  return LICENSE_TAXONOMY.find((item) => item.spdx.toUpperCase() === normalized);
}

export function inferUsageRights(
  explicitRights: UsageRightsStatus | null | undefined,
  spdx?: string | null,
): UsageRightsStatus {
  if (explicitRights) return explicitRights;
  return findLicenseDefinition(spdx)?.defaultUsageRights ?? "unverified";
}

export function isCommercialAllowed(
  commercialPrintsAllowed: boolean | null | undefined,
  spdx?: string | null,
  usageRights?: UsageRightsStatus | null,
): boolean | null {
  if (usageRights) {
    if (usageRights === "owned" || usageRights === "licensed") return true;
    if (usageRights === "personal_only" || usageRights === "third_party_exclusive") return false;
    return null;
  }
  if (typeof commercialPrintsAllowed === "boolean") {
    return commercialPrintsAllowed;
  }
  return findLicenseDefinition(spdx)?.commercialPrintsAllowed ?? null;
}
