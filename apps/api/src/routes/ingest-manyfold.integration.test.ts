import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createAdaptorServer } from "@hono/node-server";
import { StudioRevisionIngestResponseSchema } from "@enmesh/shared";
import { eq, inArray } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { generateApiKey } from "../auth/better-auth.js";
import { config } from "../config.js";
import {
  apiKeys,
  db,
  fileEntries,
  jobs,
  memberships,
  modelSets,
  organizations,
  storageSources,
  users,
  withOrgTx,
} from "../db/index.js";
import { runMigrations } from "../db/migrate.js";

const execFileAsync = promisify(execFile);

const MANYFOLD_PY_DIR =
  process.env.ENMESH_STUDIO_DIR ||
  "/Users/cpritchett/.gemini/antigravity/brain/19a49eb8-d82b-4cfb-a943-e2b0be97cd79/scratch/enmesh-studio";
const MANYFOLD_PY_PATH = path.join(MANYFOLD_PY_DIR, "workbench", "manyfold.py");

async function checkDbReachable(): Promise<boolean> {
  const probe = new pg.Pool({
    connectionString: config.databaseUrl,
    connectionTimeoutMillis: 1500,
  });
  try {
    await probe.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await probe.end().catch(() => undefined);
  }
}

const dbAvailable = !!process.env.DATABASE_URL?.trim() && await checkDbReachable();
if (!dbAvailable && process.env.ENMESH_REQUIRE_DB_TESTS === "1") {
  throw new Error("ENMESH_REQUIRE_DB_TESTS=1 is set, but PostgreSQL is not reachable");
}

