import { GeminiQuotaLimitError, GeminiQuotaStore, type GeminiQuotaLimits, type GeminiUsageStats } from "./gemini-quota-store.js";

type GeminiRequestLogLevel = "info" | "warn" | "error";
type GeminiRequestLogger = Pick<Console, GeminiRequestLogLevel>;

type QueuedRequest = {
  run: () => Promise<void>;
};

export type GeminiRequestManagerOptions = {
  maxConcurrent?: number;
  maxQueued?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  random?: () => number;
  scheduleRetry?: (callback: () => void, delayMs: number) => void;
  logger?: GeminiRequestLogger;
  quota?: Partial<GeminiQuotaLimits>;
  databasePath?: string;
  now?: () => number;
};

export class GeminiRequestQueueError extends Error {
  readonly code = "GEMINI_QUEUE_FULL";
  readonly httpStatus = 503;

  constructor() {
    super("Gemini is busy processing other requests. Please try again shortly.");
    this.name = "GeminiRequestQueueError";
  }
}

export class GeminiQuotaExhaustedError extends Error {
  readonly code = "GEMINI_RATE_LIMITED";
  readonly httpStatus = 429;

  constructor(message = "Gemini's configured request quota is exhausted. Wait for the displayed quota reset before trying again.", readonly retryAt?: number) {
    super(message);
    this.name = "GeminiQuotaExhaustedError";
  }
}

export class GeminiRequestManager {
  private readonly maxConcurrent: number;
  private readonly maxQueued: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly random: () => number;
  private readonly scheduleRetry: (callback: () => void, delayMs: number) => void;
  private readonly logger: GeminiRequestLogger;
  private readonly quotaStore: GeminiQuotaStore;
  private readonly now: () => number;
  private readonly queue: QueuedRequest[] = [];
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly completed = new Map<string, { result: unknown; expiresAt: number }>();
  private active = 0;

  constructor(options: GeminiRequestManagerOptions = {}) {
    this.maxConcurrent = options.maxConcurrent ?? 1;
    this.maxQueued = options.maxQueued ?? 64;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 500;
    this.maxDelayMs = options.maxDelayMs ?? 30_000;
    this.random = options.random ?? Math.random;
    this.scheduleRetry = options.scheduleRetry ?? ((callback, delayMs) => {
      setTimeout(callback, delayMs);
    });
    this.logger = options.logger ?? console;
    this.now = options.now ?? Date.now;
    this.quotaStore = new GeminiQuotaStore({
      requestsPerMinute: options.quota?.requestsPerMinute ?? 3,
      requestsPerDay: options.quota?.requestsPerDay ?? 10,
      tokensPerMinute: options.quota?.tokensPerMinute ?? 10_000,
      timeZone: options.quota?.timeZone ?? "UTC",
      databasePath: options.databasePath ?? options.quota?.databasePath
    }, this.now);
  }

