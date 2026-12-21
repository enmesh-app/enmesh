import type { PreparedProject } from "@enmesh/shared";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { generateApiKey } from "../auth/better-auth.js";
import { config } from "../config.js";
import {
  apiKeys,
  db,
  fileEntries,
  integrationConnections,
  memberships,
  organizations,
  slicerDownloadTokens,
  storageSources,
  users,
  withOrgTx,
} from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import { openZipMemberFromBuffer } from "../storage/index.js";
import { buildZipArchive } from "../storage/stl-to-3mf.js";

function readStreamText(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    stream.on("error", reject);
  });
}

function makeBinaryStl(): Buffer {
  const buf = Buffer.alloc(84 + 50);
  buf.write("test_stl", 0, "ascii");
  buf.writeUInt32LE(1, 80);
  buf.writeFloatLE(0, 84);
  buf.writeFloatLE(0, 88);
  buf.writeFloatLE(1, 92);
  buf.writeFloatLE(0, 96);
  buf.writeFloatLE(0, 100);
  buf.writeFloatLE(0, 104);
  buf.writeFloatLE(20, 108);
  buf.writeFloatLE(0, 112);
  buf.writeFloatLE(0, 116);
  buf.writeFloatLE(0, 120);
  buf.writeFloatLE(20, 124);
  buf.writeFloatLE(0, 128);
  return buf;
}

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

