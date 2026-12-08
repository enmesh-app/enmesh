import { WorkspaceSettingsSchema, type WorkspaceSettings } from "@enmesh/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { config } from "../config.js";
import { aiEnrichments, fileEntries, withOrgTx, workspaceSettings } from "../db/index.js";
import { visibleFile } from "../routes/file-visibility.js";
import { readWorkspaceProviderKey } from "./workspace-provider-keys.js";

export type SearchEmbeddingProvider = {
  endpoint: string; model: string;
} & ({ name: "ollama"; apiKey?: never } | { name: "gemini" | "openrouter"; apiKey: string });

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

const INDEX_BATCH_SIZE = 32;
const vectorSchema = z.array(z.number().refine(value => Number.isFinite(Math.fround(value))))
  .min(1).max(4096).refine(vector => vector.some(value => Math.fround(value) !== 0));
const ollamaEmbeddingsSchema = z.object({ embeddings: z.array(vectorSchema).max(INDEX_BATCH_SIZE) });
const geminiEmbeddingsSchema = z.object({
  embeddings: z.array(z.object({ values: vectorSchema })).max(INDEX_BATCH_SIZE),
});
const openRouterEmbeddingsSchema = z.object({
  data: z.array(z.object({ index: z.number().int().nonnegative(), embedding: vectorSchema })).max(INDEX_BATCH_SIZE),
});

export class SearchEmbeddingError extends Error {}

export const searchSource = sql<string>`left(concat_ws(E'\n', ${fileEntries.filename}, ${fileEntries.relativePath}, ${fileEntries.innerPath}), 2000)`;
export const searchSourceHash = sql<string>`md5(${searchSource})`;

