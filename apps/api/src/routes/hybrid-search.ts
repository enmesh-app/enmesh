import { and, eq, isNotNull, sql, type SQL } from "drizzle-orm";
import { embedSearchText, SearchEmbeddingError, searchSourceHash, type SearchEmbeddingProvider } from "../ai/search-embeddings.js";
import { aiEnrichments, fileEntries, withOrgTx } from "../db/index.js";

const VECTOR_SHORTLIST_LIMIT = 150;
const MAX_COSINE_DISTANCE = 0.6;
const RRF_RANK_CONSTANT = 60;

export async function embedSearchQuery(orgId: string, provider: SearchEmbeddingProvider, query: string) {
  if (query.length > 1000) return undefined;
  const [indexed] = await withOrgTx(orgId, tx => tx.select({ id: aiEnrichments.id }).from(aiEnrichments)
    .where(and(eq(aiEnrichments.orgId, orgId), eq(aiEnrichments.provider, provider.name),
      eq(aiEnrichments.model, provider.model), isNotNull(aiEnrichments.fileEntryId), isNotNull(aiEnrichments.embedding)))
    .limit(1));
  if (!indexed) return undefined;
  try {
    const [vector] = await embedSearchText(provider, [query], "search_query", 4_000);
    return vector && { name: provider.name, model: provider.model, vector };
  } catch (error) {
    if (!(error instanceof SearchEmbeddingError)) throw error;
    return undefined;
  }
}

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

/** Combine ranked lists by position so full-text scores and vector distances stay independent. */
export async function findHybridPage(tx: OrgTx, options: {
  filters?: SQL;
  lexicalWhere?: SQL;
  lexicalOrder: SQL[];
  embedding: Pick<SearchEmbeddingProvider, "name" | "model"> & { vector: number[] };
  limit: number;
  offset: number;
}) {
  const { filters, lexicalWhere, lexicalOrder, embedding, limit, offset } = options;
  const vector = JSON.stringify(embedding.vector);
  const distance = sql`CASE WHEN vector_dims(${aiEnrichments.embedding}) = ${embedding.vector.length}
    THEN ${aiEnrichments.embedding} <=> ${vector}::vector END`;
  const { rows } = await tx.execute<{ ids: string[]; total: number; semantic: boolean }>(sql`
    WITH lexical AS (
      SELECT ${fileEntries.id} AS id, row_number() OVER (ORDER BY ${sql.join(lexicalOrder, sql`, `)}) AS rank
      FROM ${fileEntries} WHERE ${lexicalWhere}
    ), nearby AS (
      SELECT ${fileEntries.id} AS id, min(${distance}) AS distance
      FROM ${fileEntries}
      JOIN ${aiEnrichments} ON ${aiEnrichments.orgId} = ${fileEntries.orgId}
        AND ${aiEnrichments.fileEntryId} = ${fileEntries.id}
      WHERE ${filters} AND ${aiEnrichments.embedding} IS NOT NULL
        AND ${aiEnrichments.provider} = ${embedding.name} AND ${aiEnrichments.model} = ${embedding.model}
        AND (${aiEnrichments.searchSourceHash} IS NULL OR ${aiEnrichments.searchSourceHash} = ${searchSourceHash})
      GROUP BY ${fileEntries.id}
      HAVING min(${distance}) <= ${MAX_COSINE_DISTANCE}
      ORDER BY distance, id
      LIMIT ${VECTOR_SHORTLIST_LIMIT}
    ), semantic AS (
      SELECT id, row_number() OVER (ORDER BY distance, id) AS rank FROM nearby
    ), fused AS (
      SELECT id, lexical.rank AS lexical_rank, semantic.rank AS semantic_rank,
        COALESCE(1.0 / (${RRF_RANK_CONSTANT}::int + lexical.rank), 0)
        + COALESCE(1.0 / (${RRF_RANK_CONSTANT}::int + semantic.rank), 0) AS score
      FROM lexical FULL JOIN semantic USING (id)
    )
    SELECT ARRAY(SELECT id FROM fused ORDER BY score DESC, lexical_rank, semantic_rank, id
      LIMIT ${limit} OFFSET ${offset}) AS ids,
      (SELECT count(*)::int FROM fused) AS total,
      EXISTS (SELECT 1 FROM semantic) AS semantic
  `);
  return rows[0]!;
}
