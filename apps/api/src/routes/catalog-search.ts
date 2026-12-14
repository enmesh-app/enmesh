import { and, eq, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { SearchQueryAST, WorkspaceSettings } from "@enmesh/shared";
import { fileEntries } from "../db/index.js";

export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, "\\$&");
}

export function catalogCaptionText(settings?: WorkspaceSettings) {
  const model = settings?.aiVisionModel.trim();
  if (!settings?.aiEnabled || !settings.aiVisionEnabled || !model) return undefined;
  return sql`coalesce((
    SELECT concat_ws(' ', caption.description, (
      SELECT string_agg(tag, ' ') FROM jsonb_array_elements_text(caption.suggested_tags) AS tag
    ))
    FROM ai_enrichments caption
    WHERE caption.org_id = ${fileEntries.orgId} AND caption.file_entry_id = ${fileEntries.id}
      AND caption.vision_source_sha256 IS NOT NULL AND caption.vision_source_sha256 = ${fileEntries.sha256}
      AND caption.provider = ${settings.aiVisionProvider} AND caption.model = ${model}
  ), '')`;
}

function catalogTermMatches(term: string, caption?: SQL): SQL {
  const pattern = `%${escapeLike(term)}%`;
  return sql`(
    ${fileEntries.filename} ILIKE ${pattern}
    OR ${fileEntries.relativePath} ILIKE ${pattern}
    OR EXISTS (
      SELECT 1 FROM printventory_records pv
      WHERE pv.org_id = ${fileEntries.orgId} AND pv.file_id = ${fileEntries.id}
      AND concat_ws(' ', pv.record->>'designer', pv.record->>'parentModel', pv.record->>'notes',
        pv.record->>'collections', pv.record->>'tags') ILIKE ${pattern}
    )
    OR coalesce(${fileEntries.innerPath}, '') ILIKE ${pattern}
    ${caption ? sql`OR ${caption} ILIKE ${pattern}` : sql.empty()}
  )`;
}

export function catalogLexicalSearch(terms: readonly string[], caption?: SQL) {
  const literalMatch = and(...terms.map(term => catalogTermMatches(term, caption)));
  // Punctuation can be meaningful in catalog names. Keep those searches literal.
  if (!terms.length || terms.some(term => !/^[\p{L}\p{N}]+(?:\s+[\p{L}\p{N}]+)*$/u.test(term))) {
    return { match: literalMatch };
  }
  const searchText = sql`to_tsvector('english', concat_ws(' ', ${fileEntries.filename}, ${fileEntries.relativePath}, ${fileEntries.innerPath}${caption ? sql`, ${caption}` : sql.empty()}))`;
  const query = sql`(${sql.join(terms.map(term => sql`phraseto_tsquery('english', ${term})`), sql` && `)})`;
  return {
    match: or(literalMatch, sql`${searchText} @@ ${query}`),
    rank: sql<number>`ts_rank(${searchText}, ${query})`,
  };
}

/** Score matches without changing which files the catalog filters admit. */
export function catalogSearchRank(terms: readonly string[]): SQL<number> {
  if (!terms.length) return sql<number>`0`;
  const scores = terms.map((term) => {
    const literal = escapeLike(term);
    const pattern = `%${literal}%`;
    return sql`CASE
      WHEN ${fileEntries.filename} ILIKE ${literal} THEN 3
      WHEN ${fileEntries.filename} ILIKE ${pattern} THEN 2
      WHEN ${fileEntries.innerPath} ILIKE ${pattern} THEN 1
      ELSE 0
    END`;
  });
  return sql<number>`(${sql.join(scores, sql` + `)})`;
}

export function catalogSearchConditions(
  ast: SearchQueryAST,
  orgId: string,
  rightsOverride?: string,
  licenseOverride?: string | null,
  caption?: SQL,
): SQL[] {
  const clauses: SQL[] = [];
  if (ast.formats.length) clauses.push(inArray(fileEntries.format, ast.formats));
  if (ast.excludedFormats.length) clauses.push(notInArray(fileEntries.format, ast.excludedFormats));
  const rights = rightsOverride ?? ast.rightsFilter;
  const license = licenseOverride ?? ast.licenseFilter;
  switch (rights) {
    case "commercial_ready":
      clauses.push(inArray(fileEntries.usageRights, ["owned", "licensed"]));
      break;
    case "restricted":
      clauses.push(inArray(fileEntries.usageRights, ["personal_only", "third_party_exclusive"]));
      break;
    case "owned":
    case "licensed":
    case "personal_only":
    case "third_party_exclusive":
    case "unverified":
      clauses.push(eq(fileEntries.usageRights, rights));
      break;
    default:
      if (license === "commercial")
        clauses.push(inArray(fileEntries.usageRights, ["owned", "licensed"]));
      if (license === "non-commercial")
        clauses.push(inArray(fileEntries.usageRights, ["personal_only", "third_party_exclusive"]));
      if (license === "unknown") clauses.push(eq(fileEntries.usageRights, "unverified"));
  }
  if (ast.hasMultiPlate !== null)
    clauses.push(sql`(coalesce(${fileEntries.plateCount}, 0) > 1) = ${ast.hasMultiPlate}`);
  for (const [terms, include] of [
    [ast.terms, true],
    [ast.excludedTerms, false],
  ] as const) {
    for (const term of terms) {
      clauses.push(sql`${catalogTermMatches(term, caption)} = ${include}`);
    }
  }
  for (const [names, include] of [
    [ast.tags, true],
    [ast.excludedTags, false],
  ] as const) {
    for (const tag of names) {
      clauses.push(sql`(EXISTS (
        SELECT 1 FROM file_entry_tags ft JOIN tags t ON t.id = ft.tag_id
        WHERE ft.file_entry_id = ${fileEntries.id} AND t.org_id = ${orgId} AND t.name = ${tag}
      ) OR EXISTS (
        SELECT 1 FROM printventory_records pv, jsonb_array_elements_text(pv.record->'tags') AS imported(name)
        WHERE pv.org_id = ${orgId} AND pv.file_id = ${fileEntries.id} AND lower(imported.name) = lower(${tag})
      )) = ${include}`);
    }
  }
  if (ast.creators.length) {
    const names = sql.join(
      ast.creators.map((name) => sql`lower(${name})`),
      sql`, `,
    );
    clauses.push(sql`EXISTS (
      WITH matching_creators AS (
        SELECT id FROM creators WHERE org_id = ${orgId} AND lower(name) IN (${names})
      ), search_creators AS (
        SELECT id FROM matching_creators
        UNION
        SELECT l.second_creator_id FROM creator_links l JOIN matching_creators c ON c.id = l.first_creator_id
        WHERE l.org_id = ${orgId}
        UNION
        SELECT l.first_creator_id FROM creator_links l JOIN matching_creators c ON c.id = l.second_creator_id
        WHERE l.org_id = ${orgId}
      )
      SELECT 1 FROM search_creators c WHERE c.id = ${fileEntries.creatorId} OR (
        ${fileEntries.creatorId} IS NULL AND EXISTS (
          SELECT 1 FROM model_set_items mi JOIN model_sets m ON m.id = mi.model_set_id
          WHERE mi.file_entry_id = ${fileEntries.id} AND m.org_id = ${orgId} AND m.creator_id = c.id
        )
      )
    )`);
  }
  return clauses;
}
