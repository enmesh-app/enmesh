import { ExtractedMetaSchema, PlateMetadataSchema, parseSearchQuery, type McpModelDetailsSchema, type McpSearchModelsSchema } from "@enmesh/shared";
import { and, asc, desc, eq, ilike, isNotNull, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { fileEntries, modelSetItems, modelSets, withOrgTx } from "../db/index.js";
import { catalogLexicalSearch, catalogSearchConditions, catalogSearchRank, escapeLike } from "./catalog-search.js";
import { availableBytes, visibleFile } from "./file-visibility.js";

const fileSummary = { id: fileEntries.id, name: fileEntries.filename, format: fileEntries.format, category: fileEntries.category };
const fileMetadata = {
  dimensionsMm: fileEntries.dimensionsMm,
  plateCount: fileEntries.plateCount,
  usageRights: fileEntries.usageRights,
  rightsHolder: fileEntries.rightsHolder,
  licenseSpdx: fileEntries.licenseSpdx,
  licenseExpiresAt: fileEntries.licenseExpiresAt,
};
const setSummary = { id: modelSets.id, name: modelSets.name };
const geometrySchema = ExtractedMetaSchema.pick({ triangleCount: true, vertexCount: true, volumeMm3: true, surfaceAreaMm2: true });
const plateSchema = PlateMetadataSchema.omit({ thumbnailKey: true, filamentColors: true });
const maxPlates = 50;

function page<T>(rows: T[], limit: number, offset: number) {
  return { items: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
}

function readableFile(orgId: string) {
  return and(eq(fileEntries.orgId, orgId), visibleFile(), availableBytes());
}

export function searchMcpCatalog(orgId: string, { query, kind, limit, offset }: z.infer<typeof McpSearchModelsSchema>) {
  return withOrgTx(orgId, async tx => {
    if (kind === "model_set") {
      const patterns = query.split(/\s+/).filter(Boolean).map(term => `%${escapeLike(term)}%`);
      const matches = patterns.map(pattern => or(ilike(modelSets.name, pattern), ilike(modelSets.description, pattern)));
      const rows = await tx.select(setSummary).from(modelSets)
        .where(and(eq(modelSets.orgId, orgId), ...matches))
        .orderBy(asc(modelSets.name), asc(modelSets.id)).limit(limit + 1).offset(offset);
      return { kind, ...page(rows, limit, offset) };
    }

    const ast = parseSearchQuery(query);
    const lexical = catalogLexicalSearch(ast.terms);
    const filters = catalogSearchConditions({ ...ast, terms: [] }, orgId);
    const archive = ast.inArchive === null ? undefined : ast.inArchive ? isNotNull(fileEntries.parentArchiveId) : isNull(fileEntries.parentArchiveId);
    const rank = ast.terms.length ? [desc(catalogSearchRank(ast.terms))] : [];
    if (lexical.rank) rank.push(desc(lexical.rank));
    const rows = await tx.select(fileSummary).from(fileEntries)
      .where(and(readableFile(orgId), archive, lexical.match, ...filters))
      .orderBy(...rank, asc(fileEntries.filename), asc(fileEntries.id)).limit(limit + 1).offset(offset);
    return { kind, ...page(rows, limit, offset) };
  }, { accessMode: "read only" });
}

export function readMcpModelDetails(orgId: string, { id, kind, limit, offset }: z.infer<typeof McpModelDetailsSchema>) {
  return withOrgTx(orgId, async tx => {
    if (kind === "model_set") {
      const [model] = await tx.select({
        ...setSummary, usageRights: modelSets.usageRights, rightsHolder: modelSets.rightsHolder,
        licenseSpdx: modelSets.licenseSpdx, licenseExpiresAt: modelSets.licenseExpiresAt,
      }).from(modelSets).where(and(eq(modelSets.orgId, orgId), eq(modelSets.id, id))).limit(1);
      if (!model) return null;
      const members = await tx.select({ ...fileSummary, ...fileMetadata, role: modelSetItems.role })
        .from(modelSetItems).innerJoin(fileEntries, eq(modelSetItems.fileEntryId, fileEntries.id))
        .where(and(eq(modelSetItems.modelSetId, id), readableFile(orgId)))
        .orderBy(asc(modelSetItems.sortOrder), asc(fileEntries.id)).limit(limit + 1).offset(offset);
      return { kind, ...model, members: page(members, limit, offset) };
    }

    const [file] = await tx.select({ ...fileSummary, ...fileMetadata, metadata: fileEntries.extractedMetaJson })
      .from(fileEntries).where(and(eq(fileEntries.id, id), readableFile(orgId))).limit(1);
    if (!file) return null;
    const { metadata, ...model } = file;
    const geometry = geometrySchema.safeParse(metadata);
    const storedPlates = Array.isArray(metadata?.plates) ? metadata.plates : [];
    const plates = storedPlates.slice(0, maxPlates).flatMap(plate => {
      const parsed = plateSchema.safeParse(plate);
      return parsed.success ? [parsed.data] : [];
    });
    return { kind, ...model, geometry: geometry.success ? geometry.data : {}, plates, platesTruncated: storedPlates.length > maxPlates };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