function ollamaOrigin(baseUrl: string): string | undefined {
  try {
    const url = new URL(baseUrl);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash ||
      !/^\/(?:v1\/?)?$/.test(url.pathname)) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

async function readSearchSettings(tx: OrgTx, orgId: string, lock = false) {
  const query = tx.select({ settings: workspaceSettings.settingsJson })
    .from(workspaceSettings).where(eq(workspaceSettings.orgId, orgId));
  const [row] = await (lock ? query.for("share") : query);
  const settings = WorkspaceSettingsSchema.safeParse(row?.settings ?? {});
  return settings.data;
}

export function loadSearchSettings(orgId: string) {
  return withOrgTx(orgId, tx => readSearchSettings(tx, orgId));
}

export async function searchEmbeddingProvider(orgId: string, settings?: WorkspaceSettings, tx?: OrgTx): Promise<SearchEmbeddingProvider | undefined> {
  if (!settings?.aiEnabled) return undefined;
  const name = settings.aiProvider;
  const input = settings.aiEmbeddingModel.trim();
  if (!input) return undefined;
  if (name === "ollama") {
    const origin = ollamaOrigin(config.ollamaBaseUrl);
    return origin && ollamaOrigin(settings.aiBaseUrl) === origin
      ? { name, model: input, endpoint: `${origin}/api/embed` }
      : undefined;
  }
  if (name !== "gemini" && name !== "openrouter") return undefined;
  const model = name === "gemini" ? input.replace(/^models\//, "") : input;
  const valid = name === "gemini" ? /^[a-z0-9][a-z0-9.-]*$/.test(model) : /^[\w.-]+\/[\w./:-]+$/.test(model);
  if (!valid) return undefined;
  const stored = tx
    ? await readWorkspaceProviderKey(tx, orgId, name, true)
    : await withOrgTx(orgId, current => readWorkspaceProviderKey(current, orgId, name));
  if (stored.status !== "available") return undefined;
  const endpoint = name === "gemini"
    ? `https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents`
    : "https://openrouter.ai/api/v1/embeddings";
  return { name, model, endpoint, apiKey: stored.apiKey };
}

function buildEmbeddingRequest(
  provider: SearchEmbeddingProvider, input: string[], kind: "search_query" | "search_document",
): { headers: Record<string, string>; body: unknown } {
  const { name, model, apiKey } = provider;
  if (name === "gemini") {
    const embedding2 = model === "gemini-embedding-2";
    const retrievalTask = kind === "search_query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT";
    const body = { requests: input.map(text => ({
      model: `models/${model}`,
      content: { parts: [{ text: embedding2
        ? `${kind === "search_query" ? "task: search result | query: " : "title: none | text: "}${text}`
        : text }] },
      ...(model === "gemini-embedding-001" ? { taskType: retrievalTask } : {}),
      ...(embedding2 || model === "gemini-embedding-001" ? { outputDimensionality: 768 } : {}),
    })) };
    return { headers: { "x-goog-api-key": apiKey }, body };
  }
  if (name === "openrouter") {
    return { headers: { Authorization: `Bearer ${apiKey}` }, body: { model, input, encoding_format: "float" } };
  }
  // Nomic's retrieval model distinguishes query text from the documents it indexes.
  const texts = /^nomic-embed-text(?::|$)/i.test(model) ? input.map(text => `${kind}: ${text}`) : input;
  return { headers: {}, body: { model, input: texts } };
}

function unpackEmbeddings(name: SearchEmbeddingProvider["name"], payload: unknown) {
  if (name === "gemini") return geminiEmbeddingsSchema.parse(payload).embeddings.map(row => row.values);
  if (name === "openrouter") {
    const rows = openRouterEmbeddingsSchema.parse(payload).data.sort((a, b) => a.index - b.index);
    if (!rows.every((row, index) => row.index === index)) throw new SearchEmbeddingError("The provider returned invalid embedding positions.");
    return rows.map(row => row.embedding);
  }
  return ollamaEmbeddingsSchema.parse(payload).embeddings;
}

export async function embedSearchText(
  provider: SearchEmbeddingProvider, input: string[], kind: "search_query" | "search_document", timeout: number,
) {
  const { headers, body } = buildEmbeddingRequest(provider, input, kind);
  try {
    const response = await fetch(provider.endpoint, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new SearchEmbeddingError("The search provider did not generate embeddings.");
    }
    const embeddings = unpackEmbeddings(provider.name, await response.json());
    if (embeddings.length !== input.length || embeddings.some(vector => vector.length !== embeddings[0]?.length)) {
      throw new SearchEmbeddingError("The search provider returned incompatible embeddings.");
    }
    return embeddings;
  } catch (error) {
    if (error instanceof SearchEmbeddingError) throw error;
    throw new SearchEmbeddingError("The search embedding service is unavailable.");
  }
}

export async function indexSearchFiles(orgId: string, provider: SearchEmbeddingProvider) {
  const candidates = await withOrgTx(orgId, tx => tx.select({
    id: fileEntries.id, text: searchSource, hash: searchSourceHash,
  }).from(fileEntries).where(and(eq(fileEntries.orgId, orgId), visibleFile(), sql`NOT EXISTS (
    SELECT 1 FROM ${aiEnrichments}
    WHERE ${aiEnrichments.orgId} = ${orgId} AND ${aiEnrichments.fileEntryId} = ${fileEntries.id}
      AND ${aiEnrichments.provider} = ${provider.name} AND ${aiEnrichments.model} = ${provider.model}
      AND ${aiEnrichments.searchSourceHash} = ${searchSourceHash}
  )`)).orderBy(fileEntries.id).limit(INDEX_BATCH_SIZE + 1));
  const batch = candidates.slice(0, INDEX_BATCH_SIZE);
  if (!batch.length) return { indexed: 0, hasMore: false };

  const embeddings = await embedSearchText(provider, batch.map(file => file.text), "search_document", 30_000);
  const indexed = await withOrgTx(orgId, async tx => {
    const current = await searchEmbeddingProvider(orgId, await readSearchSettings(tx, orgId, true), tx);
    if (current?.name !== provider.name || current.endpoint !== provider.endpoint ||
      current.model !== provider.model || current.apiKey !== provider.apiKey) {
      throw new SearchEmbeddingError("Search settings changed during indexing. Start indexing again.");
    }
    const currentFiles = await tx.select({ id: fileEntries.id, hash: searchSourceHash })
      .from(fileEntries).where(and(eq(fileEntries.orgId, orgId), visibleFile(), inArray(fileEntries.id, batch.map(file => file.id))))
      .orderBy(fileEntries.id).for("share");
    const hashes = new Map(currentFiles.map(file => [file.id, file.hash]));
    const rows = batch.flatMap((file, index) => file.hash === hashes.get(file.id) ? [{
      orgId, fileEntryId: file.id, provider: provider.name, model: provider.model,
      embedding: embeddings[index]!, searchSourceHash: file.hash,
    }] : []);
    if (rows.length) await tx.insert(aiEnrichments).values(rows).onConflictDoUpdate({
      target: [aiEnrichments.orgId, aiEnrichments.provider, aiEnrichments.model, aiEnrichments.fileEntryId],
      targetWhere: sql`search_source_hash IS NOT NULL`,
      set: { embedding: sql`excluded.embedding`, searchSourceHash: sql`excluded.search_source_hash` },
    });
    return rows.length;
  });
  return { indexed, hasMore: candidates.length > batch.length };
}
