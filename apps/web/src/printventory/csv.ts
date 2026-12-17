import { parse } from "csv-parse/browser/esm/sync";
import { catalogBuilder, MAX_MODELS } from "./metadata.js";

export const columnLabels = {
  path: "Relative path", size: "Size in bytes", sha256: "SHA-256", title: "Model name",
  revision: "Revision label", fileId: "File ID", designer: "Creator", tags: "Tags",
  notes: "Notes", source: "Source link", license: "License", licenseSpdx: "SPDX identifier",
  rightsHolder: "Rights holder", usageRights: "Usage rights",
};
export type Column = keyof typeof columnLabels;
export type Mapping = { header: boolean; columns: Partial<Record<Column, number>> };
export type Sample = { first: string[]; second?: string[] };

const aliases: Record<Column, string[]> = {
  path: ["path", "relativepath", "filepath", "originalfilename", "filename"],
  size: ["size", "sizebytes", "bytes"], sha256: ["sha256"], title: ["name", "title", "modelname"],
  revision: ["revision", "revisionlabel"], fileId: ["fileid"], designer: ["creator", "designer"],
  tags: ["tags", "keywords"], notes: ["notes", "description"], source: ["sourceurl", "modelsourceurl", "url"],
  license: ["license", "licence"], licenseSpdx: ["spdx", "licensespdx"],
  rightsHolder: ["rightsholder"], usageRights: ["usagerights"],
};
export function suggestColumns(first: string[]): Mapping {
  const keys = first.map(name => name.toLowerCase().replace(/[ _-]/g, ""));
  const columns: Mapping["columns"] = {};
  for (const key of Object.keys(aliases) as Column[]) {
    const indices = keys.flatMap((name, i) => aliases[key].includes(name) ? [i] : []);
    if (indices.length === 1) columns[key] = indices[0]!;
  }
  return { header: columns.path != null || Object.keys(columns).length > 1, columns };
}

export function readCsv(text: string, mapping?: Mapping) {
  let count = 0;
  const records = parse(text, {
    bom: true, skip_empty_lines: true, max_record_size: 65536,
    on_record(row: string[]) {
      if (++count > MAX_MODELS + 1 || row.length > 128) throw Error("Too many rows or columns");
      return row;
    },
  });
  const first = records[0];
  if (!first) throw Error("Empty CSV");
  if (!mapping) return { sample: { first, second: records[1] } };
  const { header, columns } = mapping;
  const positions = Object.values(columns);
  if (columns.path == null || positions.length !== new Set(positions).size
    || positions.some(i => !Number.isInteger(i) || i < 0 || i >= first.length)) throw Error("Choose a unique path column");
  const out = catalogBuilder("csv");
  first.forEach((value, index) => {
    if (!positions.includes(index)) out.skip(header && value ? value : "Column " + (index + 1));
  });
  for (const row of records.slice(header ? 1 : 0)) {
    const get = (key: Column) => {
      const i = columns[key];
      return i == null ? undefined : row[i] || undefined;
    };
    const bytes = get("size");
    out.add({
      path: (get("path") ?? "").replaceAll("\\", "/"), sha256: get("sha256")?.toLowerCase(),
      revision: get("revision"), fileId: get("fileId"), rightsHolder: get("rightsHolder"),
      usageRights: get("usageRights"), licenseSpdx: get("licenseSpdx"),
    }, {
      parentModel: get("title"), designer: get("designer"), notes: get("notes"),
      source: get("source"), license: get("license"),
      tags: get("tags")?.split(/[,;]/).map(v => v.trim()).filter(Boolean) ?? [],
    }, bytes == null ? undefined : /^\d+$/.test(bytes) ? Number(bytes) : NaN);
  }
  return out.finish();
}
