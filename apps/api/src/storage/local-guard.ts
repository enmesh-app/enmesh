import { sql } from "drizzle-orm";
import { config } from "../config.js";
import type { withOrgTx } from "../db/index.js";
import { LocalStorageDriver } from "./local.js";
import { PathConfinementError, type StorageDriver } from "./types.js";

export async function overlapsReadOnlyLibrary(
  tx: Parameters<Parameters<typeof withOrgTx>[1]>[0],
  driver: StorageDriver,
  relativePaths: string[],
) {
  if (!(driver instanceof LocalStorageDriver)) return false;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('enmesh_read_only_storage'))`);
  const roots = await tx.execute<{ roots: string[] }>(
    sql`SELECT enmesh_read_only_roots(${config.dataDir}) AS roots`,
  );
  try {
    return await driver.overlapsReadOnlyRoots(relativePaths, roots.rows[0]!.roots);
  } catch (error) {
    if (error instanceof PathConfinementError) return true;
    throw error;
  }
}
