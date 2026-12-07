import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import pg from "pg";
import { config } from "../config.js";
import * as schema from "./schema.js";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 20,
  idleTimeoutMillis: 15_000,
  connectionTimeoutMillis: 5_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
});

pool.on("error", (err) => {
  console.warn("[db] idle postgres client dropped, evicting from pool:", err.message);
});

export const db: NodePgDatabase<typeof schema> = drizzle(pool, { schema });

/**
 * Executes a callback inside a transaction with PostgreSQL RLS tenant context set.
 * All tenant-scoped tables enforce `org_id = current_setting('app.current_org_id', true)::uuid`.
 */
export async function withOrgTx<T>(
  orgId: string,
  fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>,
  options?: Parameters<typeof db.transaction>[1],
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_org_id', ${orgId}, true)`);
    return fn(tx);
  }, options);
}

export * from "./schema.js";
