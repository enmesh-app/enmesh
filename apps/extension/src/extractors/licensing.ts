import { LICENSE_TAXONOMY, type UsageRightsStatus } from "@enmesh/shared";

const normalize = (value: string) => value.toUpperCase().replace(/[^A-Z0-9.]/g, "");
const supported = LICENSE_TAXONOMY.filter(({ spdx }) =>
  spdx.startsWith("CC") || spdx === "PROPRIETARY-PERSONAL",
);

function readLicense(raw: string) {
  const value = raw.trim();
  const ccUrl = /^https?:\/\/(?:www\.)?creativecommons\.org\/(?:licenses\/(by(?:-[a-z]+)*)\/(4\.0)|publicdomain\/zero\/(1\.0))(?:\/|$)/i.exec(value);
  if (ccUrl) {
    return supported.find(({ spdx }) =>
      spdx === (ccUrl[3] ? "CC0-1.0" : `CC-${ccUrl[1]!.toUpperCase()}-${ccUrl[2]}`),
    );
  }
  const normalized = normalize(value);
  return supported.find(({ spdx, label }) =>
    normalized === normalize(spdx) || normalized === normalize(label) ||
    (spdx === "PROPRIETARY-PERSONAL" && normalized === "STANDARDDIGITALFILELICENSE"),
  );
}

export function inferCaptureLicense(evidence: string[]): {
  licenseSpdx: string;
  usageRights: UsageRightsStatus;
} {
  const definitions = [...new Set(evidence.map(readLicense).filter((match) => match !== undefined))];
  const license = definitions.length === 1 ? definitions[0] : undefined;
  return {
    licenseSpdx: license?.spdx ?? "UNKNOWN",
    usageRights: license?.defaultUsageRights === "personal_only" ? "personal_only" : "unverified",
  };
}
