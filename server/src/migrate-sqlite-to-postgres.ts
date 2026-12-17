import "dotenv/config";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";

const { Pool } = pg;

async function migrate() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const dryRun = process.argv.includes("--dry-run");
  const sqlite = new DatabaseSync(process.env.SQLITE_ACCOUNTS_DB_PATH || "data/jarvis-accounts.sqlite");
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined
  });

  const users = sqlite.prepare(
    "SELECT id,name,email,password_hash,created_at,updated_at FROM users"
  ).all() as Array<Record<string, string>>;
  const preferences = sqlite.prepare(
    "SELECT * FROM user_preferences"
  ).all() as Array<Record<string, unknown>>;
  const conversations = sqlite.prepare(
    "SELECT id,user_id,title,created_at,updated_at FROM conversations"
  ).all() as Array<Record<string, string>>;
  const messages = sqlite.prepare(
    "SELECT id,conversation_id,user_id,role,content,provider,model,token_usage,created_at FROM messages"
  ).all() as Array<Record<string, string | null>>;

  console.log(`Source counts: users=${users.length}, preferences=${preferences.length}, conversations=${conversations.length}, messages=${messages.length}`);
  if (dryRun) {
    await pool.end();
    sqlite.close();
    console.log("SQLite-to-PostgreSQL dry-run completed. Source data was not changed.");
    return;
  }

  await pool.query("BEGIN");
  try {
    for (const row of users) {
      await pool.query(
        `INSERT INTO users (id,name,email,password_hash,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT(id) DO NOTHING`,
        [row.id, row.name, row.email, row.password_hash, row.created_at, row.updated_at]
      );
    }
    for (const row of preferences) {
      await pool.query(
        `INSERT INTO user_preferences (
          user_id,theme,accent_color,font_settings,layout_configuration,
          assistant_name,assistant_personality,wake_word_enabled,
          model_preference,language_preference
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT(user_id) DO NOTHING`,
        [row.user_id, row.theme, row.accent_color,
          JSON.stringify({ fontSize: row.font_size, interfaceDensity: row.interface_density }),
          row.layout_configuration, row.assistant_name, row.assistant_personality,
          row.wake_word_enabled === 1, row.model_preference, row.language]
      );
    }
    for (const row of conversations) {
      await pool.query(
        `INSERT INTO conversations (id,user_id,title,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`,
        [row.id, row.user_id, row.title, row.created_at, row.updated_at]
      );
    }
    for (const row of messages) {
      await pool.query(
        `INSERT INTO messages (id,conversation_id,user_id,role,content,provider,model,token_usage,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING`,
        [row.id, row.conversation_id, row.user_id, row.role, row.content,
          row.provider, row.model,
          row.token_usage ? JSON.parse(row.token_usage) : null, row.created_at]
      );
    }
    await pool.query("COMMIT");
  } catch (error) {
    await pool.query("ROLLBACK");
    throw error;
  } finally {
    sqlite.close();
    await pool.end();
  }
  console.log("SQLite-to-PostgreSQL import completed. Source data was preserved.");
}

migrate().catch((error) => {
  console.error("SQLite-to-PostgreSQL migration failed.", error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
