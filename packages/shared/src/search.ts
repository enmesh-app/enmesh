import { z } from "zod";

export const SearchQueryASTSchema = z.object({
  raw: z.string(), terms: z.array(z.string()), excludedTerms: z.array(z.string()),
  formats: z.array(z.string()), excludedFormats: z.array(z.string()),
  tags: z.array(z.string()), excludedTags: z.array(z.string()), creators: z.array(z.string()),
  licenseFilter: z.enum(["commercial", "non-commercial", "unknown"]).nullable(),
  rightsFilter: z.enum(["commercial_ready", "owned", "licensed", "personal_only", "third_party_exclusive", "restricted", "unverified"]).nullable(),
  inArchive: z.boolean().nullable(), hasMultiPlate: z.boolean().nullable(),
});
export type SearchQueryAST = z.infer<typeof SearchQueryASTSchema>;

/**
 * Parses Meshory-style search query syntax into a structured AST.
 * Supported tokens:
 * - Free-text terms and quoted phrases ("gridfinity bin")
 * - `format:3mf`, `-format:gcode`
 * - `tag:miniature`, `-tag:unsupported`
 * - `creator:"Alex Maker"`
 * - `license:commercial` | `license:non-commercial` | `license:unknown`
 * - `in:archive` | `-in:archive`
 * - `is:multiplate`
 */
export function parseSearchQuery(input: string): SearchQueryAST {
  const ast: SearchQueryAST = {
    raw: input,
    terms: [],
    excludedTerms: [],
    formats: [],
    excludedFormats: [],
    tags: [],
    excludedTags: [],
    creators: [],
    licenseFilter: null,
    rightsFilter: null,
    inArchive: null,
    hasMultiPlate: null,
  };

  const tokenRegex = /(-?[a-zA-Z]+:"[^"]*"|-?[a-zA-Z]+:[^\s]+|-?"[^"]+"|\S+)/g;
  const matches = input.match(tokenRegex) ?? [];

  for (const rawToken of matches) {
    const negated = rawToken.startsWith("-");
    const token = negated ? rawToken.slice(1) : rawToken;
    const colonIdx = token.indexOf(":");

    if (colonIdx > 0) {
      const key = token.slice(0, colonIdx).toLowerCase();
      const rawValue = token.slice(colonIdx + 1);
      const value = stripQuotes(rawValue).trim();
      if (!value) continue;

      switch (key) {
        case "format":
        case "ext":
          if (negated) ast.excludedFormats.push(value.toLowerCase());
          else ast.formats.push(value.toLowerCase());
          continue;
        case "tag":
          if (negated) ast.excludedTags.push(value.toLowerCase());
          else ast.tags.push(value.toLowerCase());
          continue;
        case "creator":
        case "author":
          ast.creators.push(value);
          continue;
        case "license": {
          const lower = value.toLowerCase();
          if (lower === "commercial" || lower === "sell" || lower === "yes") {
            ast.licenseFilter = negated ? "non-commercial" : "commercial";
          } else if (lower === "non-commercial" || lower === "nc" || lower === "personal") {
            ast.licenseFilter = "non-commercial";
          } else if (lower === "unknown") {
            ast.licenseFilter = "unknown";
          }
          continue;
        }
        case "rights": {
          const lower = value.toLowerCase();
          if (lower === "owned" || lower === "original") ast.rightsFilter = "owned";
          else if (lower === "licensed" || lower === "merchant") ast.rightsFilter = "licensed";
          else if (lower === "commercial" || lower === "commercial_ready")
            ast.rightsFilter = "commercial_ready";
          else if (lower === "personal" || lower === "personal_only")
            ast.rightsFilter = "personal_only";
          else if (lower === "third-party" || lower === "third_party" || lower === "third_party_exclusive" || lower === "client")
            ast.rightsFilter = "third_party_exclusive";
          else if (lower === "restricted") ast.rightsFilter = "restricted";
          else if (lower === "unverified" || lower === "unknown") ast.rightsFilter = "unverified";
          continue;
        }
        case "in":
          if (value.toLowerCase() === "archive" || value.toLowerCase() === "zip") {
            ast.inArchive = !negated;
          }
          continue;
        case "is":
          if (value.toLowerCase() === "multiplate" || value.toLowerCase() === "multi-plate") {
            ast.hasMultiPlate = !negated;
          }
          continue;
      }
    }

    const cleaned = stripQuotes(token).trim();
    if (!cleaned) continue;
    if (negated) {
      ast.excludedTerms.push(cleaned);
    } else {
      ast.terms.push(cleaned);
    }
  }

  return ast;
}

function stripQuotes(value: string): string {
  if (value.startsWith("\"") && value.endsWith("\"") && value.length >= 2) {
    return value.slice(1, -1);
  }
  return value;
}
