import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GeminiRequestManager } from "../src/gemini-request-manager.js";

const silentLogger = {
  info() {},
  warn() {},
  error() {}
};

function createManager(options: ConstructorParameters<typeof GeminiRequestManager>[0] = {}) {
  return new GeminiRequestManager({ databasePath: ":memory:", ...options });
}

test("successful mocked Gemini responses pass through unchanged", async () => {
  const manager = createManager({ logger: silentLogger });
  const mockedResponse = { output_text: "Mock answer.", id: "mock-interaction" };
  const response = await manager.run("chat", "model", "success", async () => mockedResponse);
  assert.equal(response, mockedResponse);
});

test("Gemini request manager limits simultaneous provider calls", async () => {
  const manager = createManager({ logger: silentLogger });
  let active = 0;
  let maximumActive = 0;
  let releaseFirst!: () => void;
  let signalFirstStarted!: () => void;
  const firstStarted = new Promise<void>((resolve) => { signalFirstStarted = resolve; });
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const first = manager.run("chat", "model", "first", async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    signalFirstStarted();
    await firstGate;
    active -= 1;
    return "first";
  });
  let secondStarted = false;
  const second = manager.run("chat", "model", "second", async () => {
    secondStarted = true;
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    active -= 1;
    return "second";
  });

  await firstStarted;
  assert.equal(secondStarted, false);
  releaseFirst();
  assert.deepEqual(await Promise.all([first, second]), ["first", "second"]);
  assert.equal(maximumActive, 1);
});

test("identical in-flight Gemini requests share one provider result", async () => {
  const manager = createManager({ logger: silentLogger });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const operation = async () => {
    calls += 1;
    await gate;
    return "shared";
  };
  const first = manager.run("chat", "model", "same-session-request", operation);
  const duplicate = manager.run("chat", "model", "same-session-request", operation);
  assert.equal(duplicate, first);
  release();
  assert.deepEqual(await Promise.all([first, duplicate]), ["shared", "shared"]);
  assert.equal(calls, 1);
});

test("completed Gemini operations reuse the response instead of sending duplicates", async () => {
  const manager = createManager({ logger: silentLogger });
  let calls = 0;
  const operation = async () => {
    calls += 1;
    return { output_text: "cached response" };
  };
  const first = await manager.run("chat", "model", "completed-operation", operation);
  const replay = await manager.run("chat", "model", "completed-operation", operation);
  assert.deepEqual(replay, first);
  assert.equal(calls, 1);
  assert.equal(manager.getUsageStats().requestsPerDay, 1);
});

test("strict rolling RPM limit reserves capacity before concurrent provider calls", async () => {
  let now = Date.now();
  const manager = createManager({
    now: () => now,
    quota: { requestsPerMinute: 3, requestsPerDay: 10, tokensPerMinute: 10_000, timeZone: "UTC" },
    logger: silentLogger
  });
  let providerCalls = 0;
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) =>
    manager.run("chat", "model", `concurrent-${index}`, async () => {
      providerCalls += 1;
      return "ok";
    })
  ));
  assert.equal(providerCalls, 3);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 3);
  assert.equal(manager.getUsageStats().requestsPerMinute, 3);

  now += 60_001;
  await manager.run("chat", "model", "after-window", async () => {
    providerCalls += 1;
    return "ok";
  });
  assert.equal(providerCalls, 4);
});

