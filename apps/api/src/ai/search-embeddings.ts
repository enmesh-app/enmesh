import { WorkspaceSettingsSchema, type WorkspaceSettings } from "@enmesh/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { config } from "../config.js";
import { aiEnrichments, fileEntries, withOrgTx, workspaceSettings } from "../db/index.js";
import { visibleFile } from "../routes/file-visibility.js";

export interface SearchEmbeddingProvider {
  endpoint: string;
  model: string;
}

const INDEX_BATCH_SIZE = 32;
const embeddingSchema = z.array(z.array(z.number().refine(value => Number.isFinite(Math.fround(value))))
  .min(1).max(4096).refine(vector => vector.some(value => Math.fround(value) !== 0)));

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

export async function loadSearchSettings(orgId: string): Promise<WorkspaceSettings | undefined> {
  const [row] = await withOrgTx(orgId, tx => tx.select({ settings: workspaceSettings.settingsJson })
    .from(workspaceSettings).where(eq(workspaceSettings.orgId, orgId)));
  const settings = WorkspaceSettingsSchema.safeParse(row?.settings ?? {});
  return settings.data;
}

export function searchEmbeddingProvider(settings?: WorkspaceSettings): SearchEmbeddingProvider | undefined {
  if (!settings?.aiEnabled || settings.aiProvider !== "ollama") return undefined;
  const allowedOrigin = ollamaOrigin(config.ollamaBaseUrl);
  const model = settings.aiEmbeddingModel.trim();
  if (!allowedOrigin || ollamaOrigin(settings.aiBaseUrl) !== allowedOrigin || !model) return undefined;
  return { endpoint: `${allowedOrigin}/api/embed`, model };
}

export async function embedSearchText(
  provider: SearchEmbeddingProvider, input: string[], kind: "search_query" | "search_document", timeout: number,
) {
  // Nomic's retrieval model distinguishes query text from the documents it indexes.
  const texts = /^nomic-embed-text(?::|$)/i.test(provider.model) ? input.map(text => `${kind}: ${text}`) : input;
  try {
    const response = await fetch(provider.endpoint, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: provider.model, input: texts }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new SearchEmbeddingError("Ollama did not generate embeddings.");
    const body = z.object({ embeddings: embeddingSchema }).parse(await response.json());
    if (body.embeddings.length !== input.length ||
      body.embeddings.some(vector => vector.length !== body.embeddings[0]?.length)) {
      throw new SearchEmbeddingError("Ollama returned incompatible embeddings.");
    }
    return body.embeddings;
  } catch (error) {
    if (error instanceof SearchEmbeddingError) throw error;
    throw new SearchEmbeddingError("The Ollama embedding service is unavailable.");
  }
}

export async function indexSearchFiles(orgId: string, provider: SearchEmbeddingProvider) {
  const candidates = await withOrgTx(orgId, tx => tx.select({
    id: fileEntries.id, text: searchSource, hash: searchSourceHash,
  }).from(fileEntries).where(and(eq(fileEntries.orgId, orgId), visibleFile(), sql`NOT EXISTS (
    SELECT 1 FROM ${aiEnrichments}
    WHERE ${aiEnrichments.orgId} = ${orgId} AND ${aiEnrichments.fileEntryId} = ${fileEntries.id}
      AND ${aiEnrichments.provider} = 'ollama' AND ${aiEnrichments.model} = ${provider.model}
      AND ${aiEnrichments.searchSourceHash} = ${searchSourceHash}
  )`)).orderBy(fileEntries.id).limit(INDEX_BATCH_SIZE + 1));
  const batch = candidates.slice(0, INDEX_BATCH_SIZE);
  if (!batch.length) return { indexed: 0, hasMore: false };

  const embeddings = await embedSearchText(provider, batch.map(file => file.text), "search_document", 30_000);
  const current = searchEmbeddingProvider(await loadSearchSettings(orgId));
  if (current?.endpoint !== provider.endpoint || current.model !== provider.model) {
    throw new SearchEmbeddingError("Search settings changed during indexing. Start indexing again.");
  }

  const indexed = await withOrgTx(orgId, async tx => {
    const currentFiles = await tx.select({ id: fileEntries.id, hash: searchSourceHash })
      .from(fileEntries).where(and(eq(fileEntries.orgId, orgId), visibleFile(), inArray(fileEntries.id, batch.map(file => file.id))))
      .orderBy(fileEntries.id).for("share");
    const hashes = new Map(currentFiles.map(file => [file.id, file.hash]));
    const rows = batch.flatMap((file, index) => file.hash === hashes.get(file.id) ? [{
      orgId, fileEntryId: file.id, provider: "ollama", model: provider.model,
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
