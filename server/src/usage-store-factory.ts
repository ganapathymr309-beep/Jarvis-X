import pg from "pg";
import { config } from "./config.js";
import { UsageStore, type UsageRecord } from "./usage-store.js";

const { Pool } = pg;

export class PostgresUsageStore {
  private readonly pool: InstanceType<typeof Pool>;
  constructor(databaseUrl: string) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      ssl: config.nodeEnv === "production" ? { rejectUnauthorized: true } : undefined,
      max: 10
    });
  }
  record(record: UsageRecord) {
    return this.pool.query(
      `INSERT INTO model_usage (
        user_id,provider,model,input_tokens,output_tokens,
        estimated_tokens_avoided,estimated_cost_avoided,response_latency,
        routing_reason,status,created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [null, record.provider, record.model, record.inputTokens, record.outputTokens,
        record.estimatedTokensAvoided, record.estimatedCostUsd, record.latencyMs,
        record.routingReason, record.status, record.timestamp]
    );
  }
  async summarize(sessionId?: string) {
    const result = await this.pool.query(
      `SELECT
        COUNT(*)::int AS requests,
        COUNT(*) FILTER (WHERE provider='ollama' AND status='succeeded')::int AS "ollamaRequests",
        COUNT(*) FILTER (WHERE provider='openrouter' AND status='succeeded')::int AS "openrouterRequests",
        COALESCE(SUM(input_tokens) FILTER (WHERE provider='openrouter'),0)::int AS "openrouterInputTokens",
        COALESCE(SUM(output_tokens) FILTER (WHERE provider='openrouter'),0)::int AS "openrouterOutputTokens",
        COALESCE(SUM(input_tokens) FILTER (WHERE provider='ollama'),0)::int AS "ollamaInputTokens",
        COALESCE(SUM(output_tokens) FILTER (WHERE provider='ollama'),0)::int AS "ollamaOutputTokens",
        COALESCE(SUM(estimated_tokens_avoided),0)::int AS "estimatedTokensAvoided",
        COALESCE(SUM(estimated_cost_avoided),0)::float AS "estimatedCostUsd",
        COALESCE(AVG(response_latency) FILTER (WHERE status='succeeded'),0)::float AS "averageLatencyMs",
        COUNT(*) FILTER (WHERE status='failed')::int AS "fallbackCount"
       FROM model_usage`
    );
    const row = result.rows[0] as Record<string, number>;
    const recent = await this.pool.query(
      `SELECT provider,model,routing_reason AS "routingReason",response_latency AS "latencyMs",status,created_at AS timestamp
       FROM model_usage ORDER BY created_at DESC LIMIT 20`
    );
    return {
      ...row,
      openrouterTotalTokens: (row.openrouterInputTokens ?? 0) + (row.openrouterOutputTokens ?? 0),
      ollamaTotalTokens: (row.ollamaInputTokens ?? 0) + (row.ollamaOutputTokens ?? 0),
      metricsAre: "actual-where-provider-reports-them-estimates-otherwise",
      recent: recent.rows
    };
  }
  close() { return this.pool.end(); }
}

export function createUsageStore() {
  if (config.nodeEnv === "test") return new UsageStore();
  if (config.databaseUrl) return new PostgresUsageStore(config.databaseUrl);
  return new UsageStore();
}
