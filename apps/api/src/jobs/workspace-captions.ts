import { randomUUID } from "node:crypto";
import { WorkspaceCaptionProviderSchema, type LiveEvent } from "@enmesh/shared";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isRenderedThumbnail, readMatchingThumbnail } from "../ai/duplicate-thumbnail-matching.js";
import { requestWorkspaceCaption, validWorkspaceCaptionModel, type WorkspaceCaption } from "../ai/workspace-captions.js";
import { readWorkspaceProviderKey } from "../ai/workspace-provider-keys.js";
import { config } from "../config.js";
import { aiEnrichments, db, fileEntries, jobs, organizations, withOrgTx, workspaceSettings } from "../db/index.js";
import { publishLiveEvent } from "./queue.js";

const jobPayloadSchema = z.object({
  fileEntryId: z.string().uuid(),
  sha256: z.string().min(1).max(128),
  provider: WorkspaceCaptionProviderSchema,
  model: z.string().min(1).max(120),
});
type CaptionPayload = z.infer<typeof jobPayloadSchema>;
type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

type CaptionJob = {
  id: string;
  orgId: string;
  attempts: number;
  maxAttempts: number;
  payload: unknown;
  status: "running" | "failed";
};
type Outcome =
  | { kind: "skip" | "retry"; message: string }
  | { kind: "caption"; payload: CaptionPayload; thumbnailKey: string; apiKey: string; result: WorkspaceCaption };

async function claimCaptionJob(tx: OrgTx, orgId: string, lease: string) {
  const { rows } = await tx.execute<CaptionJob>(sql`
    WITH next_job AS (
      SELECT id FROM jobs
      WHERE org_id = ${orgId}::uuid AND job_type = 'analyze_workspace_thumbnail' AND (
        (status = 'queued' AND run_after <= now()) OR
        (status = 'running' AND locked_at <= now() - interval '2 minutes')
      )
      ORDER BY run_after, created_at, id
      FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE jobs j SET
      status = CASE WHEN j.attempts >= j.max_attempts THEN 'failed'::job_status ELSE 'running'::job_status END,
      attempts = least(j.attempts + 1, j.max_attempts),
      locked_by = CASE WHEN j.attempts >= j.max_attempts THEN NULL ELSE ${lease} END,
      locked_at = CASE WHEN j.attempts >= j.max_attempts THEN NULL ELSE now() END,
      last_error = CASE WHEN j.attempts >= j.max_attempts THEN 'Caption job did not finish.' ELSE NULL END,
      updated_at = now()
    FROM next_job WHERE j.id = next_job.id AND j.org_id = ${orgId}::uuid
    RETURNING j.id, j.org_id AS "orgId", j.attempts, j.max_attempts AS "maxAttempts",
      j.payload_json AS payload, j.status
  `);
  return rows[0];
}

async function currentThumbnail(tx: OrgTx, orgId: string, payload: CaptionPayload) {
  await tx.select({ orgId: workspaceSettings.orgId }).from(workspaceSettings)
    .where(eq(workspaceSettings.orgId, orgId)).for("share");
  await tx.select({ id: fileEntries.id }).from(fileEntries)
    .where(and(eq(fileEntries.orgId, orgId), eq(fileEntries.id, payload.fileEntryId))).for("share");
  const { rows } = await tx.execute<{ thumbnailKey: string }>(sql`
    SELECT thumbnail_key AS "thumbnailKey" FROM vision_caption_candidates
    WHERE org_id = ${orgId}::uuid AND id = ${payload.fileEntryId}::uuid AND sha256 = ${payload.sha256}
      AND provider = ${payload.provider} AND model = ${payload.model}
  `);
  return rows[0]?.thumbnailKey ?? null;
}

async function generateCaption(job: CaptionJob): Promise<Outcome> {
  const parsed = jobPayloadSchema.safeParse(job.payload);
  if (!parsed.success || !validWorkspaceCaptionModel(parsed.data.provider, parsed.data.model)) {
    return { kind: "skip", message: "Caption skipped because the model configuration is invalid." };
  }
  const payload = parsed.data;
  const inputs = await withOrgTx(job.orgId, async tx => {
    const thumbnailKey = await currentThumbnail(tx, job.orgId, payload);
    if (!isRenderedThumbnail(job.orgId, payload.fileEntryId, thumbnailKey)) return null;
    const stored = await readWorkspaceProviderKey(tx, job.orgId, payload.provider, true);
    if (stored.status !== "available") return null;
    const image = await readMatchingThumbnail(config.derivativesDir, thumbnailKey);
    return image ? { thumbnailKey, apiKey: stored.apiKey, image } : null;
  });
  if (!inputs) return { kind: "skip", message: "Caption skipped because the preview or workspace key is unavailable." };
  try {
    const result = await requestWorkspaceCaption(payload.provider, payload.model, inputs.apiKey, inputs.image);
    return { kind: "caption", payload, thumbnailKey: inputs.thumbnailKey, apiKey: inputs.apiKey, result };
  } catch {
    return { kind: "retry", message: "The workspace caption provider did not return a usable caption." };
  }
}