test("daily request reservations persist across manager restarts and count failed provider calls", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-gemini-quota-"));
  const databasePath = join(directory, "usage.sqlite");
  let now = Date.now();
  const limits = { requestsPerMinute: 3, requestsPerDay: 10, tokensPerMinute: 10_000, timeZone: "UTC" };
  const firstManager = createManager({ databasePath, now: () => now, quota: limits, logger: silentLogger });
  try {
    for (let index = 0; index < 10; index += 1) {
      await firstManager.run("chat", "model", `daily-${index}`, async () => "ok");
      now += 60_001;
    }
    assert.equal(firstManager.getUsageStats().requestsPerDay, 10);
    firstManager.close();

    const restartedManager = createManager({ databasePath, now: () => now, quota: limits, logger: silentLogger });
    let calls = 0;
    await assert.rejects(restartedManager.run("chat", "model", "daily-overflow", async () => {
      calls += 1;
      return "must not run";
    }), /daily limit of 10 requests/i);
    assert.equal(calls, 0);
    assert.equal(restartedManager.getUsageStats().successfulRequests, 10);
    assert.equal(restartedManager.getUsageStats().remainingRequestsToday, 0);
    restartedManager.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("daily reservations reset at the configured quota-day boundary", async () => {
  let now = Date.parse("2026-12-16T23:59:30.000Z");
  const manager = createManager({
    now: () => now,
    quota: { requestsPerMinute: 3, requestsPerDay: 1, tokensPerMinute: 10_000, timeZone: "UTC" },
    logger: silentLogger
  });
  await manager.run("chat", "model", "before-midnight", async () => "ok");
  assert.equal(manager.getUsageStats().requestsPerDay, 1);
  now += 61_000;
  await manager.run("chat", "model", "after-midnight", async () => "ok");
  assert.equal(manager.getUsageStats().requestsPerDay, 1);
  assert.equal(manager.getUsageStats().successfulRequests, 1);
});

test("estimated tokens are reserved against the rolling TPM ceiling", async () => {
  const manager = createManager({
    quota: { requestsPerMinute: 3, requestsPerDay: 10, tokensPerMinute: 10_000, timeZone: "UTC" },
    logger: silentLogger
  });
  let providerCalls = 0;
  await manager.run("chat", "model", "tokens-one", async () => {
    providerCalls += 1;
    return "ok";
  }, 6_000);
  await assert.rejects(manager.run("chat", "model", "tokens-two", async () => {
    providerCalls += 1;
    return "must not run";
  }, 5_000), /estimated token limit of 10000/i);
  assert.equal(providerCalls, 1);
  assert.equal(manager.getUsageStats().estimatedTokensPerMinute, 6_000);
});

test("failed attempts and quota rejections are included in usage statistics", async () => {
  const manager = createManager({ logger: silentLogger });
  await assert.rejects(manager.run("chat", "model", "failed-stat", async () => {
    throw Object.assign(new Error("invalid request"), { status: 400 });
  }));
  const stats = manager.getUsageStats();
  assert.equal(stats.requestsPerDay, 1);
  assert.equal(stats.failedRequests, 1);
  assert.equal(stats.successfulRequests, 0);
});

test("separate manager instances share atomic quota reservations", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-gemini-race-"));
  const databasePath = join(directory, "usage.sqlite");
  const quota = { requestsPerMinute: 3, requestsPerDay: 10, tokensPerMinute: 10_000, timeZone: "UTC" };
  const managers = [
    createManager({ databasePath, quota, logger: silentLogger }),
    createManager({ databasePath, quota, logger: silentLogger })
  ];
  let providerCalls = 0;
  try {
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) =>
      managers[index % managers.length].run("chat", "model", `multi-manager-${index}`, async () => {
        providerCalls += 1;
        return "ok";
      })
    ));
    assert.equal(providerCalls, 3);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 3);
    assert.equal(managers[0].getUsageStats().requestsPerMinute, 3);
  } finally {
    managers.forEach((manager) => manager.close());
    rmSync(directory, { recursive: true, force: true });
  }
});

test("503 retries recover but 429 never retries automatically", async () => {
  const manager = createManager({
    baseDelayMs: 1,
    maxDelayMs: 1,
    random: () => 0,
    scheduleRetry: (callback) => callback(),
    logger: silentLogger
  });
  let temporaryAttempts = 0;
  const result = await manager.run("chat", "model", "temporary-503", async () => {
    temporaryAttempts += 1;
    if (temporaryAttempts === 1) throw Object.assign(new Error("temporary provider error"), { status: 503 });
    return "recovered";
  });
  assert.equal(result, "recovered");
  assert.equal(temporaryAttempts, 2);

  let rateLimitAttempts = 0;
  await assert.rejects(manager.run("chat", "model-429", "rate-limit", async () => {
    rateLimitAttempts += 1;
    throw Object.assign(new Error("requests per minute limit"), {
      status: 429,
      headers: new Headers({ "retry-after": "0" })
    });
  }));
  assert.equal(rateLimitAttempts, 1);
});

test("retry budget stops after three retries", async () => {
  const retryDelays: number[] = [];
  const randomValues = [0, 0.5, 1];
  const manager = createManager({
    quota: { requestsPerMinute: 10, requestsPerDay: 10, tokensPerMinute: 10_000, timeZone: "UTC" },
    baseDelayMs: 100,
    maxDelayMs: 1000,
    random: () => randomValues.shift() ?? 0.5,
    scheduleRetry: (callback, delayMs) => {
      retryDelays.push(delayMs);
      callback();
    },
    logger: silentLogger
  });
  let attempts = 0;
  await assert.rejects(manager.run("chat", "model", "retry-budget", async () => {
    attempts += 1;
    throw Object.assign(new Error("temporary provider error"), { status: 503 });
  }));
  assert.equal(attempts, 4);
  assert.deepEqual(retryDelays, [50, 200, 600]);
});

