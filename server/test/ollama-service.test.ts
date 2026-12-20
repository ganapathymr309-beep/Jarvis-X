import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentEngine } from "../src/agent/engine.js";
import { InMemoryAgentTaskStore } from "../src/agent/store.js";
import { createAgentToolRegistry } from "../src/agent/tools.js";
import type { AgentAI, AgentPlan } from "../src/agent/types.js";
import { SpecializedAgentRegistry } from "../src/agent/specialized-agents.js";
import { OllamaService } from "../src/ollama-service.js";

type OllamaChatBody = {
  model: string;
  messages: Array<{ role: string; content: string }>;
  stream: boolean;
  format?: string;
  options?: { temperature?: number; num_predict?: number };
};

type CompactTool = {
  id: string;
  name: string;
  agent: string | null;
  description: string;
  input: string;
  approval: boolean;
  permissions: string[];
};

test("Ollama planner keeps every supported tool and its policy metadata in compact JSON", async () => {
  let requestBody: OllamaChatBody | undefined;
  const logs: Array<{ level: "info" | "warn"; args: unknown[] }> = [];
  const logger = {
    info: (...args: unknown[]) => { logs.push({ level: "info", args }); },
    warn: (...args: unknown[]) => { logs.push({ level: "warn", args }); }
  };
  const ollama = new OllamaService(
    "http://127.0.0.1:11434",
    "test-model",
    async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as OllamaChatBody;
      return ollamaResponse(JSON.stringify({
        title: "Answer directly",
        steps: [],
        response: "Ollama can run models locally."
      }), { done_reason: "stop", prompt_eval_count: 600, eval_count: 40 });
    },
    120_000,
    logger
  );
  const registry = createAgentToolRegistry(ollama);
  const agents = new SpecializedAgentRegistry(registry);
  const allTools = registry.describe().map((tool) => ({
    ...tool,
    agentId: agents.agentForTool(tool.id)
  }));
  const supportedTools = allTools.filter((tool) => tool.id !== "web_search" && tool.id !== "web_research");

  const plan = await ollama.planTask("Explain what Ollama is.", supportedTools);

  assert.equal(plan.title, "Answer directly");
  assert.equal(plan.steps.length, 0);
  assert.equal(plan.response, "Ollama can run models locally.");
  assert.equal(supportedTools.length, 17);
  assert.equal(requestBody?.model, "test-model");
  assert.equal(requestBody?.format, "json");
  assert.equal(requestBody?.stream, false);
  assert.deepEqual(requestBody?.options, { temperature: 0, num_predict: 2048 });

  const prompt = requestBody?.messages.find((message) => message.role === "user")?.content ?? "";
  const toolsLine = prompt.split("\n\n").find((line) => line.startsWith("Available tools (keys: "));
  assert.ok(toolsLine);
  const compactTools = JSON.parse(toolsLine.slice(toolsLine.lastIndexOf(": ") + 2)) as CompactTool[];
  assert.equal(compactTools.length, 17);
  assert.ok(JSON.stringify(compactTools).length < JSON.stringify(supportedTools).length);

  for (const source of supportedTools) {
    const compact = compactTools.find((tool) => tool.id === source.id);
    assert.ok(compact, `Missing supported tool ${source.id}`);
    assert.equal(compact.name, source.name);
    assert.equal(compact.agent, source.agentId);
    assert.equal(compact.description, source.description);
    assert.equal(compact.input, source.inputDescription);
    assert.equal(compact.approval, source.requiresApproval);
    assert.deepEqual(compact.permissions, source.permissionRequirements);
  }
  assert.equal(compactTools.find((tool) => tool.id === "memory_save")?.approval, true);
  assert.match(compactTools.find((tool) => tool.id === "calculate")?.input ?? "", /arithmetic expression from the user request or recorded tool results/);
  assert.match(requestBody?.messages[0]?.content ?? "", /assigned agents/);
  assert.match(requestBody?.messages[0]?.content ?? "", /approval and permission requirements/);
  assert.match(requestBody?.messages[0]?.content ?? "", /shape only, not default values/);
  assert.match(requestBody?.messages[0]?.content ?? "", /direct conversation, information retrieval, tool execution, or multi-step work/);
  assert.match(requestBody?.messages[0]?.content ?? "", /zero steps for greetings, introductions, explanations, general knowledge, and casual conversation/);

  assert.equal(logs.length, 1);
  assert.equal(logs[0]?.level, "info");
  const logMetadata = logs[0]?.args[1] as Record<string, unknown>;
  assert.equal(logMetadata.model, "test-model");
  assert.equal(logMetadata.requestBytes, Buffer.byteLength(JSON.stringify(requestBody) ?? ""));
  assert.equal(logMetadata.statusCode, 200);
  assert.equal(logMetadata.promptEvalTokens, 600);
  assert.equal(logMetadata.generatedTokens, 40);
  assert.equal(typeof logMetadata.durationMs, "number");
  assert.equal("messages" in logMetadata, false);
  assert.equal("prompt" in logMetadata, false);
});

