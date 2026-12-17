import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type GeminiQuotaLimits = {
  requestsPerMinute: number;
  requestsPerDay: number;
  tokensPerMinute: number;
  timeZone: string;
  databasePath?: string;
};

export type GeminiUsageStats = {
  quotaDay: string;
  requestsPerDay: number;
  successfulRequests: number;
  failedRequests: number;
  rejectedRequests: number;
  requestsPerMinute: number;
  estimatedTokensPerMinute: number;
  remainingRequestsToday: number;
  remainingRequestsThisMinute: number;
  remainingTokensThisMinute: number;
  limits: {
    requestsPerMinute: number;
    requestsPerDay: number;
    tokensPerMinute: number;
  };
};

export class GeminiQuotaLimitError extends Error {
  readonly code = "GEMINI_QUOTA_EXHAUSTED";
  readonly httpStatus = 429;

  constructor(
    message: string,
    readonly retryAt?: number
  ) {
    super(message);
    this.name = "GeminiQuotaLimitError";
  }
}

export class GeminiQuotaStore {
  private readonly database: DatabaseSync;

  constructor(readonly limits: GeminiQuotaLimits, now = Date.now) {
    this.now = now;
    new Intl.DateTimeFormat("en-US", { timeZone: limits.timeZone });
    const databasePath = limits.databasePath ?? resolve(process.cwd(), "data", "gemini-usage.sqlite");
    if (databasePath !== ":memory:") mkdirSync(dirname(resolve(databasePath)), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    this.database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS gemini_requests (
        id INTEGER PRIMARY KEY,
        model TEXT NOT NULL,
        reserved_at INTEGER NOT NULL,
        quota_day TEXT NOT NULL,
        estimated_tokens INTEGER NOT NULL CHECK(estimated_tokens >= 0),
        status TEXT NOT NULL CHECK(status IN ('reserved', 'succeeded', 'failed'))
      );
      CREATE INDEX IF NOT EXISTS gemini_requests_reserved_at_idx ON gemini_requests(reserved_at);
      CREATE INDEX IF NOT EXISTS gemini_requests_quota_day_idx ON gemini_requests(quota_day);
      CREATE TABLE IF NOT EXISTS gemini_provider_blocks (
        model TEXT PRIMARY KEY NOT NULL,
        blocked_until INTEGER NOT NULL,
        reason TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gemini_quota_denials (
        id INTEGER PRIMARY KEY,
        denied_at INTEGER NOT NULL,
        quota_day TEXT NOT NULL,
        reason TEXT NOT NULL
      );
    `);
  }

  private readonly now: () => number;

  reserve(model: string, estimatedTokens: number) {
    const now = this.now();
    const quotaDay = getQuotaDay(now, this.limits.timeZone);
    const tokens = Math.max(0, Math.ceil(estimatedTokens));
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.prepare("DELETE FROM gemini_requests WHERE reserved_at < ?").run(now - 48 * 60 * 60 * 1000);
      const providerBlock = this.database.prepare(
        "SELECT blocked_until, reason FROM gemini_provider_blocks WHERE model = ?"
      ).get(model) as { blocked_until: number; reason: string } | undefined;
      if (providerBlock && providerBlock.blocked_until > now) {
        throw new GeminiQuotaLimitError(
          providerBlock.reason === "daily-quota"
            ? "Gemini's daily request quota is exhausted. Wait for the quota reset or review the model's RPD quota."
            : "Gemini has asked this model to wait before another request. Try again after the provider's retry time.",
          providerBlock.blocked_until
        );
      }
      if (providerBlock) {
        this.database.prepare("DELETE FROM gemini_provider_blocks WHERE model = ?").run(model);
      }

      const rolling = this.database.prepare(`
        SELECT COUNT(*) AS requests, COALESCE(SUM(estimated_tokens), 0) AS tokens,
          MIN(reserved_at) AS oldest
        FROM gemini_requests WHERE reserved_at > ?
      `).get(now - 60_000) as { requests: number; tokens: number; oldest: number | null };
      if (rolling.requests >= this.limits.requestsPerMinute) {
        const retryAt = (rolling.oldest ?? now) + 60_000;
        throw new GeminiQuotaLimitError(
          `Gemini's local limit of ${this.limits.requestsPerMinute} requests per rolling minute has been reached. Wait before trying again.`,
          retryAt
        );
      }
      if (rolling.tokens + tokens > this.limits.tokensPerMinute) {
        const retryAt = (rolling.oldest ?? now) + 60_000;
        throw new GeminiQuotaLimitError(
          `Gemini's estimated token limit of ${this.limits.tokensPerMinute} tokens per rolling minute would be exceeded. Wait or reduce the prompt size.`,
          retryAt
        );
      }

      const daily = this.database.prepare(
        "SELECT COUNT(*) AS requests FROM gemini_requests WHERE quota_day = ?"
      ).get(quotaDay) as { requests: number };
      if (daily.requests >= this.limits.requestsPerDay) {
        throw new GeminiQuotaLimitError(
          `Gemini's local daily limit of ${this.limits.requestsPerDay} requests has been reached. Wait for the configured quota day to reset.`,
          nextQuotaDayStart(now, this.limits.timeZone)
        );
      }

      const result = this.database.prepare(`
        INSERT INTO gemini_requests (model, reserved_at, quota_day, estimated_tokens, status)
        VALUES (?, ?, ?, ?, 'reserved')
      `).run(model, now, quotaDay, tokens);
      this.database.exec("COMMIT");
      return Number(result.lastInsertRowid);
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (error instanceof GeminiQuotaLimitError) this.recordDenial(error.message);
      throw error;
    }
  }

  complete(id: number, status: "succeeded" | "failed") {
    this.database.prepare("UPDATE gemini_requests SET status = ? WHERE id = ?").run(status, id);
  }

  close() {
    this.database.close();
  }

  blockModel(model: string, blockedUntil: number, reason: string) {
    this.database.prepare(`
      INSERT INTO gemini_provider_blocks (model, blocked_until, reason) VALUES (?, ?, ?)
      ON CONFLICT(model) DO UPDATE SET blocked_until = MAX(blocked_until, excluded.blocked_until), reason = excluded.reason
    `).run(model, blockedUntil, reason);
  }

  recordDenial(reason: string) {
    const now = this.now();
    this.deny(reason, getQuotaDay(now, this.limits.timeZone), now);
  }

  stats(): GeminiUsageStats {
    const now = this.now();
    const quotaDay = getQuotaDay(now, this.limits.timeZone);
    const daily = this.database.prepare(`
      SELECT COUNT(*) AS requests,
        SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
      FROM gemini_requests WHERE quota_day = ?
    `).get(quotaDay) as { requests: number; succeeded: number | null; failed: number | null };
    const rolling = this.database.prepare(`
      SELECT COUNT(*) AS requests, COALESCE(SUM(estimated_tokens), 0) AS tokens
      FROM gemini_requests WHERE reserved_at > ?
    `).get(now - 60_000) as { requests: number; tokens: number };
    const denials = this.database.prepare(
      "SELECT COUNT(*) AS requests FROM gemini_quota_denials WHERE quota_day = ?"
    ).get(quotaDay) as { requests: number };
    return {
      quotaDay,
      requestsPerDay: daily.requests,
      successfulRequests: daily.succeeded ?? 0,
      failedRequests: daily.failed ?? 0,
      rejectedRequests: denials.requests,
      requestsPerMinute: rolling.requests,
      estimatedTokensPerMinute: rolling.tokens,
      remainingRequestsToday: Math.max(0, this.limits.requestsPerDay - daily.requests),
      remainingRequestsThisMinute: Math.max(0, this.limits.requestsPerMinute - rolling.requests),
      remainingTokensThisMinute: Math.max(0, this.limits.tokensPerMinute - rolling.tokens),
      limits: {
        requestsPerMinute: this.limits.requestsPerMinute,
        requestsPerDay: this.limits.requestsPerDay,
        tokensPerMinute: this.limits.tokensPerMinute
      }
    };
  }

  private deny(reason: string, quotaDay: string, deniedAt: number) {
    this.database.prepare(
      "INSERT INTO gemini_quota_denials (denied_at, quota_day, reason) VALUES (?, ?, ?)"
    ).run(deniedAt, quotaDay, reason);
  }
}

function getQuotaDay(timestamp: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(timestamp);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function nextQuotaDayStart(timestamp: number, timeZone: string) {
  const currentDay = getQuotaDay(timestamp, timeZone);
  let low = timestamp;
  let high = timestamp + 48 * 60 * 60 * 1000;
  while (high - low > 1000) {
    const middle = Math.floor((low + high) / 2);
    if (getQuotaDay(middle, timeZone) === currentDay) low = middle;
    else high = middle;
  }
  return high;
}