  run<T>(
    kind: string,
    model: string,
    dedupeKey: string,
    operation: () => Promise<T>,
    estimatedTokens = 1
  ): Promise<T> {
    const key = `${kind}:${model}:${dedupeKey}`;
    const existing = this.inFlight.get(key);
    if (existing) {
      this.logger.info("[gemini] Request deduplicated", {
        timestamp: new Date().toISOString(),
        task: kind,
        model,
        queueLength: this.queue.length
      });
      return existing as Promise<T>;
    }
    this.pruneCompleted();
    const previousResult = this.completed.get(key);
    if (previousResult) {
      this.logger.info("[gemini] Completed request reused", {
        timestamp: new Date().toISOString(),
        task: kind,
        model,
        queueLength: this.queue.length
      });
      return Promise.resolve(previousResult.result as T);
    }

    const requestedAt = this.now();
    const timestamp = new Date(requestedAt).toISOString();
    let attempts = 0;
    let firstAttemptAt: number | undefined;
    const pending = new Promise<T>((resolve, reject) => {
      const enqueueAttempt = () => {
        if (this.queue.length >= this.maxQueued) {
          this.logger.warn("[gemini] Request rejected: queue full", {
            timestamp,
            task: kind,
            model,
            queueLength: this.queue.length
          });
          reject(new GeminiRequestQueueError());
          return;
        }

        this.queue.push({
          run: async () => {
            let reservationId: number;
            try {
              reservationId = this.quotaStore.reserve(model, estimatedTokens);
            } catch (error) {
              if (error instanceof GeminiQuotaLimitError) {
                this.logger.warn("[gemini] Request rejected by local quota guard", {
                  timestamp,
                  task: kind,
                  model,
                  statusCode: 429,
                  quota: this.quotaStore.stats(),
                  queueLength: this.queue.length
                });
                reject(new GeminiQuotaExhaustedError(error.message, error.retryAt));
                return;
              }
              reject(error);
              return;
            }
            attempts += 1;
            firstAttemptAt ??= this.now();
            try {
              const result = await operation();
              this.quotaStore.complete(reservationId, "succeeded");
              this.completed.set(key, { result, expiresAt: this.now() + 10 * 60_000 });
              this.logger.info("[gemini] Request completed", {
                timestamp,
                task: kind,
                model,
                durationMs: this.now() - requestedAt,
                queueWaitMs: firstAttemptAt - requestedAt,
                statusCode: 200,
                retryAttempts: attempts - 1,
                queueLength: this.queue.length
              });
              resolve(result);
            } catch (error) {
              this.quotaStore.complete(reservationId, "failed");
              const statusCode = getProviderStatus(error);
              const retryAfterMs = getRetryAfterMs(error);
              const errorCategory = classifyGeminiProviderError(error);
              const providerCode = getProviderCode(error);
              const resourceExhausted = providerCode.includes("RESOURCE_EXHAUSTED") ||
                getProviderErrorText(error).includes("resource_exhausted");
              if (errorCategory === "daily-quota") {
                const suggestedBlockMs = retryAfterMs ?? getRetryDelayFromMessage(error);
                const blockMs = suggestedBlockMs && suggestedBlockMs > 0
                  ? suggestedBlockMs
                  : 24 * 60 * 60 * 1000;
                this.quotaStore.blockModel(model, this.now() + blockMs, "daily-quota");
                this.logger.error("[gemini] Model quota exhausted; requests paused", {
                  timestamp,
                  task: kind,
                  model,
                  durationMs: this.now() - requestedAt,
                  statusCode: 429,
                  retryAttempts: attempts - 1,
                  blockedForMs: blockMs,
                  queueLength: this.queue.length
                });
                reject(new GeminiQuotaExhaustedError(
                  "Gemini's daily request quota is exhausted. Wait for the quota reset or review the model's RPD quota in Google AI Studio.",
                  this.now() + blockMs
                ));
                return;
              }
              if (resourceExhausted || errorCategory === "rate-limit") {
                if (retryAfterMs !== undefined && retryAfterMs > 0) {
                  this.quotaStore.blockModel(model, this.now() + retryAfterMs, "provider-retry-after");
                }
                this.logger.warn("[gemini] Rate limit returned; no automatic retry", {
                  timestamp,
                  task: kind,
                  model,
                  durationMs: this.now() - requestedAt,
                  statusCode: statusCode ?? "unknown",
                  retryAfterMs,
                  queueLength: this.queue.length
                });
                reject(retryAfterMs !== undefined
                  ? new GeminiQuotaExhaustedError(
                      "Gemini returned a rate-limit response. Automatic retries are disabled; wait for the provider's retry time.",
                      this.now() + retryAfterMs
                    )
                  : error);
                return;
              }
              if (attempts <= this.maxRetries && errorCategory === "temporary") {
                const delayMs = retryAfterMs ?? this.backoffDelay(attempts);
                this.logger.warn("[gemini] Temporary provider failure; retry scheduled", {
                  timestamp,
                  task: kind,
                  model,
                  durationMs: this.now() - requestedAt,
                  statusCode: statusCode ?? "unknown",
                  retryAttempt: attempts,
                  retryAfterMs: delayMs,
                  queueLength: this.queue.length
                });
                this.scheduleRetry(enqueueAttempt, delayMs);
                return;
              }

              this.logger.error("[gemini] Request failed", {
                timestamp,
                task: kind,
                model,
                durationMs: this.now() - requestedAt,
                queueWaitMs: firstAttemptAt - requestedAt,
                statusCode: statusCode ?? "unknown",
                errorCategory,
                retryAfterMs: retryAfterMs ?? "not provided",
                retryAttempts: attempts - 1,
                queueLength: this.queue.length
              });
              reject(error);
            }
          }
        });
        this.drain();
      };

      enqueueAttempt();
    });

    const tracked = pending.finally(() => {
      if (this.inFlight.get(key) === tracked) this.inFlight.delete(key);
    });
    this.inFlight.set(key, tracked);
    return tracked;
  }