test("Ollama task responses avoid raw tool output and handle failures naturally", async () => {
  let requestBody: OllamaChatBody | undefined;
  const ollama = new OllamaService("http://127.0.0.1:11434", "test-model", async (_input, init) => {
    requestBody = JSON.parse(String(init?.body)) as OllamaChatBody;
    return ollamaResponse("I couldn't retrieve current sources. I can try another search.");
  });

  const response = await ollama.generateTaskResponse("Find current news.", [{
    stepId: "search-step",
    title: "Search the web",
    toolId: "web_search",
    result: { status: "failed", message: "This tool did not produce a usable result." }
  }]);

  assert.match(response.reply, /couldn't retrieve current sources/i);
  assert.match(requestBody?.messages[0]?.content ?? "", /Never expose raw tool messages, empty arrays, JSON, API payloads, or debugging details/);
  assert.match(requestBody?.messages[1]?.content ?? "", /If a tool failed or returned nothing, explain the limitation naturally/);
});

test("Ollama planner rejects malformed plans and explicit output-limit truncation", async () => {
  const malformed = new OllamaService("http://127.0.0.1:11434", "test-model", async () =>
    ollamaResponse("{not-json"));
  await assert.rejects(
    malformed.planTask("Do something.", []),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "OLLAMA_PLAN_INVALID"
  );

  const truncated = new OllamaService("http://127.0.0.1:11434", "test-model", async () =>
    ollamaResponse('{"title":"Partial', { done_reason: "length" }));
  await assert.rejects(
    truncated.planTask("Prepare a detailed plan.", []),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "OLLAMA_PLAN_TRUNCATED"
  );
});

test("Ollama model inventory reports installed model names, sizes, and modification times", async () => {
  const ollama = new OllamaService("http://127.0.0.1:11434", "llama3.2:3b", async (input, init) => {
    assert.equal(String(input), "http://127.0.0.1:11434/api/tags");
    assert.equal(init?.method, "GET");
    return new Response(JSON.stringify({
      models: [{
        name: "llama3.2:3b",
        size: 2_000_000_000,
        modified_at: "2026-01-02T03:04:05Z",
        details: { family: "llama", parameter_size: "3.2B", quantization_level: "Q4_K_M" },
        capabilities: ["completion"]
      }]
    }), { status: 200 });
  });

  assert.deepEqual(await ollama.listModels(), [{
    name: "llama3.2:3b",
    sizeBytes: 2_000_000_000,
    modifiedAt: "2026-01-02T03:04:05Z",
    details: { family: "llama", parameterSize: "3.2B", quantizationLevel: "Q4_K_M" },
    capabilities: ["completion"]
  }]);
});

test("Ollama running-model inventory reports actual VRAM and expiration metadata", async () => {
  const ollama = new OllamaService("http://127.0.0.1:11434", "llama3.2:3b", async (input, init) => {
    assert.equal(String(input), "http://127.0.0.1:11434/api/ps");
    assert.equal(init?.method, "GET");
    return new Response(JSON.stringify({
      models: [{ name: "llama3.2:3b", size: 2_000_000_000, size_vram: 1_500_000_000, expires_at: "2026-01-02T04:04:05Z" }]
    }), { status: 200 });
  });

  assert.deepEqual(await ollama.listRunningModels(), [{
    name: "llama3.2:3b",
    sizeBytes: 2_000_000_000,
    loaded: true,
    sizeVramBytes: 1_500_000_000,
    expiresAt: "2026-01-02T04:04:05Z"
  }]);
});

test("Ollama model download requires an explicit success status from the local service", async () => {
  let requestBody: unknown;
  const ollama = new OllamaService("http://127.0.0.1:11434", "llama3.2:3b", async (_input, init) => {
    requestBody = JSON.parse(String(init?.body)) as unknown;
    return new Response([
      JSON.stringify({ status: "pulling manifest" }),
      JSON.stringify({ status: "success" })
    ].join("\n"), { status: 200 });
  });

  await ollama.pullModel("llama3.2:3b");
  assert.deepEqual(requestBody, { name: "llama3.2:3b", stream: true });

  const incomplete = new OllamaService("http://127.0.0.1:11434", "llama3.2:3b", async () =>
    new Response(JSON.stringify({ status: "pulling manifest" }), { status: 200 }));
  await assert.rejects(
    incomplete.pullModel("llama3.2:3b"),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "OLLAMA_PULL_FAILED"
  );
});

test("valid Ollama tool arguments pass existing validation while invalid arguments fail closed", async () => {
  const successful = await runOllamaAgentPlan({
    title: "Calculate a sum",
    steps: [{
      id: "sum",
      title: "Add one and two",
      agentId: "productivity",
      toolId: "calculate",
      input: { expression: "1 + 2" }
    }]
  });
  assert.equal(successful.status, "completed");
  assert.equal(successful.steps[0]?.status, "completed");
  assert.equal(successful.finalResponse, "The sum is 3.");

  const rejected = await runOllamaAgentPlan({
    title: "Invalid calculation",
    steps: [{
      id: "bad-sum",
      title: "Add values",
      agentId: "productivity",
      toolId: "calculate",
      input: { expression: 123 }
    }]
  });
  assert.equal(rejected.status, "failed");
  assert.match(rejected.error ?? "", /invalid input/i);
  assert.equal(rejected.steps.length, 0);
});

async function runOllamaAgentPlan(plan: AgentPlan) {
  let requests = 0;
  const ollama = new OllamaService("http://127.0.0.1:11434", "test-model", async (_input, init) => {
    requests += 1;
    const body = JSON.parse(String(init?.body)) as OllamaChatBody;
    return body.format === "json"
      ? ollamaResponse(JSON.stringify(plan))
      : ollamaResponse("The sum is 3.");
  });
  const ai: AgentAI = {
    planTask(request, tools, previousInteractionId, requestScope, provider, history) {
      return ollama.planTask(
        request,
        tools.filter((tool) => tool.id !== "web_search" && tool.id !== "web_research"),
        previousInteractionId,
        requestScope,
        provider,
        history
      );
    },
    generateTaskResponse(request, results, previousInteractionId, requestScope, provider, history) {
      return ollama.generateTaskResponse(request, results, previousInteractionId, requestScope, provider, history);
    },
    generateArtifactContent(request, results, requestScope, provider, history) {
      return ollama.generateArtifactContent(request, results, requestScope, provider, history);
    }
  };
  const engine = new AgentEngine(
    ai,
    createAgentToolRegistry(ai),
    new InMemoryAgentTaskStore()
  );
  const started = await engine.startTask("ollama-test-session", "Calculate one plus two.", undefined, undefined, "ollama");
  const task = await waitForTask(engine, started.id);
  assert.equal(requests, task.status === "completed" ? 2 : 1);
  return task;
}

async function waitForTask(engine: AgentEngine, taskId: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const task = await engine.getTask(taskId, "ollama-test-session");
    assert(task);
    if (task.status === "completed" || task.status === "failed") return task;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("Ollama agent task did not finish in time.");
}

function ollamaResponse(
  content: string,
  metadata: { done_reason?: string; prompt_eval_count?: number; eval_count?: number } = {}
) {
  return new Response(JSON.stringify({
    message: { content },
    ...metadata
  }), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}
