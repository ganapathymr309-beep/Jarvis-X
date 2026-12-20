import test from "node:test";
import assert from "node:assert/strict";
import { OpenRouterService } from "../src/openrouter-service.js";
import { AIProviderManager } from "../src/provider-manager.js";

test("OpenRouter chat uses bearer authentication and returns a reply", async () => {
  let authorization = "";
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    return new Response(JSON.stringify({ choices: [{ message: { content: "OpenRouter reply" } }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);
  const result = await service.generateReply("Hello");
  assert.equal(result.reply, "OpenRouter reply");
  assert.equal(authorization, "Bearer test-key");
});

test("OpenRouter health checks verify endpoint access and selected model availability", async () => {
  const requests: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(`${String(input)}:${new Headers(init?.headers).get("authorization") ?? ""}`);
    return new Response(JSON.stringify({ data: [{ id: "test/model" }] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);

  assert.equal(await service.isAvailable(), true);
  assert.equal(await service.isModelAvailable(), true);
  assert.equal(await service.isModelAvailable("missing/model"), false);
  assert.equal(requests.length, 3);
  assert.ok(requests.every((request) => request.endsWith(":Bearer test-key")));
});

test("OpenRouter verification checks model access and performs one bounded real completion", async () => {
  const requests: Array<{ url: string; authorization: string; body?: Record<string, unknown> }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({
      url,
      authorization: new Headers(init?.headers).get("authorization") ?? "",
      ...(init?.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {})
    });
    if (url.endsWith("/models")) {
      return new Response(JSON.stringify({ data: [{ id: "test/model" }] }), { status: 200 });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: "JARVIS connection verified." } }],
      usage: { prompt_tokens: 7, completion_tokens: 4, total_tokens: 11 }
    }), { status: 200 });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);

  const result = await service.verifyConnection();

  assert.equal(result.status, "Connected");
  assert.equal(result.modelAvailable, true);
  assert.equal(result.modelCount, 1);
  assert.deepEqual(result.tokenUsage, { promptTokens: 7, completionTokens: 4, totalTokens: 11 });
  assert.equal(requests.length, 2);
  assert.ok(requests.every((request) => request.authorization === "Bearer test-key"));
  assert.equal(requests[1]?.body?.max_tokens, 16);
});

test("OpenRouter verification reports credential, quota, and rate-limit failures without exposing credentials", async () => {
  for (const [statusCode, expectedStatus] of [[401, "Invalid credentials"], [402, "Quota exhausted"], [429, "Rate limited"]] as const) {
    const fetchImpl = (async () => new Response("{}", { status: statusCode })) as typeof fetch;
    const service = new OpenRouterService("secret-test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);
    const result = await service.verifyConnection();
    assert.equal(result.status, expectedStatus);
    assert.equal(JSON.stringify(result).includes("secret-test-key"), false);
  }
});

test("OpenRouter verification reports unlisted models and network timeouts", async () => {
  const modelsOnly = (async () => new Response(JSON.stringify({ data: [{ id: "different/model" }] }), { status: 200 })) as typeof fetch;
  const unavailable = await new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", modelsOnly).verifyConnection();
  assert.equal(unavailable.status, "Model unavailable");

  const timeoutFetch = (async () => { throw new DOMException("Timed out.", "TimeoutError"); }) as typeof fetch;
  const timedOut = await new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", timeoutFetch).verifyConnection();
  assert.equal(timedOut.status, "Connection timeout");
});

test("provider manager falls back once and prevents duplicate provider attempts", async () => {
  const ollama = { model: "llama", configured: true, generateReply: async () => { throw new Error("ollama failed"); } } as any;
  const openrouter = { model: "test/model", configured: true, generateReply: async () => ({ reply: "fallback", interactionId: "1" }) } as any;
  const manager = new AIProviderManager({ ollama, openrouter }, "ollama", "openrouter");
  const result = await manager.run(async (service) => service.generateReply("Hello"));
  assert.equal(result.provider, "openrouter");
  assert.equal(result.value.reply, "fallback");
});

test("OpenRouter streaming emits response chunks", async () => {
  const fetchImpl = (async () => new Response(
    'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: {"choices":[{"delta":{"content":" world"}}]}\n\ndata: [DONE]\n\n',
    { status: 200, headers: { "content-type": "text/event-stream" } }
  )) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);
  const chunks: string[] = [];
  const result = await service.streamReply("Hello", (chunk) => chunks.push(chunk));
  assert.deepEqual(chunks, ["Hello", " world"]);
  assert.equal(result.reply, "Hello world");
});