async function applyCaption(tx: OrgTx, orgId: string, outcome: Extract<Outcome, { kind: "caption" }>) {
  const { payload, thumbnailKey, apiKey, result } = outcome;
  if (await currentThumbnail(tx, orgId, payload) !== thumbnailKey) {
    return { kind: "skip", message: "Caption skipped because the file or configuration changed." } as const;
  }
  const key = await readWorkspaceProviderKey(tx, orgId, payload.provider, true);
  if (key.status !== "available" || key.apiKey !== apiKey) {
    return { kind: "retry", message: "The workspace caption key changed." } as const;
  }
  await tx.insert(aiEnrichments).values({
    orgId, fileEntryId: payload.fileEntryId, provider: payload.provider, model: payload.model,
    description: result.caption, suggestedTags: result.tags, visionSourceSha256: payload.sha256,
  }).onConflictDoUpdate({
    target: [aiEnrichments.orgId, aiEnrichments.fileEntryId, aiEnrichments.provider, aiEnrichments.model],
    targetWhere: sql`vision_source_sha256 IS NOT NULL`,
    set: { description: result.caption, suggestedTags: result.tags, visionSourceSha256: payload.sha256, createdAt: new Date() },
  });
  return { kind: "saved", message: "Thumbnail caption saved." } as const;
}

async function finishCaptionJob(job: CaptionJob, lease: string, outcome: Outcome) {
  return withOrgTx(job.orgId, async tx => {
    const claimed = and(eq(jobs.id, job.id), eq(jobs.orgId, job.orgId), eq(jobs.status, "running"), eq(jobs.lockedBy, lease));
    const [lock] = await tx.select({ id: jobs.id }).from(jobs).where(claimed).for("update");
    if (!lock) return undefined;
    const result = outcome.kind === "caption" ? await applyCaption(tx, job.orgId, outcome) : outcome;
    const status = result.kind !== "retry" ? "completed" : job.attempts < job.maxAttempts ? "queued" : "failed";
    await tx.update(jobs).set({
      status,
      progress: status === "completed" ? 100 : 0,
      progressMessage: result.message,
      lastError: status === "completed" ? null : result.message,
      lockedBy: null,
      lockedAt: null,
      updatedAt: new Date(),
      ...(status === "queued" ? { runAfter: sql`now() + interval '10 seconds'` } : {}),
    }).where(claimed);
    return { status, message: result.message };
  });
}

function notifyCaption(job: CaptionJob, type: LiveEvent["type"], message: string) {
  return publishLiveEvent({ type, orgId: job.orgId, jobId: job.id, message, timestamp: new Date().toISOString() });
}

export async function runNextWorkspaceCaptionJob(orgId: string) {
  const lease = `workspace-caption-${randomUUID()}`;
  const job = await withOrgTx(orgId, tx => claimCaptionJob(tx, orgId, lease));
  if (!job) return false;
  if (job.status === "failed") {
    await notifyCaption(job, "job.failed", "Caption job did not finish.");
    return true;
  }
  await notifyCaption(job, "job.started", "Generating a workspace thumbnail caption.");
  const outcome = await generateCaption(job);
  const finished = await finishCaptionJob(job, lease, outcome);
  if (finished?.status === "completed") await notifyCaption(job, "job.completed", finished.message);
  if (finished?.status === "failed") await notifyCaption(job, "job.failed", finished.message);
  return true;
}

export function startWorkspaceCaptionQueue() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const workspaces = await db.select({ id: organizations.id }).from(organizations);
      for (const workspace of workspaces) await runNextWorkspaceCaptionJob(workspace.id);
    } catch {
      console.warn("[workspace captions] Job processing failed.");
    } finally {
      running = false;
    }
  }, 1_500);
  timer.unref();
}
