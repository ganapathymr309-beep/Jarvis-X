import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type ModelRole =
  | "assistant"
  | "research"
  | "programming"
  | "knowledge_retrieval"
  | "task_planning"
  | "productivity"
  | "document"
  | "system"
  | "memory";

export type ModelPreferences = {
  defaultModel: string;
  automaticRouting: boolean;
  keepAlive: string;
  agentModels: Partial<Record<ModelRole, string>>;
};

const modelRoles: ModelRole[] = [
  "assistant", "research", "programming", "knowledge_retrieval", "task_planning",
  "productivity", "document", "system", "memory"
];

export class ModelManagementStore {
  private readonly database: DatabaseSync;

  constructor(databasePath = resolve(process.cwd(), "data", "jarvis-models.sqlite"), initialDefaultModel = "llama3.2:3b") {
    if (databasePath !== ":memory:") mkdirSync(dirname(resolve(databasePath)), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    this.database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS model_preferences (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        preferences_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ollama_model_metadata (
        name TEXT PRIMARY KEY,
        metadata_json TEXT NOT NULL,
        available INTEGER NOT NULL DEFAULT 1,
        last_seen_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS model_benchmarks (
        id INTEGER PRIMARY KEY,
        model TEXT NOT NULL,
        results_json TEXT NOT NULL,
        completed_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS model_benchmarks_model_idx ON model_benchmarks(model, completed_at DESC);
    `);
    this.database.prepare(`
      INSERT OR IGNORE INTO model_preferences (id, preferences_json, updated_at)
      VALUES (1, ?, ?)
    `).run(JSON.stringify({
      defaultModel: initialDefaultModel,
      automaticRouting: true,
      keepAlive: "5m",
      agentModels: {
        assistant: initialDefaultModel,
        task_planning: initialDefaultModel
      }
    } satisfies ModelPreferences), new Date().toISOString());
  }

  getPreferences(): ModelPreferences {
    const row = this.database.prepare(
      "SELECT preferences_json AS preferencesJson FROM model_preferences WHERE id = 1"
    ).get() as { preferencesJson: string };
    const preferences = JSON.parse(row.preferencesJson) as Partial<ModelPreferences>;
    return {
      defaultModel: preferences.defaultModel ?? "llama3.2:3b",
      automaticRouting: preferences.automaticRouting ?? true,
      keepAlive: preferences.keepAlive ?? "5m",
      agentModels: preferences.agentModels ?? {}
    };
  }

  savePreferences(preferences: ModelPreferences) {
    this.database.prepare(`
      UPDATE model_preferences SET preferences_json = ?, updated_at = ? WHERE id = 1
    `).run(JSON.stringify(preferences), new Date().toISOString());
    return this.getPreferences();
  }

  saveInventory(models: Array<{ name: string; [key: string]: unknown }>) {
    const now = new Date().toISOString();
    this.database.prepare("UPDATE ollama_model_metadata SET available = 0").run();
    const save = this.database.prepare(`
      INSERT INTO ollama_model_metadata (name, metadata_json, available, last_seen_at)
      VALUES (?, ?, 1, ?)
      ON CONFLICT(name) DO UPDATE SET
        metadata_json = excluded.metadata_json,
        available = 1,
        last_seen_at = excluded.last_seen_at
    `);
    for (const model of models) save.run(model.name, JSON.stringify(model), now);
  }

  trackedModels() {
    const rows = this.database.prepare(`
      SELECT name, metadata_json AS metadataJson, available, last_seen_at AS lastSeenAt
      FROM ollama_model_metadata ORDER BY name
    `).all() as Array<{ name: string; metadataJson: string; available: number; lastSeenAt: string }>;
    return rows.map((row) => ({
      name: row.name,
      metadata: JSON.parse(row.metadataJson) as unknown,
      available: row.available === 1,
      lastSeenAt: row.lastSeenAt
    }));
  }

  latestBenchmarks() {
    const rows = this.database.prepare(`
      SELECT model, results_json AS resultsJson, completed_at AS completedAt
      FROM model_benchmarks AS current
      WHERE completed_at = (
        SELECT MAX(completed_at) FROM model_benchmarks WHERE model = current.model
      )
      ORDER BY model
    `).all() as Array<{ model: string; resultsJson: string; completedAt: string }>;
    return rows.map((row) => ({
      model: row.model,
      results: JSON.parse(row.resultsJson) as unknown,
      completedAt: row.completedAt
    }));
  }

  recordBenchmark(model: string, results: unknown) {
    this.database.prepare(`
      INSERT INTO model_benchmarks (model, results_json, completed_at) VALUES (?, ?, ?)
    `).run(model, JSON.stringify(results), new Date().toISOString());
  }

  close() {
    this.database.close();
  }
}

export function createModelManagementStore(initialDefaultModel: string, testEnvironment = process.env.NODE_ENV === "test") {
  return new ModelManagementStore(
    testEnvironment ? ":memory:" : resolve(process.cwd(), "data", "jarvis-models.sqlite"),
    initialDefaultModel
  );
}

export function isModelRole(value: string): value is ModelRole {
  return modelRoles.includes(value as ModelRole);
}
