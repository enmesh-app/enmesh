import { sql } from "drizzle-orm";
import { fileEntries } from "../db/index.js";

export function visibleFile() {
  return sql`EXISTS (SELECT 1 FROM visible_file_entries v WHERE v.id = ${fileEntries.id} AND v.org_id = ${fileEntries.orgId})`;
}

export function availableBytes() {
  return sql`${fileEntries.nasSeenIn} IS NULL AND ${fileEntries.trashState} IS NULL AND NOT EXISTS (
    SELECT 1 FROM file_entries parent WHERE parent.id = ${fileEntries.parentArchiveId}
      AND parent.org_id = ${fileEntries.orgId} AND parent.trash_state IS NOT NULL
  )`;
}