describe.skipIf(!dbAvailable)("Studio ingest & Manyfold v0 PostgreSQL/RLS integration", () => {
  const app = createApp();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const tempDirs: string[] = [];

  let orgAId = "";
  let orgBId = "";
  let orgAReadKey = "";
  let orgAReadWriteKey = "";
  let orgAUploadWriteKey = "";
  let orgBKey = "";
  let orgAInboxDir = "";
  let orgARoDir = "";
  let orgBInboxDir = "";

  beforeAll(async () => {
    await runMigrations();

    const suffix = crypto.randomUUID().slice(0, 8);
    orgAInboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-test-inbox-a-"));
    orgARoDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-test-ro-a-"));
    orgBInboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-test-inbox-b-"));
    tempDirs.push(orgAInboxDir, orgARoDir, orgBInboxDir);

    const userAId = `test-user-a-${suffix}`;
    const userBId = `test-user-b-${suffix}`;
    createdUserIds.push(userAId, userBId);

    await db.insert(users).values([
      {
        id: userAId,
        name: "Studio Tester A",
        email: `tester-a-${suffix}@example.test`,
        emailVerified: true,
      },
      {
        id: userBId,
        name: "Studio Tester B",
        email: `tester-b-${suffix}@example.test`,
        emailVerified: true,
      },
    ]);

    const [orgA] = await db
      .insert(organizations)
      .values({
        name: `Test Org A ${suffix}`,
        slug: `test-org-a-${suffix}`,
        isPersonal: false,
      })
      .returning();
    const [orgB] = await db
      .insert(organizations)
      .values({
        name: `Test Org B ${suffix}`,
        slug: `test-org-b-${suffix}`,
        isPersonal: false,
      })
      .returning();

    orgAId = orgA!.id;
    orgBId = orgB!.id;
    createdOrgIds.push(orgAId, orgBId);

    await withOrgTx(orgAId, async (tx) => {
      await tx.insert(memberships).values({ orgId: orgAId, userId: userAId, role: "owner" });
      await tx.insert(storageSources).values([
        {
          orgId: orgAId,
          name: "Managed Inbox A",
          kind: "local_rw",
          isManagedInbox: true,
          configJson: { rootPath: orgAInboxDir },
        },
        {
          orgId: orgAId,
          name: "Read Only Archive A",
          kind: "local_ro",
          isManagedInbox: false,
          configJson: { rootPath: orgARoDir },
        },
      ]);
    });

    await withOrgTx(orgBId, async (tx) => {
      await tx.insert(memberships).values({ orgId: orgBId, userId: userBId, role: "owner" });
      await tx.insert(storageSources).values({
        orgId: orgBId,
        name: "Managed Inbox B",
        kind: "local_rw",
        isManagedInbox: true,
        configJson: { rootPath: orgBInboxDir },
      });
    });

    const kRead = generateApiKey();
    const kRw = generateApiKey();
    const kUpload = generateApiKey();
    const kB = generateApiKey();
    orgAReadKey = kRead.rawKey;
    orgAReadWriteKey = kRw.rawKey;
    orgAUploadWriteKey = kUpload.rawKey;
    orgBKey = kB.rawKey;

    await withOrgTx(orgAId, (tx) =>
      tx.insert(apiKeys).values([
        {
          orgId: orgAId,
          userId: userAId,
          name: "Read Only",
          keyPrefix: kRead.prefix,
          keyHash: kRead.hash,
          scopes: ["read"],
        },
        {
          orgId: orgAId,
          userId: userAId,
          name: "Read Write",
          keyPrefix: kRw.prefix,
          keyHash: kRw.hash,
          scopes: ["read", "write"],
        },
        {
          orgId: orgAId,
          userId: userAId,
          name: "Studio Upload",
          keyPrefix: kUpload.prefix,
          keyHash: kUpload.hash,
          scopes: ["upload", "write"],
        },
      ]),
    );

    await withOrgTx(orgBId, (tx) =>
      tx.insert(apiKeys).values({
        orgId: orgBId,
        userId: userBId,
        name: "Org B Full",
        keyPrefix: kB.prefix,
        keyHash: kB.hash,
        scopes: ["read", "write", "upload", "ingest"],
      }),
    );
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db.delete(organizations).where(inArray(organizations.id, createdOrgIds)).catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => undefined);
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it("enforces auth, Idempotency-Key, Managed Inbox storage, job queuing, and RLS on POST /api/v1/ingest/revisions", async () => {
    const projectId = `proj-${crypto.randomUUID().slice(0, 8)}`;
    const scBytes = Buffer.from('{"format":"solidcraft","version":1}');
    const stepBytes = Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n");
    const stlBytes = Buffer.from("solid cup\nendsolid cup\n");
    const programBytes = Buffer.from('[{"op":"solid.cylinder","params":{"radius":20,"height":40}}]');
    const gcodeBytes = Buffer.from("G28 ; home\n");

    const basePayload = {
      projectId,
      projectName: "Gridfinity Cup",
      revisionId: "rev-1",
      parentRevisionId: null,
      cadEngine: "solidcraft",
      cadEngineVersion: "0.57.0",
      licenseSpdx: "MIT",
      usageRights: "owned",
      rightsHolder: "Test Studio",
      tags: ["gridfinity", "solidcraft"],
      dimensionsMm: { x: 42, y: 42, z: 40 },
      measurements: [{ name: "outer_diameter", valueMm: 42, targetMm: 42, passed: true }],
      files: [
        { filename: "model.sc", contentBase64: scBytes.toString("base64") },
        { filename: "model.step", contentBase64: stepBytes.toString("base64") },
        { filename: "model.stl", contentBase64: stlBytes.toString("base64") },
        { filename: "program.json", contentBase64: programBytes.toString("base64") },
        { filename: "plate.gcode", contentBase64: gcodeBytes.toString("base64") },
      ],
    };

    // 1. Missing/invalid API key rejected
    const unauthRes = await app.request("/api/v1/ingest/revisions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `enmesh-rev:${projectId}:rev-1`,
      },
      body: JSON.stringify(basePayload),
    });
    expect(unauthRes.status).toBe(401);

    // 2. Read-only key rejected
    const readOnlyRes = await app.request("/api/v1/ingest/revisions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": orgAReadKey,
        "Idempotency-Key": `enmesh-rev:${projectId}:rev-1`,
      },
      body: JSON.stringify(basePayload),
    });
    expect(readOnlyRes.status).toBe(403);

    // 3. Mismatched Idempotency-Key rejected
    const badKeyRes = await app.request("/api/v1/ingest/revisions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": orgAReadWriteKey,
        "Idempotency-Key": `enmesh-rev:${projectId}:wrong-rev`,
      },
      body: JSON.stringify(basePayload),
    });
    expect(badKeyRes.status).toBe(400);

    // 4. Initial ingest succeeds (201)
    const createRes = await app.request("/api/v1/ingest/revisions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": orgAReadWriteKey,
        "Idempotency-Key": `enmesh-rev:${projectId}:rev-1`,
      },
      body: JSON.stringify(basePayload),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      replayed: boolean;
      modelSetId: string;
      files: Array<{ fileEntryId: string; sha256: string; filename: string; role: string; relativePath: string; jobId: string | null }>;
      jobIds: string[];
    };
    expect(createdBody.replayed).toBe(false);
    expect(createdBody.files).toHaveLength(5);
    expect(createdBody.jobIds).toHaveLength(4); // .sc, .step, .stl, .gcode

    const slice = createdBody.files.find((f) => f.filename === "plate.gcode")!;
    const source = createdBody.files.find((f) => f.filename === "model.stl")!;
    const setPath = `/api/v1/model-sets/${createdBody.modelSetId}`;
    const history = async () => {
      const res = await app.request(setPath, { headers: { "X-API-Key": orgAReadKey } });
      expect(res.status).toBe(200);
      return (await res.json() as { gcodeRevisions: unknown[] }).gcodeRevisions;
    };
    const link = {
      fileEntryId: slice.fileEntryId, sourceFileEntryId: source.fileEntryId,
      sha256: crypto.createHash("sha256").update(gcodeBytes).digest("hex"),
      sourceSha256: crypto.createHash("sha256").update(stlBytes).digest("hex"),
    };
    const save = (key: string, data = link) => app.request(`${setPath}/gcode-revisions`, {
      method: "POST", headers: { "X-API-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    expect(await history()).toEqual([expect.objectContaining({ ...link, version: 1 })]);
    expect((await save(orgAReadKey)).status).toBe(403);
    expect((await save(orgBKey)).status).toBe(404);
    expect((await save(orgAReadWriteKey, { ...link, sourceSha256: "0".repeat(64) })).status).toBe(409);
    expect((await save(orgAReadWriteKey, { ...link, sourceFileEntryId: slice.fileEntryId })).status).toBe(404);
    expect((await save(orgAReadWriteKey)).status).toBe(200);
    expect(await history()).toHaveLength(1);

    // Files stored in local_rw Managed Inbox, never in local_ro
    for (const file of createdBody.files) {
      const storedPath = path.join(orgAInboxDir, file.relativePath);
      expect(fsSync.existsSync(storedPath)).toBe(true);
    }
    expect(await fs.readdir(orgARoDir)).toEqual([]);

    // 5. Idempotent replay returns 200 without duplicating files or Model Sets
    const replayRes = await app.request("/api/v1/ingest/revisions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": orgAReadWriteKey,
        "Idempotency-Key": `enmesh-rev:${projectId}:rev-1`,
      },
      body: JSON.stringify(basePayload),
    });
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as { replayed: boolean; modelSetId: string };
    expect(replayBody.replayed).toBe(true);
    expect(replayBody.modelSetId).toBe(createdBody.modelSetId);

    // 6. Modified payload with same Idempotency-Key returns 409 Conflict
    const conflictPayload = {
      ...basePayload,
      files: [
        ...basePayload.files.slice(0, 4),
        { filename: "plate.gcode", contentBase64: Buffer.from("G28 ; modified\n").toString("base64") },
      ],
    };
    const conflictRes = await app.request("/api/v1/ingest/revisions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": orgAReadWriteKey,
        "Idempotency-Key": `enmesh-rev:${projectId}:rev-1`,
      },
      body: JSON.stringify(conflictPayload),
    });
    expect(conflictRes.status).toBe(409);

    // 7. Subsequent revision updates the same Model Set via multipart/form-data
    const formData = new FormData();
    formData.set(
      "metadata",
      JSON.stringify({
        projectId,
        projectName: "Gridfinity Cup",
        revisionId: "rev-2",
        parentRevisionId: "rev-1",
        cadEngine: "solidcraft",
        licenseSpdx: "MIT",
        usageRights: "owned",
      }),
    );
    formData.append(
      "model_sc",
      new File([Buffer.from('{"format":"solidcraft","revision":2}')], "model.sc"),
    );
    formData.append("model_stl", new File([Buffer.from("solid cup_v2\nendsolid cup_v2\n")], "model.stl"));

    const rev2Res = await app.request("/api/v1/ingest/revisions", {
      method: "POST",
      headers: {
        "X-API-Key": orgAReadWriteKey,
        "Idempotency-Key": `enmesh-rev:${projectId}:rev-2`,
      },
      body: formData,
    });
    expect(rev2Res.status).toBe(201);
    const rev2Body = (await rev2Res.json()) as {
      modelSetId: string;
      parentRevisionId: string | null;
      files: Array<{ filename: string }>;
    };
    expect(rev2Body.modelSetId).toBe(createdBody.modelSetId);
    expect(rev2Body.parentRevisionId).toBe("rev-1");
    expect(rev2Body.files).toHaveLength(2);
    const step = createdBody.files.find((f) => f.filename.endsWith(".step"))!;
    const next = { ...link, sourceFileEntryId: step.fileEntryId, sourceSha256: step.sha256 };
    const saves = await Promise.all([save(orgAReadWriteKey, next), save(orgAReadWriteKey, next)]);
    expect(saves.map((res) => res.status)).toEqual([200, 200]);
    expect(await history()).toEqual([
      expect.objectContaining({ ...next, version: 2 }),
      expect.objectContaining({ ...link, version: 1 }),
    ]);

    // 8. RLS tenant isolation: orgB cannot see orgA Model Set, and orgB can reuse same projectId/revisionId
    const crossRead = await app.request(`/api/v1/model-sets/${createdBody.modelSetId}`, {
      headers: { "X-API-Key": orgBKey },
    });
    expect(crossRead.status).toBe(404);

    const orgBRes = await app.request("/api/v1/ingest/revisions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": orgBKey,
        "Idempotency-Key": `enmesh-rev:${projectId}:rev-1`,
      },
      body: JSON.stringify(basePayload),
    });
    expect(orgBRes.status).toBe(201);
    const orgBBody = (await orgBRes.json()) as { modelSetId: string };
    expect(orgBBody.modelSetId).not.toBe(createdBody.modelSetId);

    // Verify expected database counts in orgA
    const orgACounts = await withOrgTx(orgAId, async (tx) => {
      const sets = await tx
        .select()
        .from(modelSets)
        .where(eq(modelSets.id, createdBody.modelSetId));
      const files = await tx.select().from(fileEntries).where(eq(fileEntries.orgId, orgAId));
      const queued = await tx.select().from(jobs).where(eq(jobs.orgId, orgAId));
      return { sets, files, queued };
    });
    expect(orgACounts.sets).toHaveLength(1);
    expect(orgACounts.sets[0]?.cadRevisionId).toBe("rev-2");
    expect(orgACounts.files).toHaveLength(7); // 5 from rev-1 + 2 from rev-2
    expect(orgACounts.queued.length).toBeGreaterThanOrEqual(5);
  });

  it("enforces scopes, Tus headers, and cross-org isolation on Manyfold v0 endpoints", async () => {
    const filenameMeta = `filename ${Buffer.from("part.sc").toString("base64")}`;

    // Missing upload scope rejected even with write scope
    const missingUploadScope = await app.request("/upload", {
      method: "POST",
      headers: {
        "X-API-Key": orgAReadWriteKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Length": "4",
        "Upload-Metadata": filenameMeta,
      },
    });
    expect(missingUploadScope.status).toBe(403);

    // Bad Tus header rejected
    const badTus = await app.request("/upload", {
      method: "POST",
      headers: {
        "X-API-Key": orgAUploadWriteKey,
        "Upload-Length": "4",
        "Upload-Metadata": filenameMeta,
      },
    });
    expect(badTus.status).toBe(412);

    // Create upload in orgA
    const created = await app.request("/upload", {
      method: "POST",
      headers: {
        "X-API-Key": orgAUploadWriteKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Length": "4",
        "Upload-Metadata": filenameMeta,
      },
    });
    expect(created.status).toBe(201);
    const location = created.headers.get("location");
    expect(location).toMatch(/^\/upload\/[A-Za-z0-9_-]+$/);

    // OrgB cannot PATCH orgA's Tus upload
    const crossPatch = await app.request(location!, {
      method: "PATCH",
      headers: {
        "X-API-Key": orgBKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": "0",
        "Content-Type": "application/offset+octet-stream",
      },
      body: Buffer.from("abcd"),
    });
    expect(crossPatch.status).toBe(404);

    // Wrong offset returns 409
    const wrongOffset = await app.request(location!, {
      method: "PATCH",
      headers: {
        "X-API-Key": orgAUploadWriteKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": "2",
        "Content-Type": "application/offset+octet-stream",
      },
      body: Buffer.from("abcd"),
    });
    expect(wrongOffset.status).toBe(409);

    // Disallowed filename extension returns 400
    const badExt = await app.request("/upload", {
      method: "POST",
      headers: {
        "X-API-Key": orgAUploadWriteKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Length": "4",
        "Upload-Metadata": `filename ${Buffer.from("evil.sh").toString("base64")}`,
      },
    });
    expect(badExt.status).toBe(400);

    // Reject duplicate destination filenames in POST /models without consuming uploads
    const dupA = await app.request("/upload", {
      method: "POST",
      headers: {
        "X-API-Key": orgAUploadWriteKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Length": "4",
        "Upload-Metadata": `filename ${Buffer.from("part.stl").toString("base64")}`,
      },
    });
    const dupB = await app.request("/upload", {
      method: "POST",
      headers: {
        "X-API-Key": orgAUploadWriteKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Length": "4",
        "Upload-Metadata": `filename ${Buffer.from("PART.stl").toString("base64")}`,
      },
    });
    const locA = dupA.headers.get("location")!;
    const locB = dupB.headers.get("location")!;
    await app.request(locA, {
      method: "PATCH",
      headers: {
        "X-API-Key": orgAUploadWriteKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": "0",
        "Content-Type": "application/offset+octet-stream",
      },
      body: Buffer.from("aaaa"),
    });
    await app.request(locB, {
      method: "PATCH",
      headers: {
        "X-API-Key": orgAUploadWriteKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": "0",
        "Content-Type": "application/offset+octet-stream",
      },
      body: Buffer.from("bbbb"),
    });
    const dupModelRes = await app.request("/models", {
      method: "POST",
      headers: {
        "X-API-Key": orgAUploadWriteKey,
        "Content-Type": "application/vnd.manyfold.v0+json",
      },
      body: JSON.stringify({
        name: "Duplicate Name Set",
        files: [
          { id: locA, name: "part.stl" },
          { id: locB, name: "PART.stl" },
        ],
      }),
    });
    expect(dupModelRes.status).toBe(400);
    const headA = await app.request(locA, {
      method: "HEAD",
      headers: { "X-API-Key": orgAUploadWriteKey },
    });
    const headB = await app.request(locB, {
      method: "HEAD",
      headers: { "X-API-Key": orgAUploadWriteKey },
    });
    expect(headA.status).toBe(200);
    expect(headB.status).toBe(200);
  });

  it("keeps FreeCAD sources with the project and queues only the companion preview", async () => {
    const projectId = crypto.randomUUID();
    const files = [
      { filename: "base.FCStd", bytes: Buffer.from([80, 75, 3, 4, 0, 255]) },
      { filename: "lid.fcstd", bytes: Buffer.from([80, 75, 3, 4, 255, 0]) },
      { filename: "program.json", bytes: Buffer.from('{"size":12}') },
      { filename: "preview.stl", bytes: Buffer.from(
        "solid part\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\nendloop\nendfacet\nendsolid part\n",
      ) },
    ];
    const save = () => app.request("/api/v1/ingest/revisions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": orgAReadWriteKey,
        "Idempotency-Key": `enmesh-rev:${projectId}:v1`,
      },
      body: JSON.stringify({
        projectId, projectName: "Box", revisionId: "v1", cadEngine: "freecad",
        usageRights: "unverified",
        files: files.map(({ filename, bytes }) => ({ filename, contentBase64: bytes.toString("base64") })),
      }),
    });
    const response = await save();
    expect(response.status).toBe(201);
    const created = StudioRevisionIngestResponseSchema.parse(await response.json());
    expect(created.files.map(f => f.role)).toEqual(["cad_source", "cad_source", "program", "preview_mesh"]);
    expect(created.jobIds).toHaveLength(1);
    expect(created.files.map(f => f.jobId)).toEqual([null, null, null, created.jobIds[0]]);
    const replay = await save();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ ...created, replayed: true });

    const headers = { "X-API-Key": orgAReadKey };
    const project = await app.request(`/api/v1/model-sets/${created.modelSetId}`, { headers });
    expect(await project.json()).toMatchObject({
      usageRights: "unverified",
      files: created.files.map(f => ({ id: f.fileEntryId, role: f.role, usageRights: "unverified" })),
    });
    for (const [i, file] of created.files.entries()) {
      const download = await app.request(`/api/v1/files/${file.fileEntryId}/download`, { headers });
      expect(download.status).toBe(200);
      expect(Buffer.from(await download.arrayBuffer())).toEqual(files[i]!.bytes);
    }
    const queued = await withOrgTx(orgAId, tx => tx.select().from(jobs).where(eq(jobs.orgId, orgAId)));
    const ids = created.files.map(f => f.fileEntryId);
    expect(queued.filter(job => ids.includes(String(job.payloadJson.fileEntryId)))).toMatchObject([
      { id: created.jobIds[0], jobType: "process_geometry", payloadJson: { fileEntryId: ids[3] } },
    ]);
  });

  it("serializes concurrent conflicting ingests under the same Idempotency-Key without corrupting winner bytes", async () => {
    const projectId = `race-${crypto.randomUUID().slice(0, 8)}`;
    const idemKey = `enmesh-rev:${projectId}:rev-1`;
    const bytesOne = Buffer.from("solid first_winner\nendsolid first_winner\n");
    const bytesTwo = Buffer.from("solid second_loser_longer_payload\nendsolid second_loser_longer_payload\n");

    const makeReq = (stlBytes: Buffer) =>
      app.request("/api/v1/ingest/revisions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": orgAReadWriteKey,
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({
          projectId,
          projectName: "Concurrent Part",
          revisionId: "rev-1",
          cadEngine: "solidcraft",
          files: [{ filename: "model.stl", contentBase64: stlBytes.toString("base64") }],
        }),
      });

    const [resOne, resTwo] = await Promise.all([makeReq(bytesOne), makeReq(bytesTwo)]);
    const statuses = [resOne.status, resTwo.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const winnerRes = resOne.status === 201 ? resOne : resTwo;
    const winnerBody = (await winnerRes.json()) as {
      files: Array<{ sha256: string; relativePath: string }>;
    };
    const storedBytes = await fs.readFile(path.join(orgAInboxDir, winnerBody.files[0]!.relativePath));
    const storedHash = crypto.createHash("sha256").update(storedBytes).digest("hex");
    expect(storedHash).toBe(winnerBody.files[0]!.sha256);
  });

  it.skipIf(!fsSync.existsSync(MANYFOLD_PY_PATH))(
    "accepts live HTTPS uploads from enmesh-studio/workbench/manyfold.py end-to-end",
    async () => {
      const tlsDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-manyfold-tls-"));
      tempDirs.push(tlsDir);
      const keyPath = path.join(tlsDir, "key.pem");
      const certPath = path.join(tlsDir, "cert.pem");

      await execFileAsync("openssl", [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-nodes",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
      ]);

      const [keyPem, certPem] = await Promise.all([
        fs.readFile(keyPath, "utf8"),
        fs.readFile(certPath, "utf8"),
      ]);

      const server = createAdaptorServer({
        fetch: app.fetch,
        createServer: https.createServer,
        serverOptions: { key: keyPem, cert: certPem },
      });

      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", () => resolve());
      });

      try {
        const address = server.address();
        if (!address || typeof address === "string") {
          throw new Error("Unexpected server address");
        }
        const origin = `https://127.0.0.1:${address.port}`;

        const tokenFile = path.join(tlsDir, "manyfold.token");
        await fs.writeFile(tokenFile, orgAUploadWriteKey, "utf8");

        const scFile = path.join(tlsDir, "bracket.sc");
        const stepFile = path.join(tlsDir, "bracket.step");
        const stlFile = path.join(tlsDir, "bracket.stl");
        const scBytes = Buffer.from('{"solidcraft":true,"part":"bracket"}');
        const stepBytes = Buffer.from("ISO-10303-21;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n");
        const stlBytes = Buffer.from("solid bracket\nendsolid bracket\n");
        await Promise.all([
          fs.writeFile(scFile, scBytes),
          fs.writeFile(stepFile, stepBytes),
          fs.writeFile(stlFile, stlBytes),
        ]);

        const pyScript = `
import sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(MANYFOLD_PY_DIR)})
from workbench.manyfold import Manyfold

state = {"pending": False}
def mark_pending():
    state["pending"] = True

client = Manyfold(${JSON.stringify(origin)}, ${JSON.stringify(tokenFile)})
url = client.save(
    "SolidCraft Bracket",
    [Path(${JSON.stringify(scFile)}), Path(${JSON.stringify(stepFile)}), Path(${JSON.stringify(stlFile)})],
    mark_pending,
)
assert state["pending"] is True
print(url)
`;
        const { stdout } = await execFileAsync("python3", ["-c", pyScript], {
          env: { ...process.env, SSL_CERT_FILE: certPath },
        });
        const returnedUrl = stdout.trim();
        expect(returnedUrl).toMatch(new RegExp(`^${origin}/models/[0-9a-f-]+$`));

        const modelPath = new URL(returnedUrl).pathname;
        const jsonRes = await app.request(modelPath, {
          headers: {
            Accept: "application/vnd.manyfold.v0+json",
            "X-API-Key": orgAUploadWriteKey,
          },
        });
        expect(jsonRes.status).toBe(200);
        const modelBody = (await jsonRes.json()) as {
          id: string;
          name: string;
          cadEngine: string | null;
          files: Array<{ filename: string; sha256: string; relativePath: string }>;
        };
        expect(modelBody.name).toBe("SolidCraft Bracket");
        expect(modelBody.cadEngine).toBe("solidcraft");
        expect(modelBody.files.map((f) => f.filename)).toEqual([
          "bracket.sc",
          "bracket.step",
          "bracket.stl",
        ]);
        expect(modelBody.files[0]?.sha256).toBe(
          crypto.createHash("sha256").update(scBytes).digest("hex"),
        );

        for (const f of modelBody.files) {
          expect(fsSync.existsSync(path.join(orgAInboxDir, f.relativePath))).toBe(true);
        }

        // Browser visit without Accept: JSON redirects cleanly to web SPA Model Sets view
        const htmlRedirect = await app.request(modelPath, {
          headers: { Accept: "text/html" },
        });
        expect(htmlRedirect.status).toBe(302);
        expect(htmlRedirect.headers.get("location")).toContain(`modelSetId=${modelBody.id}`);
        const workspaceLink = await app.request(`${modelPath}?org_id=${orgAId}`, {
          headers: { Accept: "text/html" },
        });
        expect(workspaceLink.headers.get("location")).toContain(`org_id=${orgAId}`);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );
});