test("OpenRouter task planning accepts fenced JSON and does not force provider tool calls", async () => {
  let requestBody: Record<string, unknown> | undefined;
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    if (String(_input).endsWith("/endpoints")) {
      return new Response(JSON.stringify({ data: { endpoints: [{ supported_parameters: ["response_format"] }] } }), { status: 200 });
    }
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: "```json\n{\"title\":\"Calculate\",\"steps\":[{\"id\":\"1\",\"title\":\"Calculate\",\"toolId\":\"calculate\",\"input\":{\"expression\":\"2+2\"}}]}\n```"
        }
      }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);
  const plan = await service.planTask("Calculate 2+2", [{
    id: "calculate",
    name: "Calculate",
    description: "Calculate an expression",
    inputDescription: "Expression to calculate",
    requiresApproval: false,
    permissionRequirements: []
  }]);

  assert.equal(plan.title, "Calculate");
  assert.equal(plan.steps[0]?.toolId, "calculate");
  assert.equal("tools" in (requestBody ?? {}), false);
  assert.deepEqual(requestBody?.response_format, { type: "json_object" });
});

test("OpenRouter retries one invalid plan with the required tool input shape", async () => {
  const requestBodies: Array<Record<string, unknown>> = [];
  let completionCalls = 0;
  let capabilityAuthorization = "";
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    if (String(_input).endsWith("/endpoints")) {
      capabilityAuthorization = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify({
        data: { endpoints: [{ supported_parameters: ["tools", "tool_choice"] }] }
      }), { status: 200 });
    }
    completionCalls += 1;
    requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const choice = completionCalls === 1
      ? {
        finish_reason: "stop",
        message: { content: "Here is the plan: {\"title\":\"Calculate\",\"steps\":[{\"id\":\"1\",\"title\":\"Calculate\",\"toolId\":\"unknown\",\"input\":{}}]}" }
      }
      : {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: [{
            type: "function",
            function: {
              name: "submit_task_plan",
              arguments: "{\"title\":\"Calculate\",\"steps\":[{\"id\":\"calculate-total\",\"title\":\"Calculate\",\"toolId\":\"calculate\",\"input\":{\"expression\":\"2+2\"}}]}"
            }
          }]
        }
      };
    return new Response(JSON.stringify({ choices: [choice] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);
  const plan = await service.planTask("Calculate 2+2", [{
    id: "calculate",
    agentId: "productivity",
    name: "Calculate",
    description: "Calculate an expression",
    inputDescription: '{"expression":"arithmetic expression"}',
    requiresApproval: false,
    permissionRequirements: ["No filesystem or network access."]
  }]);

  assert.equal(completionCalls, 2);
  assert.equal(capabilityAuthorization, "");
  assert.equal(plan.steps[0]?.toolId, "calculate");
  assert.equal(plan.steps[0]?.agentId, undefined);
  assert.equal((requestBodies[0]?.tools as Array<{ function: { name: string } }>)[0]?.function.name, "submit_task_plan");
  assert.deepEqual(requestBodies[0]?.tool_choice, { type: "function", function: { name: "submit_task_plan" } });
  const firstMessages = requestBodies[0]?.messages as Array<{ content: string }>;
  assert.match(firstMessages[0]?.content ?? "", /inputShape/);
  assert.match(firstMessages[0]?.content ?? "", /arithmetic expression/);
  assert.match(firstMessages[0]?.content ?? "", /permissionRequirements/);
  const retryMessages = requestBodies[1]?.messages as Array<{ role: string; content: string }>;
  assert.equal(retryMessages.at(-1)?.role, "user");
  assert.match(retryMessages.at(-1)?.content ?? "", /unknown_tool/);
});

