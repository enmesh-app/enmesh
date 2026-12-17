import { and, asc, desc, eq, inArray, isNull, like, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  CAPTURE_SCOPE,
  CAPTURE_PROJECTS_SCOPE,
  CaptureProjectQuery,
  PatreonCaptureStatusQuery,
  PatreonLinkSchema,
  CaptureSourceSchema,
  projectKey,
  CaptureCandidatesSchema,
  CompleteCaptureSchema,
  classifyFileFormat,
  detectFileFormat,
  isCommercialAllowed,
  isCaptureWebPage,
} from "@enmesh/shared";
import { selectCaptureCandidates } from "../ai/capture-selection.js";
import { workspaceAiEnabled } from "../ai/workspace-consent.js";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import {
  creators,
  guideSources,
  fileEntries,
  modelSetItems,
  modelSets,
  storageSources,
  tusUploads,
  withOrgTx,
} from "../db/index.js";
import { insertJobRow } from "../jobs/queue.js";
import { overlapsReadOnlyLibrary } from "../storage/local-guard.js";
import { createDerivativesDriver, createStorageDriver } from "../storage/index.js";
import { shouldEnqueueGeometryJob } from "./ingest-helpers.js";
import { CAPTURE_STAGING, registerTusUploadRoutes } from "./tus-uploads.js";

export const captureRoutes = new Hono<{ Variables: AppVariables }>();
registerTusUploadRoutes(captureRoutes, "capture");

captureRoutes.post("/captures/suggestions", requireAuth, bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
  const principal = c.get("principal");
  if (principal.authMethod !== "api_key" || !principal.apiKeyScopes?.includes(CAPTURE_SCOPE)) {
    return c.json({ error: "A Capture API key is required." }, 403);
  }
  const parsed = CaptureCandidatesSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid Capture candidates." }, 400);
  const { orgId } = principal;
  if (!config.typesafe.captureSelectionEnabled || !config.typesafe.apiKey ||
      !await withOrgTx(orgId, tx => workspaceAiEnabled(tx, orgId))) {
    return c.json({ enabled: false });
  }
  try {
    return c.json(await selectCaptureCandidates(config.typesafe, parsed.data));
  } catch {
    return c.json({ error: "Capture suggestions are unavailable." }, 502);
  }
});

function coverFormat(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return "jpg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP")
    return "webp";
  return null;
}

// Previous versions of Capture saved the creator path and title slug. Use the same
// post ID for lookup, attachment and recapture, even after the creator renames a post.
const patreonPostId = sql<string>`substring(lower(${modelSets.sourceUrl}) from
  '^https://(?:www[.])?patreon[.]com/(?:cw/)?(?:[a-z0-9_.-]+/)?posts/(?:[^/?#]+-)?([1-9][0-9]{0,23})/?$')`;

function validBonusTarget(value?: string | null) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password &&
      !/(^|\.)patreon(?:usercontent)?\.com$/.test(url.hostname);
  } catch { return false; }
}

