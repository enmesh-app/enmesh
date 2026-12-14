import { createHash } from "node:crypto";
import path from "node:path";
import { decisionModelEnabled, type LicenseDocument, type LicenseReview } from "@enmesh/shared";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { triageLicenseDocument, TypeSafeApiError } from "../ai/typesafe.js";
import { hasRequiredScopes, type AuthPrincipal, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import { aiEnrichments, fileEntries, storageSources, withOrgTx, workspaceSettings } from "../db/index.js";
import { collectStreamToBuffer, createStorageDriver, LocalStorageDriver, openArchiveMemberFromBuffer } from "../storage/index.js";
import { extractPdfText } from "../storage/pdf-text.js";
import { availableBytes, visibleFile } from "./file-visibility.js";

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
type Entry = typeof fileEntries.$inferSelect;
const maxTextBytes = 1024 * 1024;
const maxArchiveBytes = 64 * maxTextBytes;
export const licenseRoutes = new Hono<{ Variables: AppVariables }>();

async function enabled(tx: OrgTx, principal: AuthPrincipal) {
  if (!config.typesafe.licenseTriageEnabled || !config.typesafe.apiKey ||
    principal.orgRole === "viewer" || !hasRequiredScopes(principal, ["write", "catalog:write"], "any")) return false;
  const [row] = await tx.select({ settings: workspaceSettings.settingsJson }).from(workspaceSettings)
    .where(eq(workspaceSettings.orgId, principal.orgId));
  return decisionModelEnabled(row?.settings, "aiLicenseTriageEnabled");
}

function eligible(orgId: string) {
  return and(eq(fileEntries.orgId, orgId), eq(fileEntries.category, "document"),
    inArray(fileEntries.format, ["txt", "md", "pdf"]), visibleFile(), availableBytes());
}

function describeDocument(row: Pick<Entry, "id" | "relativePath" | "innerPath">): LicenseDocument {
  return { id: row.id, path: row.innerPath ? `${row.relativePath} / ${row.innerPath}` : row.relativePath };
}

export async function licenseDocuments(tx: OrgTx, principal: AuthPrincipal, entry: Entry): Promise<LicenseDocument[]> {
  if (entry.isHidden || entry.trashState || !await enabled(tx, principal)) return [];
  const archiveId = entry.parentArchiveId ?? (entry.category === "archive" ? entry.id : null);
  const folder = path.posix.dirname(entry.relativePath);
  const related = entry.category === "document" ? eq(fileEntries.id, entry.id)
    : archiveId ? eq(fileEntries.parentArchiveId, archiveId)
    : and(isNull(fileEntries.parentArchiveId),
      sql`regexp_replace(${fileEntries.relativePath}, '[^/]+$', '') = ${folder === "." ? "" : folder + "/"}`);
  const rows = await tx.select({ id: fileEntries.id, relativePath: fileEntries.relativePath, innerPath: fileEntries.innerPath })
    .from(fileEntries).where(and(eligible(principal.orgId), eq(fileEntries.storageSourceId, entry.storageSourceId), related))
    .orderBy(fileEntries.relativePath, fileEntries.innerPath).limit(20);
  return rows.map(describeDocument);
}

async function readDocument(entry: Entry, source: typeof storageSources.$inferSelect) {
  if (entry.sizeBytes > maxTextBytes || Boolean(entry.parentArchiveId) !== Boolean(entry.innerPath)) {
    throw new Error("Invalid document.");
  }
  const driver = createStorageDriver(source);
  if (driver instanceof LocalStorageDriver) await driver.assertConfinedFile(entry.relativePath);
  const stream = await driver.readStream(entry.relativePath);
  const document = entry.innerPath
    ? await openArchiveMemberFromBuffer(entry.relativePath, await collectStreamToBuffer(stream, maxArchiveBytes), entry.innerPath)
    : stream;
  const bytes = await collectStreamToBuffer(document, maxTextBytes);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (entry.sha256 && entry.sha256 !== digest) throw new Error("Document changed.");
  const content = entry.format === "pdf" ? await extractPdfText(bytes, maxTextBytes) : bytes;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
  if (!text.trim() || text.includes("\0")) throw new Error("Invalid text.");
  return { text, digest };
}

licenseRoutes.post("/:id/license-review", async c => {
  const principal = c.get("principal");
  const { orgId } = principal;
  const id = z.string().uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid document ID." }, 400);
  const filter = and(eligible(orgId), eq(fileEntries.id, id.data));
  const resolved = await withOrgTx(orgId, async tx => {
    if (!await enabled(tx, principal)) return "disabled";
    const [row] = await tx.select({ entry: fileEntries, source: storageSources }).from(fileEntries)
      .innerJoin(storageSources, and(eq(storageSources.id, fileEntries.storageSourceId), eq(storageSources.orgId, orgId)))
      .where(filter);
    return row;
  });
  if (resolved === "disabled") return c.json({ error: "License review is unavailable for this workspace." }, 403);
  if (!resolved) return c.json({ error: "Document not found." }, 404);
  const { entry, source } = resolved;
  const content = await readDocument(entry, source).catch(() => null);
  if (!content) {
    const error = entry.format === "pdf"
      ? "Cannot extract readable PDF text. Review the original PDF manually."
      : "Cannot read this document. Review the original file manually.";
    return c.json({ error }, 422);
  }

  const current = async (tx: OrgTx) => {
    if (!await enabled(tx, principal)) return false;
    const [row] = await tx.select({ updatedAt: fileEntries.updatedAt }).from(fileEntries).where(filter);
    return row?.updatedAt.getTime() === entry.updatedAt.getTime();
  };
  const changed = { error: "The document or workspace configuration changed. Open the file again." };
  if (!await withOrgTx(orgId, current)) return c.json(changed, 409);
  let result;
  try {
    result = await triageLicenseDocument(config.typesafe, content.text);
  } catch (error) {
    if (!(error instanceof TypeSafeApiError)) throw error;
    return c.json({ error: "The decision model did not return a review. Try again or review the terms manually." }, 502);
  }
  const document = describeDocument(entry);
  const { requestPayload, answers, triage } = result;
  const saved = await withOrgTx(orgId, async tx => {
    if (!await current(tx)) return false;
    await tx.insert(aiEnrichments).values({
      orgId, fileEntryId: entry.id, provider: "typesafe", model: requestPayload.model,
      licenseReview: { document, sha256: content.digest, requestPayload, answers, triage, userId: principal.userId },
    });
    return true;
  });
  if (!saved) return c.json(changed, 409);
  const { usageRights, licenseSpdx, licenseGrantUrl, licenseExpiresAt, reason, evidence } = triage;
  return c.json<LicenseReview>({ document, usageRights, licenseSpdx, licenseGrantUrl, licenseExpiresAt, reason, evidence });
});