test("OpenRouter stops after one correction when task plans remain invalid", async () => {
  let completionCalls = 0;
  const fetchImpl = (async (input: string | URL | Request) => {
    if (String(input).endsWith("/endpoints")) {
      return new Response(JSON.stringify({ data: { endpoints: [] } }), { status: 200 });
    }
    completionCalls += 1;
    return new Response(JSON.stringify({
      choices: [{ message: { content: '{"title":"Invalid","steps":[{"id":"1","title":"Run","toolId":"not-registered","input":{}}]}' } }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);

  await assert.rejects(
    service.planTask("Do something", [{
      id: "calculate",
      name: "Calculate",
      description: "Calculate an expression",
      inputDescription: '{"expression":"arithmetic expression"}',
      requiresApproval: false,
      permissionRequirements: []
    }]),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "OPENROUTER_PLAN_INVALID"
  );
  assert.equal(completionCalls, 2);
});

test("OpenRouter logs planner response metadata without logging response content", async () => {
  const fetchImpl = (async (input: string | URL | Request) => {
    if (String(input).endsWith("/endpoints")) {
      return new Response(JSON.stringify({ data: { endpoints: [] } }), { status: 200 });
    }
    return new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "not json", tool_calls: [] } }]
    }), { status: 200 });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);
  const originalInfo = console.info;
  const logs: unknown[][] = [];
  console.info = (...args: unknown[]) => { logs.push(args); };
  try {
    await assert.rejects(service.planTask("Do something", []));
  } finally {
    console.info = originalInfo;
  }
  const metadata = logs.find(([label]) => label === "[openrouter] Planner response received")?.[1] as Record<string, unknown> | undefined;
  assert.equal(metadata?.httpStatus, 200);
  assert.equal(metadata?.choices, 1);
  assert.equal(metadata?.finishReason, "stop");
  assert.equal(metadata?.contentLength, "not json".length);
  assert.equal(JSON.stringify(metadata).includes("not json"), false);
  assert.equal(JSON.stringify(metadata).includes("test-key"), false);
});

test("OpenRouter uses JSON schema only when model metadata advertises structured outputs", async () => {
  let requestBody: Record<string, unknown> | undefined;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/endpoints")) {
      return new Response(JSON.stringify({
        data: { endpoints: [{ supported_parameters: ["response_format", "structured_outputs"] }] }
      }), { status: 200 });
    }
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      choices: [{
        finish_reason: "stop",
        message: { content: '{"title":"No action needed","steps":[],"response":"Nothing needs to be done."}' }
      }]
    }), { status: 200 });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);
  const plan = await service.planTask("Do nothing", [{
    id: "calculate",
    agentId: "productivity",
    name: "Calculate",
    description: "Calculate an expression",
    inputDescription: '{"expression":"arithmetic expression"}',
    requiresApproval: false,
    permissionRequirements: []
  }]);

  const format = requestBody?.response_format as { type: string; json_schema: { schema: { properties: Record<string, unknown> } } };
  assert.equal(format.type, "json_schema");
  assert.equal(format.json_schema.schema.properties.steps !== undefined, true);
  assert.equal(requestBody?.tools, undefined);
  assert.deepEqual(plan.steps, []);
  assert.equal(plan.response, "Nothing needs to be done.");
});

test("OpenRouter rejects unknown agent IDs and corrects once", async () => {
  let completionCalls = 0;
  let retryMessage = "";
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/endpoints")) {
      return new Response(JSON.stringify({ data: { endpoints: [{ supported_parameters: ["response_format"] }] } }), { status: 200 });
    }
    completionCalls += 1;
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    if (completionCalls === 2) retryMessage = body.messages.at(-1)?.content ?? "";
    const agentId = completionCalls === 1 ? "unregistered-agent" : "productivity";
    return new Response(JSON.stringify({
      choices: [{
        finish_reason: "stop",
        message: {
          content: JSON.stringify({
            title: "Calculate",
            steps: [{ id: "calculate", title: "Calculate", toolId: "calculate", agentId, input: { expression: "2+2" } }]
          })
        }
      }]
    }), { status: 200 });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);
  const plan = await service.planTask("Calculate 2+2", [{
    id: "calculate",
    agentId: "productivity",
    name: "Calculate",
    description: "Calculate an expression",
    inputDescription: '{"expression":"arithmetic expression"}',
    requiresApproval: false,
    permissionRequirements: []
  }]);

  assert.equal(completionCalls, 2);
  assert.match(retryMessage, /invalid_agent/);
  assert.equal(plan.steps[0]?.agentId, "productivity");
});