describe.skipIf(!dbAvailable)("Signed slicer tokens (#35) & Printbuddy handoff (#36) integration", () => {
  const app = createApp();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];

  let orgAId = "";
  let orgBId = "";
  let userAId = "";
  let orgAReadKey = "";
  let orgAReadWriteKey = "";
  let orgBKey = "";
  let orgAInboxDir = "";
  let stlFileId = "";
  let archiveMemberFileId = "";
  let archiveFileId = "";
  let gcodeFileId = "";
  let mockPrintbuddyUrl = "";
  const mockLibraryFiles = new Map<number, { filename: string; bytes: Buffer }>();
  const mockQueuedIds: number[] = [];

  beforeAll(async () => {
    await runMigrations();

    const suffix = crypto.randomUUID().slice(0, 8);
    orgAInboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-slicer-a-"));
    const orgBInboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-slicer-b-"));
    tempDirs.push(orgAInboxDir, orgBInboxDir);

    userAId = `slicer-user-a-${suffix}`;
    const userBId = `slicer-user-b-${suffix}`;
    createdUserIds.push(userAId, userBId);

    await db.insert(users).values([
      {
        id: userAId,
        name: "Slicer Tester A",
        email: `slicer-a-${suffix}@example.test`,
        emailVerified: true,
      },
      {
        id: userBId,
        name: "Slicer Tester B",
        email: `slicer-b-${suffix}@example.test`,
        emailVerified: true,
      },
    ]);

    const [orgA] = await db
      .insert(organizations)
      .values({ name: `Slicer Org A ${suffix}`, slug: `slicer-org-a-${suffix}`, isPersonal: false })
      .returning();
    const [orgB] = await db
      .insert(organizations)
      .values({ name: `Slicer Org B ${suffix}`, slug: `slicer-org-b-${suffix}`, isPersonal: false })
      .returning();

    orgAId = orgA!.id;
    orgBId = orgB!.id;
    createdOrgIds.push(orgAId, orgBId);

    const kRead = generateApiKey();
    const kRw = generateApiKey();
    const kB = generateApiKey();
    orgAReadKey = kRead.rawKey;
    orgAReadWriteKey = kRw.rawKey;
    orgBKey = kB.rawKey;

    const stlBytes = makeBinaryStl();
    const zipBytes = buildZipArchive([{ name: "parts/bracket.stl", data: stlBytes }]);
    const gcodeBytes = Buffer.from("G28\nG1 X5 Y5\n", "utf8");

    await fs.writeFile(path.join(orgAInboxDir, "part.stl"), stlBytes);
    await fs.writeFile(path.join(orgAInboxDir, "pack.zip"), zipBytes);
    await fs.writeFile(path.join(orgAInboxDir, "print.gcode"), gcodeBytes);

    const mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        if (req.method === "GET" && req.url?.startsWith("/api/v1/library/files/10/download")) {
          const item = mockLibraryFiles.get(10);
          res.writeHead(item ? 200 : 404).end(item?.bytes);
          return;
        }
        if (req.method === "GET" && req.url?.startsWith("/api/v1/library/files/11/download")) {
          const item = mockLibraryFiles.get(11);
          res.writeHead(item ? 200 : 404).end(item?.bytes);
          return;
        }
        if (req.method === "GET" && req.url?.startsWith("/api/v1/library/files")) {
          const list = Array.from(mockLibraryFiles.entries()).map(([id, f]) => ({
            id,
            filename: f.filename,
          }));
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(list));
          return;
        }
        if (req.method === "POST" && req.url === "/api/v1/library/files") {
          mockLibraryFiles.set(10, { filename: "print.gcode", bytes: gcodeBytes });
          res
            .writeHead(201, { "Content-Type": "application/json" })
            .end(JSON.stringify({ id: 10, filename: "print.gcode" }));
          return;
        }
        if (req.method === "POST" && req.url === "/api/v1/library/files/add-to-queue") {
          const parsed = JSON.parse(body.toString("utf8")) as { library_file_id: number };
          mockQueuedIds.push(parsed.library_file_id);
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true }));
          return;
        }
        res.writeHead(404).end();
      });
    });
    servers.push(mockServer);
    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = mockServer.address();
    if (!addr || typeof addr === "string") throw new Error("Unexpected mock address");
    mockPrintbuddyUrl = `http://127.0.0.1:${addr.port}`;

    await withOrgTx(orgAId, async (tx) => {
      await tx.insert(memberships).values({ orgId: orgAId, userId: userAId, role: "owner" });
      const [inbox] = await tx
        .insert(storageSources)
        .values({
          orgId: orgAId,
          name: "Inbox A",
          kind: "local_rw",
          isManagedInbox: true,
          configJson: { rootPath: orgAInboxDir },
        })
        .returning();

      await tx.insert(apiKeys).values([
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
      ]);

      const [stlRow] = await tx
        .insert(fileEntries)
        .values({
          orgId: orgAId,
          storageSourceId: inbox!.id,
          relativePath: "part.stl",
          filename: "part.stl",
          format: "stl",
          category: "mesh",
          sizeBytes: stlBytes.length,
        })
        .returning();

      const [zipRow] = await tx
        .insert(fileEntries)
        .values({
          orgId: orgAId,
          storageSourceId: inbox!.id,
          relativePath: "pack.zip",
          filename: "pack.zip",
          format: "zip",
          category: "archive",
          sizeBytes: zipBytes.length,
        })
        .returning();

      const [memberRow] = await tx
        .insert(fileEntries)
        .values({
          orgId: orgAId,
          storageSourceId: inbox!.id,
          parentArchiveId: zipRow!.id,
          relativePath: "pack.zip",
          innerPath: "parts/bracket.stl",
          filename: "bracket.stl",
          format: "stl",
          category: "mesh",
          sizeBytes: stlBytes.length,
        })
        .returning();

      const [gcodeRow] = await tx
        .insert(fileEntries)
        .values({
          orgId: orgAId,
          storageSourceId: inbox!.id,
          relativePath: "print.gcode",
          filename: "print.gcode",
          format: "gcode",
          category: "gcode",
          sizeBytes: gcodeBytes.length,
        })
        .returning();

      await tx.insert(integrationConnections).values({
        orgId: orgAId,
        kind: "printbuddy",
        name: "Workshop Printbuddy",
        baseUrl: mockPrintbuddyUrl,
        enabled: true,
        configJson: { apiKey: "pb_test_token", publicOrigin: "https://pb.workshop.local" },
      });

      stlFileId = stlRow!.id;
      archiveFileId = zipRow!.id;
      archiveMemberFileId = memberRow!.id;
      gcodeFileId = gcodeRow!.id;
    });

    await withOrgTx(orgBId, async (tx) => {
      await tx.insert(memberships).values({ orgId: orgBId, userId: userBId, role: "owner" });
      await tx.insert(storageSources).values({
        orgId: orgBId,
        name: "Inbox B",
        kind: "local_rw",
        isManagedInbox: true,
        configJson: { rootPath: orgBInboxDir },
      });
      await tx.insert(apiKeys).values({
        orgId: orgBId,
        userId: userBId,
        name: "Org B",
        keyPrefix: kB.prefix,
        keyHash: kB.hash,
        scopes: ["read", "write"],
      });
    });
  });

  afterAll(async () => {
    for (const srv of servers) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    if (createdOrgIds.length > 0) {
      await db.delete(organizations).where(inArray(organizations.id, createdOrgIds)).catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => undefined);
    }
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it.skipIf(!process.env.ENMESH_GEOMETRY_BIN)("prepares read-only projects with the real worker and binds links to the reviewed output", async () => {
    const entries = [
      { name: "3D/3dmodel.model", data: Buffer.from(`<model unit="millimeter">
        <metadata name="Application">BambuStudio-02.00</metadata>
        <resources><object id="1"><mesh><vertices>
        <vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/><vertex x="0" y="0" z="0"/>
        </vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources>
        <build><item objectid="1"/></build></model>`) },
      { name: "Metadata/plate_1.gcode", data: Buffer.from("G1 X10") },
    ];
    const original = buildZipArchive(entries);
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-project-ro-"));
    tempDirs.push(folder);
    const file = path.join(folder, "fixture.3mf");
    await fs.writeFile(file, original);
    const [model] = await withOrgTx(orgAId, async tx => {
      const [source] = await tx.insert(storageSources).values({
        orgId: orgAId, name: "Project library", kind: "local_ro", configJson: { rootPath: folder },
      }).returning();
      return tx.insert(fileEntries).values({
        orgId: orgAId, storageSourceId: source!.id, filename: "fixture.3mf", relativePath: "fixture.3mf",
        format: "3mf", category: "mesh", sizeBytes: original.length,
      }).returning();
    });
    const prepare = (slicer = "prusaslicer", key = orgAReadKey, id = model!.id, plateId?: number) =>
      app.request(`/api/v1/files/${id}/prepare-3mf`, { method: "POST",
        headers: { "X-API-Key": key, "Content-Type": "application/json" }, body: JSON.stringify({ slicer, plateId }) });
    expect((await prepare("cura")).status).toBe(400);
    expect((await prepare("prusaslicer", orgBKey)).status).toBe(404);
    expect((await prepare("prusaslicer", orgAReadKey, stlFileId)).status).toBe(422);

    const response = await prepare();
    expect(response.status).toBe(201);
    const project = await response.json() as PreparedProject;
    expect(project).toMatchObject({ target: "prusaslicer", cached: false,
      report: { source: "bambustudio", original: false, instances: 1, objects: 1 } });
    expect(project.report.warnings.join(" ")).toContain("PrusaSlicer 3");
    expect(project.slicerUri.startsWith("prusaslicer://")).toBe(true);
    const desktop = new URL(decodeURIComponent(project.slicerUri.split("file=")[1]!)).pathname;
    expect(desktop).not.toBe(project.downloadPath);
    expect((await app.request(desktop.replace("prusaslicer", "orcaslicer"))).status).toBe(404);
    expect((await app.request(desktop, { method: "HEAD" })).status).toBe(200);
    const bytes = Buffer.from(await (await app.request(desktop)).arrayBuffer());
    expect((await app.request(desktop)).status).toBe(404);
    expect(bytes.equals(original)).toBe(false);
    expect(bytes.includes(Buffer.from("plate_1.gcode"))).toBe(false);
    expect(bytes.includes(Buffer.from("Slic3r_PE_model.config"))).toBe(true);
    expect(Buffer.from(await (await app.request(project.downloadPath)).arrayBuffer())).toEqual(bytes);
    const again = await (await prepare()).json() as PreparedProject;
    expect(again.cached).toBe(true);
    expect(again.downloadPath).not.toBe(project.downloadPath);
    const native = await (await prepare("bambustudio")).json() as PreparedProject;
    expect(native.cached).toBe(false);
    expect(native.report.original).toBe(true);
    expect(Buffer.from(await (await app.request(native.downloadPath)).arrayBuffer())).toEqual(original);
    const orca = await (await prepare("orcaslicer")).json() as PreparedProject;
    expect(orca.cached).toBe(false);
    expect(orca.report.original).toBe(false);
    expect(await fs.readdir(folder)).toEqual(["fixture.3mf"]);
    expect(await fs.readFile(file)).toEqual(original);
    const multi = buildZipArchive([
      { ...entries[0]!, data: Buffer.from(entries[0]!.data.toString().replace("</build>",
        '<item objectid="1" transform="1 0 0 0 1 0 0 0 1 30 0 0"/></build>')) },
      { name: "Metadata/model_settings.config", data: Buffer.from(`<config>${[0,1].map(i =>
        `<plate><metadata key="plater_id" value="${i+1}"/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="${i}"/></model_instance></plate>`).join("")}</config>`) },
    ]);
    await fs.writeFile(file, multi);
    const plate = (id: number) => prepare("bambustudio", orgAReadKey, model!.id, id);
    expect((await plate(0)).status).toBe(400);
    expect((await plate(3)).status).toBe(422);
    const first = await (await plate(1)).json() as PreparedProject;
    const second = await (await plate(2)).json() as PreparedProject;
    expect(second.filename).toContain("-plate-2-");
    expect(second.report).toMatchObject({ original: false, instances: 1, plates: 1 });
    expect(second.report.layout?.after[0]?.bounds[0]).toBe(30);
    expect(second.cached).toBe(false);
    expect((await app.request(second.downloadPath.replace("bambustudio-2-", "bambustudio-1-"))).status).toBe(404);
    expect((await app.request(second.downloadPath)).status).toBe(200);
    expect((await (await plate(1)).json() as PreparedProject).cached).toBe(true);
    expect(await fs.readFile(file)).toEqual(multi);
    await fs.writeFile(file, original);
    expect((await app.request(first.downloadPath)).status).toBe(409);
    const modified = buildZipArchive([...entries, {
      name: "Metadata/model_settings.config",
      data: Buffer.from('<config><object id="1"><part id="1" subtype="negative_part"/></object></config>'),
    }]);
    await fs.writeFile(file, modified);
    const withModifier = await (await prepare("bambustudio")).json() as PreparedProject;
    expect(withModifier.report).toMatchObject({ original: true, objects: null });
    expect(withModifier.cached).toBe(false);
    expect(Buffer.from(await (await app.request(withModifier.downloadPath)).arrayBuffer())).toEqual(modified);
    expect((await prepare("orcaslicer")).status).toBe(422);
    await fs.writeFile(file, "changed");
    expect((await app.request(again.downloadPath)).status).toBe(409);
    expect((await prepare()).status).toBe(422);
    expect(await fs.readFile(file, "utf8")).toBe("changed");
  });

  it("mints single-use signed slicer tokens, converts STL->3MF on the fly, and enforces expiry & cross-org isolation", async () => {
    // Reject minting for an archive container itself
    const archiveMint = await app.request(`/api/v1/files/${archiveFileId}/slicer-token`, {
      method: "POST",
      headers: { "X-API-Key": orgAReadKey, "Content-Type": "application/json" },
      body: JSON.stringify({ slicer: "orcaslicer" }),
    });
    expect(archiveMint.status).toBe(400);

    // Cross-org mint blocked by RLS
    const crossMint = await app.request(`/api/v1/files/${stlFileId}/slicer-token`, {
      method: "POST",
      headers: { "X-API-Key": orgBKey, "Content-Type": "application/json" },
      body: JSON.stringify({ slicer: "bambustudio" }),
    });
    expect(crossMint.status).toBe(404);

    // Mint Bambu Studio token -> defaults STL to wrapped 3MF
    const mintRes = await app.request(`/api/v1/files/${stlFileId}/slicer-token`, {
      method: "POST",
      headers: { "X-API-Key": orgAReadKey, "Content-Type": "application/json" },
      body: JSON.stringify({ slicer: "bambustudio" }),
    });
    expect(mintRes.status).toBe(201);
    const mintBody = (await mintRes.json()) as {
      token: string;
      downloadPath: string;
      filename: string;
      format: string;
      slicerUri: string;
    };
    expect(mintBody.format).toBe("3mf");
    expect(mintBody.filename).toBe("part.3mf");
    expect(mintBody.downloadPath).toContain("?format=3mf");
    expect(mintBody.slicerUri).toMatch(/^bambustudio:\/\/open\?file=/);

    // Mismatched file ID cannot reuse token (token scoped to org_id + file_id)
    const wrongFileRes = await app.request(
      `/api/v1/files/${gcodeFileId}/dl/${mintBody.token}/part.3mf`,
    );
    expect(wrongFileRes.status).toBe(404);

    // HEAD check succeeds without consuming single-use token
    const headRes = await app.request(mintBody.downloadPath, { method: "HEAD" });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-type")).toBe("model/3mf");

    // GET succeeds and returns valid 3MF ZIP archive
    const dlRes = await app.request(mintBody.downloadPath);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-type")).toBe("model/3mf");
    const dlBytes = Buffer.from(await dlRes.arrayBuffer());
    const xml = await readStreamText(await openZipMemberFromBuffer(dlBytes, "3D/3dmodel.model"));
    expect(xml).toContain('<vertex x="20" y="0" z="0"/>');

    // Second GET is rejected because token is single-use
    const replayRes = await app.request(mintBody.downloadPath);
    expect(replayRes.status).toBe(404);

    // Expired token is rejected
    const expMintRes = await app.request(`/api/v1/files/${stlFileId}/slicer-token`, {
      method: "POST",
      headers: { "X-API-Key": orgAReadKey, "Content-Type": "application/json" },
      body: JSON.stringify({ slicer: "cura" }),
    });
    const expMint = (await expMintRes.json()) as { token: string; downloadPath: string };
    const expHash = crypto.createHash("sha256").update(expMint.token).digest("hex");
    await withOrgTx(orgAId, (tx) =>
      tx
        .update(slicerDownloadTokens)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(and(eq(slicerDownloadTokens.orgId, orgAId), eq(slicerDownloadTokens.tokenHash, expHash))),
    );
    const expiredRes = await app.request(expMint.downloadPath);
    expect(expiredRes.status).toBe(404);
  });

  it("streams single ZIP archive members through signed tokens without disk extraction", async () => {
    const mintRes = await app.request(`/api/v1/files/${archiveMemberFileId}/slicer-token`, {
      method: "POST",
      headers: { "X-API-Key": orgAReadKey, "Content-Type": "application/json" },
      body: JSON.stringify({ slicer: "orcaslicer" }),
    });
    expect(mintRes.status).toBe(201);
    const minted = (await mintRes.json()) as { downloadPath: string; format: string };
    expect(minted.format).toBe("3mf");

    const dlRes = await app.request(minted.downloadPath);
    expect(dlRes.status).toBe(200);
    const bytes = Buffer.from(await dlRes.arrayBuffer());
    const modelXml = await readStreamText(await openZipMemberFromBuffer(bytes, "3D/3dmodel.model"));
    expect(modelXml).toContain('<metadata name="Title">bracket</metadata>');
    expect(await fs.readdir(orgAInboxDir)).toEqual(["pack.zip", "part.stl", "print.gcode"]);
  });

  it("pushes files via Printbuddy handoff route with scope checks, SHA-256 verification, and RLS isolation", async () => {
    // Read-only key cannot trigger push handoff
    const roRes = await app.request(`/api/v1/files/${gcodeFileId}/handoff/printbuddy`, {
      method: "POST",
      headers: { "X-API-Key": orgAReadKey, "Content-Type": "application/json" },
      body: JSON.stringify({ addToQueue: true }),
    });
    expect(roRes.status).toBe(403);

    // Cross-org access denied
    const crossRes = await app.request(`/api/v1/files/${gcodeFileId}/handoff/printbuddy`, {
      method: "POST",
      headers: { "X-API-Key": orgBKey, "Content-Type": "application/json" },
      body: JSON.stringify({ addToQueue: true }),
    });
    expect(crossRes.status).toBe(404);

    // Successful verified upload + queue
    const pushRes = await app.request(`/api/v1/files/${gcodeFileId}/handoff/printbuddy`, {
      method: "POST",
      headers: { "X-API-Key": orgAReadWriteKey, "Content-Type": "application/json" },
      body: JSON.stringify({ addToQueue: true }),
    });
    expect(pushRes.status).toBe(201);
    const pushBody = (await pushRes.json()) as {
      ok: boolean;
      libraryFileId: number;
      queued: boolean;
      reconciled: boolean;
      viewerUrl: string;
    };
    expect(pushBody.ok).toBe(true);
    expect(pushBody.libraryFileId).toBe(10);
    expect(pushBody.queued).toBe(true);
    expect(pushBody.reconciled).toBe(false);
    expect(pushBody.viewerUrl).toBe("https://pb.workshop.local/gcode-viewer?library_file=10");
    expect(mockQueuedIds).toEqual([10]);
  });

  it("persists pending Printbuddy upload state after an ambiguous 500 and reconciles on retry without duplicating uploads", async () => {
    const uniqueBytes = Buffer.from("solid pending_check\nendsolid pending_check\n", "utf8");
    await fs.writeFile(path.join(orgAInboxDir, "pending.stl"), uniqueBytes);

    let pendingFileId = "";
    let flakyConnId = "";
    let postCount = 0;
    let delayedVisible = false;

    const flakyServer = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/api/v1/library/files") {
        const list = delayedVisible ? [{ id: 11, filename: "pending.stl" }] : [];
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(list));
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/library/files") {
        postCount += 1;
        mockLibraryFiles.set(11, { filename: "pending.stl", bytes: uniqueBytes });
        res.writeHead(500).end();
        return;
      }
      if (req.method === "GET" && req.url?.startsWith("/api/v1/library/files/11/download")) {
        const item = mockLibraryFiles.get(11);
        res.writeHead(item ? 200 : 404).end(item?.bytes);
        return;
      }
      res.writeHead(404).end();
    });
    servers.push(flakyServer);
    await new Promise<void>((resolve) => flakyServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = flakyServer.address();
    if (!addr || typeof addr === "string") throw new Error("Unexpected mock address");
    const flakyUrl = `http://127.0.0.1:${addr.port}`;

    await withOrgTx(orgAId, async (tx) => {
      const [inbox] = await tx
        .select()
        .from(storageSources)
        .where(and(eq(storageSources.orgId, orgAId), eq(storageSources.isManagedInbox, true)))
        .limit(1);
      const [fileRow] = await tx
        .insert(fileEntries)
        .values({
          orgId: orgAId,
          storageSourceId: inbox!.id,
          relativePath: "pending.stl",
          filename: "pending.stl",
          format: "stl",
          category: "mesh",
          sizeBytes: uniqueBytes.length,
        })
        .returning();
      const [connRow] = await tx
        .insert(integrationConnections)
        .values({
          orgId: orgAId,
          kind: "printbuddy",
          name: "Flaky Printbuddy",
          baseUrl: flakyUrl,
          enabled: true,
          configJson: {},
        })
        .returning();
      pendingFileId = fileRow!.id;
      flakyConnId = connRow!.id;
    });

    // First attempt hits 500 before Printbuddy lists the file -> returns 409 and records pending flag
    const firstAttempt = await app.request(`/api/v1/files/${pendingFileId}/handoff/printbuddy`, {
      method: "POST",
      headers: { "X-API-Key": orgAReadWriteKey, "Content-Type": "application/json" },
      body: JSON.stringify({ integrationId: flakyConnId }),
    });
    expect(firstAttempt.status).toBe(409);
    expect(postCount).toBe(1);

    // Second attempt while still absent MUST NOT issue another POST upload
    const secondAttempt = await app.request(`/api/v1/files/${pendingFileId}/handoff/printbuddy`, {
      method: "POST",
      headers: { "X-API-Key": orgAReadWriteKey, "Content-Type": "application/json" },
      body: JSON.stringify({ integrationId: flakyConnId }),
    });
    expect(secondAttempt.status).toBe(409);
    expect(postCount).toBe(1);

    // Once Printbuddy surfaces the file, retrying reconciles (200) and clears pending flag
    delayedVisible = true;
    const thirdAttempt = await app.request(`/api/v1/files/${pendingFileId}/handoff/printbuddy`, {
      method: "POST",
      headers: { "X-API-Key": orgAReadWriteKey, "Content-Type": "application/json" },
      body: JSON.stringify({ integrationId: flakyConnId }),
    });
    expect(thirdAttempt.status).toBe(200);
    const reconciledBody = (await thirdAttempt.json()) as {
      reconciled: boolean;
      libraryFileId: number;
    };
    expect(reconciledBody.reconciled).toBe(true);
    expect(reconciledBody.libraryFileId).toBe(11);
    expect(postCount).toBe(1);
  });
});