test("Retry-After blocks later requests without retrying; permanent errors are not retried", async () => {
  const retryDelays: number[] = [];
  let now = Date.now();
  const manager = createManager({
    quota: { requestsPerMinute: 10, requestsPerDay: 10, tokensPerMinute: 10_000, timeZone: "UTC" },
    baseDelayMs: 0,
    maxDelayMs: 0,
    scheduleRetry: (callback, delayMs) => {
      retryDelays.push(delayMs);
      callback();
    },
    now: () => now,
    logger: silentLogger
  });
  let retryAfterAttempts = 0;
  await assert.rejects(manager.run("chat", "model", "retry-after", async () => {
    retryAfterAttempts += 1;
    throw Object.assign(new Error("temporary rate limit"), {
      status: 429,
      headers: new Headers({ "retry-after": "2" })
    });
  }), /automatic retries are disabled/i);
  assert.equal(retryAfterAttempts, 1);
  assert.deepEqual(retryDelays, []);
  await assert.rejects(manager.run("chat", "model", "blocked-until-retry-after", async () => {
    retryAfterAttempts += 1;
    return "should remain blocked";
  }), /wait before another request/i);
  assert.equal(retryAfterAttempts, 1);
  now += 2_001;

  for (const [key, status, message] of [
    ["invalid-key", 400, "invalid API key"],
    ["unauthorized", 401, "unauthorized API key"],
    ["forbidden", 403, "forbidden API key"],
    ["daily-quota", 429, "20 requests per day quota exhausted"]
  ] as const) {
    let attempts = 0;
    await assert.rejects(manager.run("chat", `model-${key}`, key, async () => {
      attempts += 1;
      throw Object.assign(new Error(message), { status });
    }));
    assert.equal(attempts, 1);
  }

  let resourceExhaustedAttempts = 0;
  await assert.rejects(manager.run("chat", "model-resource-exhausted", "no-retry-after", async () => {
    resourceExhaustedAttempts += 1;
    throw Object.assign(new Error("RESOURCE_EXHAUSTED"), { status: 429, code: "RESOURCE_EXHAUSTED" });
  }));
  assert.equal(resourceExhaustedAttempts, 1);
});

test("daily quota exhaustion pauses subsequent calls for that model", async () => {
  const manager = createManager({ logger: silentLogger });
  let providerCalls = 0;
  await assert.rejects(manager.run("chat", "model", "quota-first", async () => {
    providerCalls += 1;
    throw Object.assign(new Error("You exceeded your current quota."), {
      status: 429,
      code: "RESOURCE_EXHAUSTED",
      headers: new Headers({ "retry-after": "0" }),
      details: [{
        quotaMetric: "generativelanguage.googleapis.com/generate_requests_per_day",
        quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier"
      }]
    });
  }), /daily request quota is exhausted/i);

  await assert.rejects(manager.run("vision", "model", "quota-second", async () => {
    providerCalls += 1;
    return "should not reach provider";
  }), /daily request quota is exhausted/i);
  assert.equal(providerCalls, 1);
});

test("per-minute RESOURCE_EXHAUSTED respects Retry-After and is not automatically retried", async () => {
  let attempts = 0;
  const delays: number[] = [];
  let now = Date.now();
  const manager = createManager({
    scheduleRetry: (callback, delayMs) => {
      delays.push(delayMs);
      callback();
    },
    now: () => now,
    logger: silentLogger
  });
  await assert.rejects(manager.run("chat", "model-rpm", "rpm-retry", async () => {
    attempts += 1;
    throw Object.assign(new Error("You exceeded your current quota."), {
      status: 429,
      code: "RESOURCE_EXHAUSTED",
      headers: new Headers({ "retry-after": "1" }),
      details: [{ quotaMetric: "generativelanguage.googleapis.com/generate_requests_per_minute" }]
    });
  }));

  assert.equal(attempts, 1);
  assert.deepEqual(delays, []);
  await assert.rejects(manager.run("chat", "model-rpm", "blocked", async () => {
    attempts += 1;
    return "should remain blocked";
  }), /wait before another request/i);
  assert.equal(attempts, 1);
  now += 1_001;
});

test("multiple agent tasks share the same serialized manager and the queue recovers after failure", async () => {
  const manager = createManager({ logger: silentLogger });
  let releaseFirst!: () => void;
  let signalFirstStarted!: () => void;
  const firstStarted = new Promise<void>((resolve) => { signalFirstStarted = resolve; });
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let active = 0;
  let maximumActive = 0;
  const planning = manager.run("task-planning", "model", "agent-a", async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    signalFirstStarted();
    await firstGate;
    active -= 1;
    throw Object.assign(new Error("permanent malformed request"), { status: 400 });
  });
  let researchStarted = false;
  const research = manager.run("web-research", "model", "agent-b", async () => {
    researchStarted = true;
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    active -= 1;
    return { output_text: "Research complete." };
  });
  await firstStarted;
  assert.equal(researchStarted, false);
  releaseFirst();
  await assert.rejects(planning, /permanent malformed request/);
  assert.deepEqual(await research, { output_text: "Research complete." });
  assert.equal(researchStarted, true);
  assert.equal(maximumActive, 1);
});
