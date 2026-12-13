import crypto from "node:crypto";
import { linkStudioSlices } from "./gcode-revisions.js";
import { Hono } from "hono";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  StudioRevisionIngestJsonSchema,
  StudioRevisionMetadataSchema,
  classifyFileFormat,
  detectFileFormat,
  inferUsageRights,
  isCommercialAllowed,
  type StudioRevisionFileRole,
  type StudioRevisionFileSummary,
  type StudioRevisionIngestResponse,
  type StudioRevisionMetadata,
} from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import {
  fileEntries,
  ingestIdempotencyKeys,
  modelSetItems,
  modelSetTags,
  modelSets,
  tags,
  withOrgTx,
} from "../db/index.js";
import { insertJobRow, publishLiveEvent } from "../jobs/queue.js";
import { ReadOnlyStorageError, createStorageDriver } from "../storage/index.js";
import {
  MAX_INGEST_FILE_BYTES,
  computeRevisionRequestHash,
  encodeStoragePathSegment,
  findWritableManagedInbox,
  inferArtifactRole,
  resolvePublicOrigin,
  sanitizeBundleFilename,
  shouldEnqueueGeometryJob,
  validateRevisionIdempotencyKey,
} from "./ingest-helpers.js";

interface PreparedArtifact {
  filename: string;
  role: StudioRevisionFileRole;
  bytes: Buffer;
  sizeBytes: number;
  sha256: string;
  format: string;
  category: string;
}

const NAMED_MULTIPART_FILE_FIELDS = [
  "model_sc",
  "model_step",
  "model_stl",
  "program_json",
  "model_fcstd",
  "program_py",
  "gcode",
  "file",
] as const;

class RequestValidationError extends Error {
  status: 400 | 413;
  details?: unknown;

