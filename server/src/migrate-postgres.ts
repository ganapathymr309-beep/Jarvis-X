import "dotenv/config";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";

const { Pool } = pg;

async function migrate() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const dryRun = process.argv.includes("--dry-run");
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined
  });
  const migrationDirectory = resolve(process.cwd(), "database", "migrations");
  const files = (await readdir(migrationDirectory))
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .sort();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  let appliedCount = 0;
  for (const file of files) {
    const version = file.replace(/\.sql$/, "");
    const sql = await readFile(resolve(migrationDirectory, file), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const existing = await pool.query(
      "SELECT checksum FROM schema_migrations WHERE version=$1",
      [version]
    );
    if (existing.rows.length > 0) {
      if (existing.rows[0].checksum !== checksum) {
        throw new Error(`Migration ${version} checksum mismatch.`);
      }
      continue;
    }
    if (dryRun) {
      console.log(`[dry-run] Would apply ${version}`);
      continue;
    }
    await pool.query("BEGIN");
    try {
      await pool.query(sql);
      await pool.query(
        "INSERT INTO schema_migrations (version,checksum) VALUES ($1,$2)",
        [version, checksum]
      );
      await pool.query("COMMIT");
      appliedCount += 1;
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }
  await pool.end();
  console.log(dryRun
    ? "PostgreSQL migration dry-run completed."
    : `PostgreSQL migration completed. Applied ${appliedCount} migration(s).`);
}

migrate().catch((error) => {
  console.error("PostgreSQL migration failed.", error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