captureRoutes.post("/captures", requireAuth, bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, [CAPTURE_SCOPE])) {
    return c.json({ error: "A Capture API key is required." }, 403);
  }
  const parsed = CompleteCaptureSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid Capture metadata." }, 400);
  const { orgId, userId } = principal;
  const input = parsed.data;
  const source = input.sourceUrl ? new URL(input.sourceUrl) : undefined;
  const isPatreon = source && /^(www\.)?patreon\.com$/.test(source.hostname);
  const post = projectKey(input.sourceUrl);
  const postId = post?.startsWith("patreon:") ? post.slice(8) : undefined;
  if ((isPatreon && !postId) || (source && /(^|\.)patreonusercontent\.com$/.test(source.hostname))) {
    return c.json({ error: "Use the permanent post link without tracking data." }, 400);
  }
  if ((input.patreonPostDate || input.linkedModelSetId) && !postId) {
    return c.json({ error: "Choose a Patreon post for bonus details." }, 400);
  }
  if (input.linkedModelSetId && !principal.apiKeyScopes?.includes(CAPTURE_PROJECTS_SCOPE)) {
    return c.json({ error: "Linking a release requires project search." }, 403);
  }
  if (postId) input.sourceUrl = "https://www.patreon.com/posts/" + postId;
  const updates = {
    updatedAt: new Date(),
    ...(postId ? { name: input.name } : {}),
    ...(input.patreonPostDate ? { patreonPostDate: input.patreonPostDate } : {}),
    ...(input.linkedModelSetId ? { linkedModelSetId: input.linkedModelSetId } : {}),
  };
  const commercial = isCommercialAllowed(undefined, input.licenseSpdx, input.usageRights);

  const result = await withOrgTx(orgId, async (tx) => {
    let destination = input.modelSetId;
    if (input.linkedModelSetId) {
      const [linked] = await tx.select({ sourceUrl: modelSets.sourceUrl }).from(modelSets)
        .where(and(eq(modelSets.orgId, orgId), eq(modelSets.id, input.linkedModelSetId))).limit(1);
      if (!linked || !validBonusTarget(linked.sourceUrl)) {
        return { error: "Choose a saved marketplace model in this workspace.", status: 404 } as const;
      }
    }
    if (input.batchId) {
      // Serialize the first completion. There is no Model Set row to lock yet.
      const lock = [orgId, userId, input.batchId].join(":");
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
      const [previous] = await tx.select({ id: tusUploads.captureModelSetId }).from(tusUploads)
        .where(and(eq(tusUploads.orgId, orgId), eq(tusUploads.userId, userId),
          eq(tusUploads.captureBatchId, input.batchId))).limit(1);
      if (previous && !previous.id) return { error: "The destination no longer exists.", status: 409 } as const;
      destination = previous?.id ?? destination;
    }
    if (!destination && postId) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${orgId + ":" + post}, 0))`);
      const [existing] = await tx.select({ id: modelSets.id }).from(modelSets)
        .where(and(eq(modelSets.orgId, orgId), eq(patreonPostId, postId)))
        .orderBy(asc(modelSets.createdAt), asc(modelSets.id)).limit(1).for("update");
      destination = existing?.id;
    }
    if (destination) {
      const [set] = await tx.select({ url: modelSets.sourceUrl }).from(modelSets)
        .where(and(eq(modelSets.id, destination), eq(modelSets.orgId, orgId))).for("update");
      const key = post;
      // Only this user's own new batch can continue without a supported project URL.
      const matches = key ? key === projectKey(set?.url)
        : input.batchId && (set?.url ?? undefined) === input.sourceUrl;
      if (!set || !matches) return { error: "No matching Model Set.", status: 404 } as const;
    }
    // An earlier completion may have consumed the shared cover before its response was lost.
    const ids = !destination && input.coverUploadId ? [input.uploadId, input.coverUploadId] : [input.uploadId];
    const uploads = await tx
      .select({ upload: tusUploads, source: storageSources })
      .from(tusUploads)
      .innerJoin(
        storageSources,
        and(eq(storageSources.id, tusUploads.storageSourceId), eq(storageSources.orgId, orgId)),
      )
      .where(
        and(
          eq(tusUploads.orgId, orgId),
          eq(tusUploads.userId, userId),
          inArray(tusUploads.id, ids),
          like(tusUploads.relativePath, `${CAPTURE_STAGING}/%`),
        ),
      )
      .orderBy(asc(tusUploads.id))
      .for("update", { of: tusUploads });
    const primary = uploads.find((row) => row.upload.id === input.uploadId);
    if (primary?.upload.captureModelSetId) {
      if (primary.upload.captureBatchId !== (input.batchId ?? null) ||
          (destination && primary.upload.captureModelSetId !== destination)) {
        return { error: "This upload belongs to another capture.", status: 409 } as const;
      }
      return { modelSetId: primary.upload.captureModelSetId, replay: true } as const;
    }
    if (
      uploads.length !== ids.length ||
      !primary ||
      uploads.some(
        ({ upload, source }) =>
          !upload.completedAt ||
          upload.consumedAt ||
          upload.expiresAt <= new Date() ||
          source.kind === "local_ro" ||
          !source.isManagedInbox,
      )
    ) {
      return { error: "A completed upload is unavailable.", status: 409 } as const;
    }
    const format = detectFileFormat(primary.upload.filename);
    const category = classifyFileFormat(format);
    if (!["cad", "mesh", "archive"].includes(category)) {
      return { error: "Choose a supported model or archive.", status: 415 } as const;
    }
    const consume = (modelSetId: string) => tx.update(tusUploads)
      .set({ consumedAt: new Date(), captureModelSetId: modelSetId, captureBatchId: input.batchId })
      .where(and(eq(tusUploads.orgId, orgId), eq(tusUploads.id, input.uploadId)));
    if (destination && primary.upload.sha256) {
      // Compare within the locked set. Keep both versions when the name stays the same.
      const [duplicate] = await tx.select({ id: fileEntries.id }).from(modelSetItems)
        .innerJoin(fileEntries, eq(fileEntries.id, modelSetItems.fileEntryId))
        .where(and(eq(modelSetItems.modelSetId, destination), eq(fileEntries.orgId, orgId),
          postId ? undefined : eq(fileEntries.filename, primary.upload.filename),
          eq(fileEntries.sha256, primary.upload.sha256),
          isNull(fileEntries.trashState), eq(fileEntries.isHidden, false))).limit(1);
      if (duplicate) {
        if (postId) {
          await tx.update(modelSets).set(updates)
            .where(and(eq(modelSets.orgId, orgId), eq(modelSets.id, destination)));
        }
        await consume(destination);
        return { modelSetId: destination, replay: false, unchanged: true, uploads } as const;
      }
    }
    const driver = createStorageDriver(primary.source);
    const target = `capture/${primary.upload.id}/${primary.upload.filename}`;
    if (await overlapsReadOnlyLibrary(tx, driver, [target, primary.upload.relativePath])) {
      return { error: "Capture requires a writable Managed Inbox.", status: 403 } as const;
    }
    const bytes = await driver.readBytes(primary.upload.relativePath);
    if (isCaptureWebPage(bytes)) return { error: "This file contains a web page. Choose a model or archive.", status: 415 } as const;
    if (bytes.length !== primary.upload.uploadLength) {
      return { error: "The model upload is incomplete.", status: 409 } as const;
    }
    let coverThumbnailKey: string | undefined;
    const cover = uploads.find((row) => row.upload.id === input.coverUploadId);
    if (cover) {
      if (cover.upload.uploadLength > 8 * 1024 * 1024) {
        return { error: "The cover image exceeds 8 MiB.", status: 413 } as const;
      }
      const image = await createStorageDriver(cover.source).readBytes(cover.upload.relativePath);
      const coverExtension = coverFormat(image);
      if (!coverExtension) return { error: "Choose a PNG, JPEG, or WebP cover.", status: 415 } as const;
      coverThumbnailKey = `derivatives/${orgId}/capture-${primary.upload.id}.${coverExtension}`;
      const derivatives = createDerivativesDriver();
      if (await overlapsReadOnlyLibrary(tx, derivatives, [coverThumbnailKey])) {
        return { error: "Cover storage overlaps a read-only library.", status: 403 } as const;
      }
      await derivatives.writeBytes(coverThumbnailKey, image);
    }
    let creatorId: string | undefined;
    if (input.creatorName) {
      await tx.insert(creators).values({ orgId, name: input.creatorName }).onConflictDoNothing();
      const [creator] = await tx
        .select({ id: creators.id })
        .from(creators)
        .where(and(eq(creators.orgId, orgId), eq(creators.name, input.creatorName)))
        .for("key share");
      creatorId = creator?.id;
    }
    const stat = await driver.writeBytes(target, bytes);
    const rights = {
      licenseSpdx: input.licenseSpdx,
      usageRights: input.usageRights,
      rightsHolder: input.rightsHolder,
      commercialPrintsAllowed: commercial,
    };
    let [file] = await tx
      .insert(fileEntries)
      .values({
        orgId,
        storageSourceId: primary.source.id,
        filename: primary.upload.filename,
        relativePath: stat.relativePath,
        format,
        category,
        sizeBytes: stat.sizeBytes,
        mtimeMs: stat.mtimeMs,
        sha256: primary.upload.sha256,
        creatorId,
        ...rights,
      })
      .onConflictDoNothing()
      .returning({ id: fileEntries.id });
    if (!file) {
      [file] = await tx
        .update(fileEntries)
        .set({ creatorId, ...rights })
        .where(
          and(
            eq(fileEntries.orgId, orgId),
            eq(fileEntries.storageSourceId, primary.source.id),
            eq(fileEntries.relativePath, stat.relativePath),
            sql`${fileEntries.innerPath} IS NULL`,
          ),
        )
        .returning({ id: fileEntries.id });
    }
    if (!destination) {
      const [model] = await tx.insert(modelSets).values({
        orgId, name: input.name, sourceUrl: input.sourceUrl, creatorId, coverThumbnailKey, ...rights,
        patreonPostDate: input.patreonPostDate, linkedModelSetId: input.linkedModelSetId,
      }).returning({ id: modelSets.id });
      destination = model!.id;
    } else {
      await tx.update(modelSets).set(updates)
        .where(and(eq(modelSets.orgId, orgId), eq(modelSets.id, destination)));
    }
    const modelSetId = destination;
    await tx.insert(modelSetItems).values({ modelSetId, fileEntryId: file!.id, role: "part" });
    if (category === "archive" || shouldEnqueueGeometryJob(format, category)) {
      await insertJobRow(tx, {
        orgId,
        jobType: category === "archive" ? "scan_storage_source" : "process_geometry",
        lane: "interactive",
        payload: { fileEntryId: file!.id, storageSourceId: primary.source.id },
      });
    }
    await consume(modelSetId);
    if (cover) {
      await tx
        .update(tusUploads)
        .set({ consumedAt: new Date() })
        .where(and(eq(tusUploads.orgId, orgId), eq(tusUploads.id, cover.upload.id)));
    }
    return { modelSetId, replay: false, uploads } as const;
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  if (!result.replay) {
    await withOrgTx(orgId, async (tx) => {
      for (const { upload, source } of result.uploads) {
        const driver = createStorageDriver(source);
        if (!(await overlapsReadOnlyLibrary(tx, driver, [upload.relativePath]))) {
          await driver.deleteObject(upload.relativePath);
        }
      }
    }).catch((error: unknown) => {
      console.warn("[capture] staging cleanup failed", {
        modelSetId: result.modelSetId,
        error: error instanceof Error ? error.name : "Unknown",
      });
    });
  }
  const unchanged = "unchanged" in result && result.unchanged;
  return c.json({ modelSetId: result.modelSetId, ...(unchanged && { unchanged }) },
    result.replay || unchanged ? 200 : 201);
});

// Search only matching source projects. A write-only Capture key cannot list names.
captureRoutes.post("/captures/projects", requireAuth, bodyLimit({ maxSize: 2048 }), async (c) => {
  const principal = c.get("principal");
  if (principal.authMethod !== "api_key" || !principal.apiKeyScopes?.includes(CAPTURE_SCOPE) ||
      !principal.apiKeyScopes.includes(CAPTURE_PROJECTS_SCOPE)) {
    return c.json({ error: "Use a Capture key with project search." }, 403);
  }
  const parsed = CaptureProjectQuery.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Choose a valid source project." }, 400);
  const { project, search } = parsed.data;
  const [site, id] = project.split(":");
  const path = site === "printables" ? "printables[.]com(:443)?/([a-z]{2}/)?model/"
    : "makerworld[.]com(:443)?/([a-z]{2}(-[A-Za-z]{2})?/)?models/";
  const pattern = "^https://(www[.])?" + path + id + "(-|/|[?#]|$)";
  const { orgId } = principal;
  const rows = await withOrgTx(orgId, tx =>
    tx.select({ id: modelSets.id, name: modelSets.name, url: modelSets.sourceUrl }).from(modelSets)
      .where(and(eq(modelSets.orgId, orgId), sql`${modelSets.sourceUrl} ~* ${pattern}`,
        sql`strpos(lower(${modelSets.name}), lower(${search})) > 0`))
      .orderBy(desc(modelSets.updatedAt), asc(modelSets.id)).limit(21));
  const items = rows.filter(row => projectKey(row.url) === project).map(({ id, name }) => ({ id, name }));
  return c.json({ items: items.slice(0, 20), more: rows.length > 20 });
});

captureRoutes.post("/captures/patreon/status", requireAuth, bodyLimit({ maxSize: 4096 }), async (c) => {
  const principal = c.get("principal");
  if (principal.authMethod !== "api_key" || !principal.apiKeyScopes?.includes(CAPTURE_SCOPE) ||
      !principal.apiKeyScopes.includes(CAPTURE_PROJECTS_SCOPE)) {
    return c.json({ error: "Use a Capture key with project search." }, 403);
  }
  const parsed = PatreonCaptureStatusQuery.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Choose valid post IDs." }, 400);
  const { postIds } = parsed.data;
  if (!postIds.length) return c.json({ items: [] });
  const rows = await withOrgTx(principal.orgId, tx => tx.selectDistinctOn([patreonPostId], {
    id: modelSets.id, name: modelSets.name, postId: patreonPostId,
    linkedModelSetId: modelSets.linkedModelSetId,
  }).from(modelSets).where(and(eq(modelSets.orgId, principal.orgId), inArray(patreonPostId, postIds)))
    .orderBy(patreonPostId, asc(modelSets.createdAt), asc(modelSets.id)));
  return c.json({ items: rows.map(row => ({ ...row, linkedModelSetId: row.linkedModelSetId ?? undefined })) });
});

captureRoutes.post("/captures/patreon/link", requireAuth, bodyLimit({ maxSize: 1024 }), async (c) => {
  const principal = c.get("principal");
  if (principal.authMethod !== "api_key" || !principal.apiKeyScopes?.includes(CAPTURE_SCOPE) ||
      !principal.apiKeyScopes.includes(CAPTURE_PROJECTS_SCOPE)) {
    return c.json({ error: "Use a Capture key with project search." }, 403);
  }
  const parsed = PatreonLinkSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Choose a post and saved model." }, 400);
  const { postId, linkedModelSetId } = parsed.data;
  const changed = await withOrgTx(principal.orgId, async tx => {
    const [target] = await tx.select({ url: modelSets.sourceUrl }).from(modelSets)
      .where(and(eq(modelSets.orgId, principal.orgId), eq(modelSets.id, linkedModelSetId))).limit(1);
    if (!target || !validBonusTarget(target.url)) return false;
    const rows = await tx.select({ id: modelSets.id, url: modelSets.sourceUrl }).from(modelSets)
      .where(and(eq(modelSets.orgId, principal.orgId),
        eq(patreonPostId, postId)))
      .orderBy(asc(modelSets.createdAt), asc(modelSets.id)).limit(1).for("update");
    const post = rows[0];
    if (!post || projectKey(post.url) !== "patreon:" + postId) return false;
    await tx.update(modelSets).set({ linkedModelSetId, updatedAt: new Date() })
      .where(and(eq(modelSets.orgId, principal.orgId), eq(modelSets.id, post.id)));
    return true;
  });
  return changed ? c.json({ status: "linked" }) : c.json({ error: "No matching post or model." }, 404);
});

captureRoutes.post("/captures/source", requireAuth, bodyLimit({ maxSize: 512 * 1024 }), async (c) => {
  const principal = c.get("principal");
  if (principal.authMethod !== "api_key" || !principal.apiKeyScopes?.includes(CAPTURE_SCOPE)) {
    return c.json({ error: "A Capture API key is required." }, 403);
  }
  const parsed = CaptureSourceSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid guide source." }, 400);
  const { modelSetId, source } = parsed.data;
  const { orgId } = principal;
  const saved = await withOrgTx(orgId, async tx => {
    // Serialize visits, including two tabs saving a section at the same time.
    const [set] = await tx.select({ url: modelSets.sourceUrl }).from(modelSets)
      .where(and(eq(modelSets.orgId, orgId), eq(modelSets.id, modelSetId))).for("update");
    if (!set || projectKey(set.url) !== projectKey(source.url)) return;
    const scope = and(eq(guideSources.orgId, orgId), eq(guideSources.modelSetId, modelSetId));
    const [last] = await tx.select({
      same: sql<boolean>`${guideSources.source} = ${JSON.stringify(source)}::jsonb`,
    }).from(guideSources).where(and(scope, eq(guideSources.section, source.section)))
      .orderBy(desc(guideSources.version)).limit(1);
    if (last?.same) return "unchanged";
    const [latest] = await tx.select({ version: guideSources.version }).from(guideSources)
      .where(scope).orderBy(desc(guideSources.version)).limit(1);
    await tx.insert(guideSources).values({ orgId, modelSetId, version: (latest?.version ?? 0) + 1,
      section: source.section, source });
    return "saved";
  });
  if (!saved) return c.json({ error: "No matching Model Set." }, 404);
  return c.json({ status: saved }, saved === "saved" ? 201 : 200);
});