  constructor(message: string, status: 400 | 413 = 400, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function decodeStrictBase64(input: string): Buffer | null {
  const normalized = input.replace(/\s+/g, "");
  if (!normalized || normalized.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    return null;
  }
  const buf = Buffer.from(normalized, "base64");
  if (buf.length === 0) return null;
  return buf;
}

function validateAndPrepareArtifact(
  rawFilename: string,
  bytes: Buffer,
  explicitRole?: StudioRevisionFileRole,
  expectedSha256?: string,
): PreparedArtifact {
  const filename = sanitizeBundleFilename(rawFilename);
  if (!filename) {
    throw new RequestValidationError(`Unsupported or invalid bundle filename: "${rawFilename}"`);
  }
  if (bytes.length === 0) {
    throw new RequestValidationError(`Uploaded file "${filename}" cannot be empty`);
  }
  if (bytes.length > MAX_INGEST_FILE_BYTES) {
    throw new RequestValidationError(
      `Uploaded file "${filename}" exceeds the 64 MiB bundle limit`,
      413,
    );
  }

  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  if (expectedSha256 && expectedSha256.toLowerCase() !== sha256) {
    throw new RequestValidationError(`SHA-256 mismatch for uploaded file "${filename}"`);
  }

  const format = detectFileFormat(filename);
  const category = classifyFileFormat(format);
  const role = explicitRole ?? inferArtifactRole(filename);

  return {
    filename,
    role,
    bytes,
    sizeBytes: bytes.length,
    sha256,
    format,
    category,
  };
}

function assertUniqueFilenames(files: PreparedArtifact[]): void {
  const seen = new Set<string>();
  for (const file of files) {
    const key = file.filename.toLowerCase();
    if (seen.has(key)) {
      throw new RequestValidationError(`Duplicate filename in revision bundle: "${file.filename}"`);
    }
    seen.add(key);
  }
}

async function parseIngestPayload(
  contentType: string,
  readJson: () => Promise<unknown>,
  readFormData: () => Promise<FormData | null>,
): Promise<{ metadata: StudioRevisionMetadata; files: PreparedArtifact[] }> {
  if (contentType.includes("multipart/form-data")) {
    const formData = await readFormData();
    if (!formData) {
      throw new RequestValidationError("Expected valid multipart/form-data payload");
    }

    const rawMetadata = formData.get("metadata");
    const metadataText =
      typeof rawMetadata === "string"
        ? rawMetadata
        : rawMetadata instanceof File
          ? await rawMetadata.text()
          : "";

    if (!metadataText) {
      throw new RequestValidationError("Missing required multipart 'metadata' JSON field");
    }

    let metadataJson: unknown;
    try {
      metadataJson = JSON.parse(metadataText);
    } catch {
      throw new RequestValidationError("Multipart 'metadata' field must be valid JSON");
    }

    const parsedMeta = StudioRevisionMetadataSchema.safeParse(metadataJson);
    if (!parsedMeta.success) {
      throw new RequestValidationError(
        "Invalid Studio revision metadata",
        400,
        parsedMeta.error.flatten(),
      );
    }

    const collectedFiles: File[] = [];
    for (const item of formData.getAll("files")) {
      if (item instanceof File) collectedFiles.push(item);
    }
    for (const fieldName of NAMED_MULTIPART_FILE_FIELDS) {
      for (const item of formData.getAll(fieldName)) {
        if (item instanceof File) collectedFiles.push(item);
      }
    }

    if (collectedFiles.length === 0 || collectedFiles.length > 32) {
      throw new RequestValidationError("Revision bundle must include between 1 and 32 files");
    }

    const prepared: PreparedArtifact[] = [];
    for (const file of collectedFiles) {
      const bytes = Buffer.from(await file.arrayBuffer());
      prepared.push(validateAndPrepareArtifact(file.name, bytes));
    }
    assertUniqueFilenames(prepared);

    return { metadata: parsedMeta.data, files: prepared };
  }

  const body = await readJson().catch(() => null);
  const parsed = StudioRevisionIngestJsonSchema.safeParse(body);
  if (!parsed.success) {
    throw new RequestValidationError(
      "Invalid Studio revision ingest payload",
      400,
      parsed.error.flatten(),
    );
  }

  const { files, ...metadata } = parsed.data;
  const prepared: PreparedArtifact[] = [];
  for (const artifact of files) {
    const decoded = decodeStrictBase64(artifact.contentBase64);
    if (!decoded) {
      throw new RequestValidationError(
        `Invalid base64 payload for artifact "${artifact.filename}"`,
      );
    }
    prepared.push(
      validateAndPrepareArtifact(
        artifact.filename,
        decoded,
        artifact.role,
        artifact.sha256,
      ),
    );
  }
  assertUniqueFilenames(prepared);

  return { metadata, files: prepared };
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  return record.code === "23505" || record.cause?.code === "23505";
}

function buildUpdatedCadMetadata(
  existingMeta: Record<string, unknown> | null | undefined,
  metadata: StudioRevisionMetadata,
): Record<string, unknown> {
  const prevRevisions = Array.isArray(existingMeta?.revisions)
    ? existingMeta.revisions.filter(
        (entry): entry is Record<string, unknown> =>
          Boolean(entry && typeof entry === "object" && (entry as { revisionId?: unknown }).revisionId !== metadata.revisionId),
      )
    : [];

  const revisionRecord = {
    revisionId: metadata.revisionId,
    parentRevisionId: metadata.parentRevisionId ?? null,
    cadEngine: metadata.cadEngine,
    cadEngineVersion: metadata.cadEngineVersion ?? null,
    title: metadata.title ?? null,
    dimensionsMm: metadata.dimensionsMm ?? null,
    measurements: metadata.measurements,
    checks: metadata.checks,
    recordedAt: new Date().toISOString(),
  };

  return {
    ...(existingMeta ?? {}),
    cadEngine: metadata.cadEngine,
    cadEngineVersion: metadata.cadEngineVersion ?? null,
    dimensionsMm: metadata.dimensionsMm ?? null,
    measurements: metadata.measurements,
    checks: metadata.checks,
    revisions: [...prevRevisions, revisionRecord],
  };
}

export function createIngestRoutes(): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();

  app.use("*", requireAuth);

  app.post("/revisions", async (c) => {
    const principal = c.get("principal");
    if (!hasRequiredScopes(principal, ["write", "ingest"], "any")) {
      return c.json({ error: "API key lacks required 'write' or 'ingest' scope" }, 403);
    }

    let parsedInput: { metadata: StudioRevisionMetadata; files: PreparedArtifact[] };
    try {
      parsedInput = await parseIngestPayload(
        c.req.header("content-type") ?? "",
        () => c.req.json(),
        () => c.req.formData().catch(() => null),
      );
    } catch (err) {
      if (err instanceof RequestValidationError) {
        return c.json(
          err.details ? { error: err.message, details: err.details } : { error: err.message },
          err.status,
        );
      }
      return c.json({ error: "Invalid Studio revision ingest request" }, 400);
    }

    const { metadata, files } = parsedInput;
    const idemCheck = validateRevisionIdempotencyKey(
      c.req.header("idempotency-key"),
      metadata.projectId,
      metadata.revisionId,
    );
    if (!idemCheck.ok) {
      return c.json({ error: idemCheck.error }, 400);
    }

    const idempotencyKey = idemCheck.key;
    const requestHash = computeRevisionRequestHash(
      metadata.projectId,
      metadata.revisionId,
      files,
    );
    const { orgId } = principal;

    const preflight = await withOrgTx(orgId, async (tx) => {
      const [existingIdem] = await tx
        .select()
        .from(ingestIdempotencyKeys)
        .where(
          and(
            eq(ingestIdempotencyKeys.orgId, orgId),
            eq(ingestIdempotencyKeys.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1);

      if (existingIdem) {
        return { kind: "idempotent" as const, existing: existingIdem };
      }

      const inboxSource = await findWritableManagedInbox(tx, orgId);
      if (!inboxSource) {
        return { kind: "no_inbox" as const };
      }

      if (metadata.modelSetId) {
        const [targetSet] = await tx
          .select({ id: modelSets.id })
          .from(modelSets)
          .where(and(eq(modelSets.id, metadata.modelSetId), eq(modelSets.orgId, orgId)))
          .limit(1);
        if (!targetSet) {
          return { kind: "missing_model_set" as const };
        }
      }

      return { kind: "proceed" as const, inboxSource };
    });

    if (preflight.kind === "idempotent") {
      if (preflight.existing.requestHash !== requestHash) {
        return c.json(
          { error: `Idempotency-Key "${idempotencyKey}" already exists with different payload` },
          409,
        );
      }
      return c.json({ ...preflight.existing.responseJson, replayed: true }, 200);
    }

    if (preflight.kind === "no_inbox") {
      return c.json(
        { error: "No Managed Inbox storage source configured for this workspace" },
        404,
      );
    }

    if (preflight.kind === "missing_model_set") {
      return c.json({ error: "Target Model Set not found" }, 404);
    }

    const driver = createStorageDriver(preflight.inboxSource);
    if (driver.isReadOnly) {
      return c.json({ error: new ReadOnlyStorageError().message }, 403);
    }

    const attemptId = crypto.randomUUID();
    const projectSegment = encodeStoragePathSegment(metadata.projectId);
    const revisionSegment = encodeStoragePathSegment(metadata.revisionId);
    const stagingPaths: string[] = [];

    for (const file of files) {
      const stagedStat = await driver.writeBytes(
        `studio-staging/${attemptId}/${file.filename}`,
        file.bytes,
      );
      stagingPaths.push(stagedStat.relativePath);
    }

    const publicOrigin = resolvePublicOrigin(c);
    const resolvedRights = inferUsageRights(metadata.usageRights ?? "owned", metadata.licenseSpdx);
    const commercial = isCommercialAllowed(undefined, metadata.licenseSpdx, resolvedRights);

    try {
      const committed = await withOrgTx(orgId, async (tx) => {
        // Serialize concurrent ingests sharing an org + Idempotency-Key before writing permanent paths.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${orgId}:${idempotencyKey}`}, 0))`,
        );

        const [raceIdem] = await tx
          .select()
          .from(ingestIdempotencyKeys)
          .where(
            and(
              eq(ingestIdempotencyKeys.orgId, orgId),
              eq(ingestIdempotencyKeys.idempotencyKey, idempotencyKey),
            ),
          )
          .limit(1);

        if (raceIdem) {
          return { kind: "idempotent" as const, existing: raceIdem };
        }

        const storedArtifacts: Array<PreparedArtifact & { relativePath: string; mtimeMs: number }> =
          [];
        for (let idx = 0; idx < files.length; idx++) {
          const file = files[idx]!;
          const stagedBytes = await driver.readBytes(stagingPaths[idx]!);
          const stat = await driver.writeBytes(
            `studio/${projectSegment}/${revisionSegment}/${file.filename}`,
            stagedBytes,
          );
          storedArtifacts.push({
            ...file,
            relativePath: stat.relativePath,
            mtimeMs: stat.mtimeMs,
          });
        }

        let targetModelSet = metadata.modelSetId
          ? (
              await tx
                .select()
                .from(modelSets)
                .where(and(eq(modelSets.id, metadata.modelSetId), eq(modelSets.orgId, orgId)))
                .limit(1)
            )[0]
          : (
              await tx
                .select()
                .from(modelSets)
                .where(and(eq(modelSets.orgId, orgId), eq(modelSets.cadProjectId, metadata.projectId)))
                .limit(1)
            )[0];

        const nextCadMeta = buildUpdatedCadMetadata(targetModelSet?.cadMetadataJson, metadata);
        const now = new Date();

        if (targetModelSet) {
          const [updated] = await tx
            .update(modelSets)
            .set({
              name: metadata.title ?? metadata.projectName ?? targetModelSet.name,
              ...(metadata.description !== undefined ? { description: metadata.description } : {}),
              ...(metadata.notes !== undefined ? { notes: metadata.notes } : {}),
              ...(metadata.sourceUrl !== undefined ? { sourceUrl: metadata.sourceUrl || null } : {}),
              licenseSpdx: metadata.licenseSpdx,
              usageRights: resolvedRights,
              ...(metadata.rightsHolder !== undefined
                ? { rightsHolder: metadata.rightsHolder?.trim() || null }
                : {}),
              commercialPrintsAllowed: commercial,
              cadProjectId: metadata.projectId,
              cadRevisionId: metadata.revisionId,
              cadParentRevisionId: metadata.parentRevisionId ?? null,
              cadEngine: metadata.cadEngine,
              cadMetadataJson: nextCadMeta,
              updatedAt: now,
            })
            .where(and(eq(modelSets.id, targetModelSet.id), eq(modelSets.orgId, orgId)))
            .returning();
          targetModelSet = updated!;
        } else {
          const [created] = await tx
            .insert(modelSets)
            .values({
              orgId,
              name: metadata.title ?? metadata.projectName,
              description: metadata.description ?? null,
              notes: metadata.notes ?? null,
              sourceUrl: metadata.sourceUrl || null,
              licenseSpdx: metadata.licenseSpdx,
              usageRights: resolvedRights,
              rightsHolder: metadata.rightsHolder?.trim() || null,
              commercialPrintsAllowed: commercial,
              cadProjectId: metadata.projectId,
              cadRevisionId: metadata.revisionId,
              cadParentRevisionId: metadata.parentRevisionId ?? null,
              cadEngine: metadata.cadEngine,
              cadMetadataJson: nextCadMeta,
            })
            .returning();
          targetModelSet = created!;
        }

        const fileSummaries: StudioRevisionFileSummary[] = [];
        const queuedJobs: Array<{ jobId: string; jobType: string }> = [];

        for (let idx = 0; idx < storedArtifacts.length; idx++) {
          const item = storedArtifacts[idx]!;
          const [existingFile] = await tx
            .select()
            .from(fileEntries)
            .where(
              and(
                eq(fileEntries.orgId, orgId),
                eq(fileEntries.storageSourceId, preflight.inboxSource.id),
                eq(fileEntries.relativePath, item.relativePath),
                isNull(fileEntries.innerPath),
              ),
            )
            .limit(1);

          const extractedMetaJson = {
            cadProvenance: {
              projectId: metadata.projectId,
              revisionId: metadata.revisionId,
              parentRevisionId: metadata.parentRevisionId ?? null,
              cadEngine: metadata.cadEngine,
              role: item.role,
            },
          };

          const dimensionsMm =
            metadata.dimensionsMm && (item.category === "mesh" || item.category === "cad")
              ? metadata.dimensionsMm
              : null;

          let fileEntryId: string;
          if (existingFile) {
            const [updatedFile] = await tx
              .update(fileEntries)
              .set({
                filename: item.filename,
                format: item.format,
                category: item.category,
                sizeBytes: item.sizeBytes,
                sha256: item.sha256,
                mtimeMs: item.mtimeMs,
                dimensionsMm: dimensionsMm ?? existingFile.dimensionsMm,
                extractedMetaJson: {
                  ...(existingFile.extractedMetaJson ?? {}),
                  ...extractedMetaJson,
                },
                licenseSpdx: metadata.licenseSpdx,
                usageRights: resolvedRights,
                ...(metadata.rightsHolder !== undefined
                  ? { rightsHolder: metadata.rightsHolder?.trim() || null }
                  : {}),
                commercialPrintsAllowed: commercial,
                updatedAt: now,
              })
              .where(and(eq(fileEntries.id, existingFile.id), eq(fileEntries.orgId, orgId)))
              .returning({ id: fileEntries.id });
            fileEntryId = updatedFile!.id;
          } else {
            const [insertedFile] = await tx
              .insert(fileEntries)
              .values({
                orgId,
                storageSourceId: preflight.inboxSource.id,
                relativePath: item.relativePath,
                filename: item.filename,
                format: item.format,
                category: item.category,
                sizeBytes: item.sizeBytes,
                sha256: item.sha256,
                mtimeMs: item.mtimeMs,
                dimensionsMm,
                extractedMetaJson,
                licenseSpdx: metadata.licenseSpdx,
                usageRights: resolvedRights,
                rightsHolder: metadata.rightsHolder?.trim() || null,
                commercialPrintsAllowed: commercial,
              })
              .returning({ id: fileEntries.id });
            fileEntryId = insertedFile!.id;
          }

          await tx
            .insert(modelSetItems)
            .values({
              modelSetId: targetModelSet.id,
              fileEntryId,
              sortOrder: idx,
              role: item.role,
            })
            .onConflictDoUpdate({
              target: [modelSetItems.modelSetId, modelSetItems.fileEntryId],
              set: { sortOrder: idx, role: item.role },
            });

          let jobId: string | null = null;
          if (shouldEnqueueGeometryJob(item.format, item.category)) {
            const jobType = item.format === "zip" ? "scan_storage_source" : "process_geometry";
            const createdJob = await insertJobRow(tx, {
              orgId,
              jobType,
              lane: "interactive",
              payload:
                jobType === "scan_storage_source"
                  ? { storageSourceId: preflight.inboxSource.id, fileEntryId }
                  : { fileEntryId },
            });
            if (createdJob) {
              jobId = createdJob.id;
              queuedJobs.push({ jobId: createdJob.id, jobType });
            }
          }

          fileSummaries.push({
            fileEntryId,
            filename: item.filename,
            format: item.format,
            category: item.category,
            role: item.role,
            sizeBytes: item.sizeBytes,
            sha256: item.sha256,
            relativePath: item.relativePath,
            jobId,
          });
        }

        await linkStudioSlices(tx, orgId, targetModelSet.id, fileSummaries);

        for (const rawTag of metadata.tags) {
          const normalized = rawTag.trim().toLowerCase();
          if (!normalized) continue;
          let [tagRow] = await tx
            .select()
            .from(tags)
            .where(and(eq(tags.orgId, orgId), eq(tags.name, normalized)))
            .limit(1);
          if (!tagRow) {
            [tagRow] = await tx.insert(tags).values({ orgId, name: normalized }).returning();
          }
          if (tagRow) {
            await tx
              .insert(modelSetTags)
              .values({ modelSetId: targetModelSet.id, tagId: tagRow.id })
              .onConflictDoNothing();
          }
        }

        const responsePayload: StudioRevisionIngestResponse = {
          idempotencyKey,
          replayed: false,
          modelSetId: targetModelSet.id,
          modelSetUrl: `${publicOrigin}/models/${targetModelSet.id}`,
          projectId: metadata.projectId,
          revisionId: metadata.revisionId,
          parentRevisionId: metadata.parentRevisionId ?? null,
          cadEngine: metadata.cadEngine,
          files: fileSummaries,
          jobIds: queuedJobs.map((j) => j.jobId),
        };

        await tx.insert(ingestIdempotencyKeys).values({
          orgId,
          idempotencyKey,
          requestHash,
          modelSetId: targetModelSet.id,
          responseJson: responsePayload as unknown as Record<string, unknown>,
        });

        return { kind: "created" as const, responsePayload, queuedJobs };
      });

      if (committed.kind === "idempotent") {
        if (committed.existing.requestHash !== requestHash) {
          return c.json(
            { error: `Idempotency-Key "${idempotencyKey}" already exists with different payload` },
            409,
          );
        }
        return c.json({ ...committed.existing.responseJson, replayed: true }, 200);
      }

      for (const job of committed.queuedJobs) {
        await publishLiveEvent({
          type: "job.queued",
          orgId,
          jobId: job.jobId,
          message: `Queued ${job.jobType}`,
          timestamp: new Date().toISOString(),
        });
      }

      return c.json(committed.responsePayload, 201);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const winning = await withOrgTx(orgId, async (tx) => {
          const [row] = await tx
            .select()
            .from(ingestIdempotencyKeys)
            .where(
              and(
                eq(ingestIdempotencyKeys.orgId, orgId),
                eq(ingestIdempotencyKeys.idempotencyKey, idempotencyKey),
              ),
            )
            .limit(1);
          return row ?? null;
        });
        if (winning) {
          if (winning.requestHash !== requestHash) {
            return c.json(
              {
                error: `Idempotency-Key "${idempotencyKey}" already exists with different payload`,
              },
              409,
            );
          }
          return c.json({ ...winning.responseJson, replayed: true }, 200);
        }
      }
      throw err;
    } finally {
      for (const stagedPath of stagingPaths) {
        await driver.deleteObject(stagedPath).catch(() => undefined);
      }
    }
  });

  return app;
}

export const ingestRoutes = createIngestRoutes();
