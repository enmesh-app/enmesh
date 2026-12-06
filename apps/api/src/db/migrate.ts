import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DRIZZLE_DIR = path.resolve(__dirname, "../../drizzle");

export async function runMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS _enmesh_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const entries = (await fs.readdir(DRIZZLE_DIR))
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const filename of entries) {
      const { rows } = await client.query(
        "SELECT 1 FROM _enmesh_migrations WHERE name = $1",
        [filename],
      );
      if (rows.length > 0) continue;

      const sqlContent = await fs.readFile(path.join(DRIZZLE_DIR, filename), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sqlContent);
        await client.query("INSERT INTO _enmesh_migrations (name) VALUES ($1)", [filename]);
        await client.query("COMMIT");
        console.info(`[migrations] applied ${filename}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    client.release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMigrations()
    .then(() => {
      console.info("[migrations] complete");
      return pool.end();
    })
    .catch((err) => {
      console.error("[migrations] failed", err);
      process.exit(1);
    });
}
