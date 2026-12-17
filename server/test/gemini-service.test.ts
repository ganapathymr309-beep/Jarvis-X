import assert from "node:assert/strict";
import { test } from "node:test";
import { GeminiService, GeminiServiceError } from "../src/gemini-service.js";
import type { ToolDescriptor } from "../src/agent/types.js";

function createMockedService(
  respond: (request: unknown, attempt: number) => Promise<{ output_text: string; id: string }>
) {
  const service = new GeminiService("mock-key", "gemini-4-hydrogen", "gemini-4-hydrogen", {
    databasePath: ":memory:"
  });
  let attempts = 0;
  Object.defineProperty(service, "client", {
    value: {
      interactions: {
        async create(request: unknown) {
          attempts += 1;
          return respond(request, attempts);
        }
      }
    }
  });
  return {
    service,
    get attempts() {
      return attempts;
    }
  };
}

test("Google per-day quota metadata is classified and not retried", async () => {
  const mocked = createMockedService(async () => {
    throw Object.assign(new Error("You exceeded your current quota."), {
      status: 429,
      code: "RESOURCE_EXHAUSTED",
      details: [{
        quotaMetric: "generativelanguage.googleapis.com/generate_requests_per_day",
        quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier"
      }]
    });
  });

  await assert.rejects(
    mocked.service.generateReply("Hello"),
    (error: unknown) => error instanceof GeminiServiceError &&
      error.code === "GEMINI_RATE_LIMITED" &&
      /daily request quota/i.test(error.message)
  );
  assert.equal(mocked.attempts, 1);
});

test("Gemini final responses are instructed to avoid raw tool data and explain failures naturally", async () => {
  let capturedRequest: unknown;
  const mocked = createMockedService(async (request) => {
    capturedRequest = request;
    return { output_text: "I couldn't retrieve current sources. I can try another search.", id: "final-interaction" };
  });

  await mocked.service.generateTaskResponse("Find current news.", [{
    stepId: "search-step",
    title: "Search the web",
    toolId: "web_search",
    result: { status: "failed", message: "This tool did not produce a usable result." }
  }]);

  const request = capturedRequest as { input: string; system_instruction: string };
  assert.match(request.system_instruction, /Handle greetings, introductions, casual conversation, explanations, and general knowledge questions directly/);
  assert.match(request.system_instruction, /never expose raw tool messages, empty arrays, JSON, API payloads, or debugging details/i);
  assert.match(request.input, /If a tool failed or returned nothing, explain the limitation naturally/);
});

test("per-minute RESOURCE_EXHAUSTED honors Retry-After without an automatic retry", async () => {
  const mocked = createMockedService(async (_request, attempt) => {
    assert.equal(attempt, 1);
    throw Object.assign(new Error("You exceeded your current quota."), {
      status: 429,
      code: "RESOURCE_EXHAUSTED",
      headers: new Headers({ "retry-after": "1" }),
      details: [{ quotaMetric: "generativelanguage.googleapis.com/generate_requests_per_minute" }]
    });
  });

  await assert.rejects(
    mocked.service.generateReply("Hello"),
    (error: unknown) => error instanceof GeminiServiceError &&
      error.code === "GEMINI_RATE_LIMITED" &&
      /automatic retries are disabled/i.test(error.message) &&
      error.retryAt !== undefined
  );
  assert.equal(mocked.attempts, 1);
});

test("RPM and TPM errors are reported separately without speculative retries", async () => {
  const cases = [
    {
      metric: "generativelanguage.googleapis.com/generate_requests_per_minute",
      message: /request-per-minute limit/i
    },
    {
      metric: "generativelanguage.googleapis.com/generate_content_input_tokens_per_minute",
      message: /token-per-minute limit/i
    }
  ];

  for (const [index, item] of cases.entries()) {
    const mocked = createMockedService(async () => {
      throw Object.assign(new Error("You exceeded your current quota."), {
        status: 429,
        code: "RESOURCE_EXHAUSTED",
        details: [{ quotaMetric: item.metric }]
      });
    });
    await assert.rejects(
      mocked.service.generateReply(`Rate-limit test ${index}`),
      (error: unknown) => error instanceof GeminiServiceError &&
        error.code === "GEMINI_RATE_LIMITED" &&
        item.message.test(error.message)
    );
    assert.equal(mocked.attempts, 1);
  }
});

test("authentication, billing, and invalid-model errors remain distinct and are not retried", async () => {
  const cases = [
    {
      name: "authentication",
      error: Object.assign(new Error("API key not valid"), { status: 401 }),
      expectedCode: "GEMINI_AUTH_FAILED"
    },
    {
      name: "billing",
      error: Object.assign(new Error("Billing account is not enabled for this project."), { status: 403 }),
      expectedCode: "GEMINI_BILLING_REQUIRED"
    },
    {
      name: "model",
      error: Object.assign(new Error("Model gemini-test was not found."), { status: 404 }),
      expectedCode: "GEMINI_MODEL_UNAVAILABLE"
    }
  ];

  for (const [index, item] of cases.entries()) {
    const mocked = createMockedService(async () => {
      throw item.error;
    });
    await assert.rejects(
      mocked.service.generateReply(`Request ${index}`),
      (error: unknown) => error instanceof GeminiServiceError && error.code === item.expectedCode,
      item.name
    );
    assert.equal(mocked.attempts, 1, `${item.name} errors must not be retried`);
  }
});

test("unclassified RESOURCE_EXHAUSTED is not retried or mislabeled as daily quota", async () => {
  const mocked = createMockedService(async () => {
    throw Object.assign(new Error("RESOURCE_EXHAUSTED"), {
      status: 429,
      code: "RESOURCE_EXHAUSTED"
    });
  });

  await assert.rejects(
    mocked.service.generateReply("Hello"),
    (error: unknown) => error instanceof GeminiServiceError &&
      error.code === "GEMINI_RATE_LIMITED" &&
      /currently limited/i.test(error.message) &&
      !/daily/i.test(error.message)
  );
  assert.equal(mocked.attempts, 1);
});

test("Gemini planning continues to send its full registered tool descriptors", async () => {
  const tool: ToolDescriptor = {
    id: "memory_save",
    agentId: "memory",
    name: "Save approved memory",
    description: "Persist user-requested context in SQLite for this session. Requires explicit approval.",
    inputDescription: '{"content":"text to save","kind":"context"}',
    requiresApproval: true,
    permissionRequirements: ["Persist only after explicit user approval."]
  };
  let capturedRequest: unknown;
  const mocked = createMockedService(async (request) => {
    capturedRequest = request;
    return {
      output_text: JSON.stringify({ title: "Answer directly", steps: [], response: "Done." }),
      id: "gemini-plan-interaction"
    };
  });

  const plan = await mocked.service.planTask("Remember this with approval.", [tool]);

  assert.equal(plan.title, "Answer directly");
  assert.equal(mocked.attempts, 1);
  const request = capturedRequest as {
    input: string;
    system_instruction: string;
    response_mime_type: string;
    response_format: { type: string };
    generation_config: { max_output_tokens: number };
  };
  assert.ok(request.input.includes(`Registered tools: ${JSON.stringify([tool])}`));
  assert.match(request.input, /direct conversation, information retrieval, tool execution, or multi-step work/);
  assert.equal(request.response_mime_type, "application/json");
  assert.deepEqual(request.response_format, { type: "object" });
  assert.equal(request.generation_config.max_output_tokens, 2048);
});
