// Run explicitly after building Hub. Never select data from an existing library.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import sharp from "sharp";

const provider = process.argv[2];
const gemini = provider === "gemini";
if ((!gemini && provider !== "openai") || process.argv[3] !== "--live") {
  throw new Error("Choose openai or gemini and pass --live.");
}
const key = process.env[gemini ? "GEMINI_API_KEY" : "OPENAI_API_KEY"]?.trim();
if (!key || process.env.CI) throw new Error("Run locally with the selected provider key.");
const server = new URL(process.env.TEST_DATABASE_URL);
if (!["postgres:", "postgresql:"].includes(server.protocol) || !["localhost", "127.0.0.1"].includes(server.hostname) || server.search) {
  throw new Error("Use a local PostgreSQL test server.");
}
const model = gemini ? "gemini-3.1-flash-lite" : "gpt-4.1-mini";
const origin = gemini ? "https://generativelanguage.googleapis.com" : "https://api.openai.com";
const maxCalls = gemini ? 4 : 2;
let calls = 0;
let stage = "setup";
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (new URL(url).origin !== origin || init?.redirect !== "error" || calls >= maxCalls) {
    throw new Error("Unexpected outbound request");
  }
  calls++;
  const response = await nativeFetch(url, init).catch(error => {
    console.error(`TEST ${provider} ${stage} ${error.name}`);
    throw error;
  });
  console.info(`TEST ${provider} ${stage} HTTP ${response.status}`);
  return response;
};

async function exercise(root) {
  const { createApp } = await import("../dist/app.js");
  const { runMigrations } = await import("../dist/db/migrate.js");
  const { fileEntries, aiEnrichments, withOrgTx } = await import("../dist/db/index.js");
  const { runNextWorkspaceCaptionJob } = await import("../dist/jobs/workspace-captions.js");
  await runMigrations();
  const app = createApp();
  const headers = { "Content-Type": "application/json" };
  async function request(route, method = "GET", body) {
    const res = await app.request("/api/v1/" + route, { method, headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error("Unexpected status");
    if (route === "setup/init") headers.cookie = res.headers.getSetCookie().map(row => row.split(";")[0]).join("; ");
    return res.json();
  }
  const setup = await request("setup/init", "POST", {
    adminName: "Test", adminEmail: "test@example.invalid", adminPassword: randomUUID() + "Aa1!", organizationName: "Provider check",
  });
  const orgId = setup.organization.id;
  const settings = "settings/workspace";
  const credential = settings + "/providers/" + provider;
  stage = "key";
  await request(credential, "PUT", { apiKey: key });
  if ((await request(credential + "/test", "POST")).status !== "valid" || calls !== 1) throw new Error("Key check failed");

  stage = "fixtures";
  const id = randomUUID();
  const thumbnailKey = `thumbnails/${orgId}/${id}.png`;
  const target = path.join(root, thumbnailKey);
  await mkdir(path.dirname(target), { recursive: true });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="white"/><path d="M20 50L100 25L140 45L60 70Z" fill="#80caca"/><path d="M20 50L60 70V95L20 75Z" fill="#397878"/><path d="M60 70L140 45V70L60 95Z" fill="#245050"/></svg>';
  await sharp(Buffer.from(svg)).png().toFile(target);
  const fixture = { orgId, storageSourceId: setup.storageSources[0].id, category: "mesh", format: "stl" };
  await withOrgTx(orgId, tx => tx.insert(fileEntries).values([
    { ...fixture, id, filename: "block.stl", relativePath: "block.stl", thumbnailKey, sha256: "a".repeat(64) },
    { ...fixture, filename: "hinge.stl", relativePath: "hinge.stl", sha256: "b".repeat(64) },
  ]));
  if (gemini) {
    stage = "index";
    await request(settings, "PATCH", { aiEnabled: true, aiProvider: "gemini", aiEmbeddingModel: "gemini-embedding-001" });
    if ((await request(settings + "/search-index", "POST")).indexed !== 2) throw new Error("Index failed");
    stage = "query";
    if (!(await request("files?q=hinge&sort=relevance")).semantic) throw new Error("Missing semantic search");
  }
  stage = "caption";
  await request(settings, "PATCH", { aiEnabled: true, aiVisionEnabled: true, aiVisionProvider: provider, aiVisionModel: model });
  if ((await request(settings + "/thumbnail-captions", "POST")).queued !== 1) throw new Error("Queue failed");
  await runNextWorkspaceCaptionJob(orgId);
  const rows = await withOrgTx(orgId, tx => tx.select({
    id: aiEnrichments.fileEntryId, description: aiEnrichments.description, model: aiEnrichments.model,
  }).from(aiEnrichments));
  if (!rows.some(row => row.id === id && row.model === model && row.description?.trim()) || calls !== maxCalls) {
    throw new Error("No caption");
  }
  stage = "remove";
  await request(credential, "DELETE");
  if ((await request(credential + "/test", "POST")).status !== "missing") throw new Error("Removal failed");
  console.info(`TEST ${provider} ${model} passed in ${calls} requests`);
}

const admin = new pg.Client({ connectionString: server.href });
const database = "enmesh_test_" + randomBytes(12).toString("hex");
const root = await mkdtemp(path.join(tmpdir(), "hub-provider-"));
try {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
  try {
    server.pathname = "/" + database;
    process.env.DATABASE_URL = server.href;
    process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex");
    process.env.ENMESH_DERIVATIVES_DIR = root;
    process.env.ENMESH_DATA_DIR = path.join(root, "inbox");
    const { pool } = await import("../dist/db/index.js");
    try {
      await exercise(root);
    } finally {
      await pool.end();
    }
  } finally {
    await admin.query(`DROP DATABASE ${database}`);
  }
} catch {
  console.error(`TEST ${provider} failed during ${stage} after ${calls} requests`);
  process.exitCode = 1;
} finally {
  await admin.end();
  await rm(root, { recursive: true, force: true });
}