  private drain() {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const request = this.queue.shift();
      if (!request) return;
      this.active += 1;
      void request.run().finally(() => {
        this.active -= 1;
        this.drain();
      });
    }
  }

  private backoffDelay(retryAttempt: number) {
    const exponential = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** (retryAttempt - 1));
    return Math.round(exponential * (0.5 + this.random()));
  }

  getUsageStats(): GeminiUsageStats {
    return this.quotaStore.stats();
  }

  close() {
    this.quotaStore.close();
  }

  private pruneCompleted() {
    const now = this.now();
    for (const [key, entry] of this.completed) {
      if (entry.expiresAt <= now) this.completed.delete(key);
    }
    while (this.completed.size > 256) {
      const oldest = this.completed.keys().next().value as string | undefined;
      if (!oldest) return;
      this.completed.delete(oldest);
    }
  }
}

export function isDailyQuotaError(error: unknown) {
  return classifyGeminiProviderError(error) === "daily-quota";
}

export type GeminiProviderErrorCategory =
  | "daily-quota"
  | "rate-limit"
  | "billing"
  | "authentication"
  | "access-denied"
  | "model"
  | "invalid-request"
  | "temporary"
  | "other";

export function classifyGeminiProviderError(error: unknown): GeminiProviderErrorCategory {
  const status = getProviderStatus(error);
  const code = getProviderCode(error);
  const message = getProviderErrorText(error);

  if (status === 402 || /\bbilling\b|\bpayment required\b|\bpayment method\b|\bbilling account\b|\bpaid plan\b/.test(message)) {
    return "billing";
  }
  if (/\bdaily quota\b|\bquota per day\b|\bper day\b|\brpd\b|requests_per_day|generaterequestsperday/.test(message)) {
    return "daily-quota";
  }
  if (
    status === 401 ||
    code.includes("API_KEY_INVALID") ||
    /api key (?:is )?not valid|invalid api key|api_key_invalid/.test(message)
  ) {
    return "authentication";
  }
  if (
    /\bmodel\b.{0,60}\b(?:not found|not available|not supported|does not exist|unknown)\b|\b(?:not found|not available|not supported)\b.{0,60}\bmodel\b/.test(message)
  ) {
    return "model";
  }
  if (
    status === 429 ||
    code.includes("RESOURCE_EXHAUSTED") ||
    /\brate limit\b|\btoo many requests\b/.test(message)
  ) {
    return "rate-limit";
  }
  if (status === 503 || status === 504) return "temporary";
  if (status === 403) return "access-denied";
  if (status === 400 || status === 422) return "invalid-request";
  return "other";
}

export function getProviderErrorText(error: unknown) {
  const values: string[] = [];
  const seen = new Set<object>();
  const collect = (value: unknown, depth: number) => {
    if (typeof value === "string") {
      values.push(value.slice(0, 4000));
      return;
    }
    if (depth >= 5 || !value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 50)) collect(item, depth + 1);
      return;
    }
    for (const [key, nested] of Object.entries(value).slice(0, 50)) {
      if (["stack", "headers", "request", "config"].includes(key.toLowerCase())) continue;
      collect(nested, depth + 1);
    }
  };
  if (error instanceof Error) values.push(error.message.slice(0, 4000));
  if (error && typeof error === "object") {
    const record = error as { details?: unknown; response?: unknown; error?: unknown };
    collect(record.details, 0);
    collect(record.response, 0);
    collect(record.error, 0);
  }
  return values.join(" ").toLowerCase();
}

function getRetryDelayFromMessage(error: unknown) {
  const retryMessage = getProviderErrorText(error).match(/retry in\s+(.+)/i)?.[1];
  if (!retryMessage) return undefined;
  const units: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000 };
  let total = 0;
  for (const match of retryMessage.matchAll(/(\d+(?:\.\d+)?)\s*(h|m|s)\b/gi)) {
    total += Number(match[1]) * units[match[2].toLowerCase()];
  }
  return total > 0 ? Math.ceil(total) : undefined;
}

function getProviderStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { status?: unknown; code?: unknown; response?: { status?: unknown } };
  if (typeof record.status === "number") return record.status;
  if (typeof record.response?.status === "number") return record.response.status;
  return typeof record.code === "number" ? record.code : undefined;
}

function getProviderCode(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return "";
  const code = error.code;
  return typeof code === "string" ? code.toUpperCase() : "";
}

function getRetryAfterMs(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { headers?: unknown; response?: { headers?: unknown } };
  const value = readHeader(record.headers, "retry-after") ??
    readHeader(record.response?.headers, "retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function readHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const candidate = headers as { get?: (key: string) => unknown };
  if (typeof candidate.get === "function") {
    const value = candidate.get(name);
    return typeof value === "string" ? value : undefined;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name && typeof value === "string") return value;
  }
  return undefined;
}