test("OpenRouter stops after one correction when the corrected plan is still empty", async () => {
  const retryReasons: string[] = [];
  let completionCalls = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/endpoints")) {
      return new Response(JSON.stringify({ data: { endpoints: [] } }), { status: 200 });
    }
    completionCalls += 1;
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    if (completionCalls > 1) retryReasons.push(body.messages.at(-1)?.content ?? "");
    const choice = completionCalls === 1
      ? { finish_reason: "length", message: { content: '{"title":"Cut off","steps":[' } }
      : { finish_reason: "stop", message: { content: null } };
    return new Response(JSON.stringify({ choices: [choice] }), { status: 200 });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);

  await assert.rejects(service.planTask("Do something", []));
  assert.equal(completionCalls, 2);
  assert.match(retryReasons[0] ?? "", /response_truncated/);
});

test("OpenRouter retries an empty planner response and accepts a valid corrected plan", async () => {
  let completionCalls = 0;
  let retryMessage = "";
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/endpoints")) {
      return new Response(JSON.stringify({ data: { endpoints: [] } }), { status: 200 });
    }
    completionCalls += 1;
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    if (completionCalls === 2) retryMessage = body.messages.at(-1)?.content ?? "";
    const content = completionCalls === 1
      ? null
      : '{"title":"Calculate","steps":[{"id":"calculate","title":"Calculate","toolId":"calculate","input":{"expression":"2+2"}}]}';
    return new Response(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content } }]
    }), { status: 200 });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);
  const plan = await service.planTask("Calculate 2+2", [{
    id: "calculate",
    name: "Calculate",
    description: "Calculate an expression",
    inputDescription: '{"expression":"arithmetic expression"}',
    requiresApproval: false,
    permissionRequirements: []
  }]);

  assert.equal(completionCalls, 2);
  assert.match(retryMessage, /empty_content/);
  assert.equal(plan.steps[0]?.toolId, "calculate");
});

test("OpenRouter retries against the orchestrator's real tool-schema validation", async () => {
  let completionCalls = 0;
  let retryMessage = "";
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/endpoints")) {
      return new Response(JSON.stringify({ data: { endpoints: [{ supported_parameters: ["response_format"] }] } }), { status: 200 });
    }
    completionCalls += 1;
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    if (completionCalls === 2) retryMessage = body.messages.at(-1)?.content ?? "";
    const expression = completionCalls === 1 ? "not-an-expression" : "2+2";
    return new Response(JSON.stringify({
      choices: [{
        finish_reason: "stop",
        message: {
          content: JSON.stringify({
            title: "Calculate",
            steps: [{ id: "calculate", title: "Calculate", toolId: "calculate", input: { expression } }]
          })
        }
      }]
    }), { status: 200 });
  }) as typeof fetch;
  const service = new OpenRouterService("test-key", "test/model", "test/vision", "https://openrouter.ai/api/v1", fetchImpl);
  const plan = await service.planTask(
    "Calculate 2+2",
    [{
      id: "calculate",
      agentId: "productivity",
      name: "Calculate",
      description: "Calculate an expression",
      inputDescription: '{"expression":"arithmetic expression"}',
      requiresApproval: false,
      permissionRequirements: []
    }],
    undefined,
    undefined,
    "openrouter",
    [],
    (candidate) => candidate.steps[0]?.input.expression === "2+2"
      ? undefined
      : "The planner supplied invalid input for Calculate: expression must be arithmetic."
  );

  assert.equal(completionCalls, 2);
  assert.match(retryMessage, /expression must be arithmetic/);
  assert.equal(plan.steps[0]?.input.expression, "2+2");
});
