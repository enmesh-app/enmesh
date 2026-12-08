import { and, eq, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { SearchQueryAST } from "@enmesh/shared";
import { fileEntries } from "../db/index.js";

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, "\\$&");
}

function catalogTermMatches(term: string): SQL {
  const pattern = `%${escapeLike(term)}%`;
  return sql`(
    ${fileEntries.filename} ILIKE ${pattern}
    OR ${fileEntries.relativePath} ILIKE ${pattern}
    OR coalesce(${fileEntries.innerPath}, '') ILIKE ${pattern}
  )`;
}

export function catalogLexicalSearch(terms: readonly string[]) {
  const literalMatch = and(...terms.map(catalogTermMatches));
  // Punctuation can be meaningful in catalog names. Keep those searches literal.
  if (!terms.length || terms.some(term => !/^[\p{L}\p{N}]+(?:\s+[\p{L}\p{N}]+)*$/u.test(term))) {
    return { match: literalMatch };
  }
  const searchText = sql`to_tsvector('english', ${fileEntries.filename} || ' ' || ${fileEntries.relativePath} || ' ' || COALESCE(${fileEntries.innerPath}, ''))`;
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
      clauses.push(sql`${catalogTermMatches(term)} = ${include}`);
    }
  }
  for (const [names, include] of [
    [ast.tags, true],
    [ast.excludedTags, false],
  ] as const) {
    for (const tag of names) {
      clauses.push(sql`EXISTS (
        SELECT 1 FROM file_entry_tags ft JOIN tags t ON t.id = ft.tag_id
        WHERE ft.file_entry_id = ${fileEntries.id} AND t.org_id = ${orgId} AND t.name = ${tag}
      ) = ${include}`);
    }
  }
  if (ast.creators.length) {
    const names = sql.join(
      ast.creators.map((name) => sql`lower(${name})`),
      sql`, `,
    );
    clauses.push(sql`EXISTS (
      SELECT 1 FROM creators c WHERE c.org_id = ${orgId} AND lower(c.name) IN (${names}) AND (
        c.id = ${fileEntries.creatorId} OR (${fileEntries.creatorId} IS NULL AND EXISTS (
          SELECT 1 FROM model_set_items mi JOIN model_sets m ON m.id = mi.model_set_id
          WHERE mi.file_entry_id = ${fileEntries.id} AND m.org_id = ${orgId} AND m.creator_id = c.id
        ))
      )
    )`);
  }
  return clauses;
}
