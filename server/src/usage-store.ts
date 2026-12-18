import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type UsageRecord = {
  sessionId: string;
  provider: "ollama" | "openrouter";
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedTokensAvoided: number;
  estimatedCostUsd: number;
  latencyMs: number;
  routingReason: string;
  status: "succeeded" | "failed";
  timestamp: string;
};

export class UsageStore {
  private readonly database: DatabaseSync;

  constructor(databasePath = resolve(process.cwd(), "data", "jarvis-usage.sqlite")) {
    if (databasePath !== ":memory:") mkdirSync(dirname(resolve(databasePath)), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    const legacySchema = this.database.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'model_usage'"
    ).get() as { sql?: string } | undefined;
    if (legacySchema?.sql?.includes("'gemini'") && !legacySchema.sql.includes("'openrouter'")) {
      this.database.exec(`
        ALTER TABLE model_usage RENAME TO model_usage_legacy;
        CREATE TABLE model_usage (
          id INTEGER PRIMARY KEY,
          session_id TEXT NOT NULL,
          provider TEXT NOT NULL CHECK(provider IN ('ollama', 'openrouter')),
          model TEXT NOT NULL,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          estimated_tokens_avoided INTEGER NOT NULL DEFAULT 0,
          estimated_cost_usd REAL NOT NULL DEFAULT 0,
          latency_ms INTEGER NOT NULL DEFAULT 0,
          routing_reason TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('succeeded', 'failed')),
          timestamp TEXT NOT NULL
        );
        INSERT OR IGNORE INTO model_usage (
          id, session_id, provider, model, input_tokens, output_tokens,
          estimated_tokens_avoided, estimated_cost_usd, latency_ms,
          routing_reason, status, timestamp
        )
        SELECT id, session_id,
          CASE WHEN provider = 'ollama' THEN 'ollama' ELSE 'openrouter' END,
          model, input_tokens, output_tokens, estimated_tokens_avoided,
          estimated_cost_usd, latency_ms, routing_reason, status, timestamp
        FROM model_usage_legacy WHERE provider IN ('ollama', 'gemini');
        DROP TABLE model_usage_legacy;
      `);
    }
    this.database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS model_usage (
        id INTEGER PRIMARY KEY,
        session_id TEXT NOT NULL,
        provider TEXT NOT NULL CHECK(provider IN ('ollama', 'openrouter')),
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_tokens_avoided INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        routing_reason TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('succeeded', 'failed')),
        timestamp TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS model_usage_session_idx ON model_usage(session_id);
      CREATE INDEX IF NOT EXISTS model_usage_timestamp_idx ON model_usage(timestamp);
    `.replace("TEXT NOT NOT NULL", "TEXT NOT NULL"));
  }

  record(record: UsageRecord) {
    this.database.prepare(`
      INSERT INTO model_usage (
        session_id, provider, model, input_tokens, output_tokens,
        estimated_tokens_avoided, estimated_cost_usd, latency_ms,
        routing_reason, status, timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.sessionId, record.provider, record.model,
      record.inputTokens, record.outputTokens, record.estimatedTokensAvoided,
      record.estimatedCostUsd, record.latencyMs, record.routingReason,
      record.status, record.timestamp
    );
  }

  summarize(sessionId?: string) {
    const clause = sessionId ? "WHERE session_id = ?" : "";
    const args = sessionId ? [sessionId] : [];
    const totals = this.database.prepare(`
      SELECT
        COUNT(*) AS requests,
        SUM(CASE WHEN provider = 'ollama' AND status = 'succeeded' THEN 1 ELSE 0 END) AS ollamaRequests,
        SUM(CASE WHEN provider = 'openrouter' AND status = 'succeeded' THEN 1 ELSE 0 END) AS openrouterRequests,
        SUM(CASE WHEN status = 'succeeded' AND provider = 'openrouter' THEN input_tokens ELSE 0 END) AS openrouterInputTokens,
        SUM(CASE WHEN status = 'succeeded' AND provider = 'openrouter' THEN output_tokens ELSE 0 END) AS openrouterOutputTokens,
        SUM(CASE WHEN status = 'succeeded' AND provider = 'ollama' THEN input_tokens ELSE 0 END) AS ollamaInputTokens,
        SUM(CASE WHEN status = 'succeeded' AND provider = 'ollama' THEN output_tokens ELSE 0 END) AS ollamaOutputTokens,
        SUM(CASE WHEN status = 'succeeded' THEN estimated_tokens_avoided ELSE 0 END) AS estimatedTokensAvoided,
        SUM(CASE WHEN status = 'succeeded' THEN estimated_cost_usd ELSE 0 END) AS estimatedCostUsd,
        AVG(CASE WHEN status = 'succeeded' THEN latency_ms ELSE NULL END) AS averageLatencyMs,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS fallbackCount
      FROM model_usage ${clause}
    `).get(...args) as Record<string, number>;
    const recent = this.database.prepare(`
      SELECT provider, model, routing_reason AS routingReason, latency_ms AS latencyMs,
             status, timestamp
      FROM model_usage ${clause}
      ORDER BY timestamp DESC
      LIMIT 20
    `).all(...args) as Array<Record<string, string | number>>;
    return {
      ...totals,
      openrouterTotalTokens: (totals.openrouterInputTokens ?? 0) + (totals.openrouterOutputTokens ?? 0),
      ollamaTotalTokens: (totals.ollamaInputTokens ?? 0) + (totals.ollamaOutputTokens ?? 0),
      metricsAre: "actual-where-provider-reports-them-estimates-otherwise",
      recent
    };
  }

  close() {
    this.database.close();
  }
}
