import type { UsageRightsStatus } from "./licenses.js";

export interface LicenseDocument {
  id: string;
  path: string;
}

export interface LicenseReview {
  document: LicenseDocument;
  usageRights: UsageRightsStatus;
  licenseSpdx: string;
  licenseExpiresAt: string | null;
  licenseGrantUrl: string | null;
  reason: string;
  evidence: Array<{ claim: string; excerpt: string }>;
}
