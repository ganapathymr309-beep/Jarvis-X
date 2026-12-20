import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.js";
import { AgentEngine } from "../src/agent/engine.js";
import { InMemoryMemoryStore } from "../src/agent/memory-store.js";
import { InMemoryPersonalDataStore } from "../src/agent/personal-data-store.js";
import { InMemoryAgentTaskStore } from "../src/agent/store.js";
import { artifactDirectory, createAgentToolRegistry } from "../src/agent/tools.js";
import type { AgentAI, AgentPlan, ToolDescriptor } from "../src/agent/types.js";
import { OpenRouterService, AIProviderError, type AIProvider } from "../src/openrouter-service.js";
import { OllamaService } from "../src/ollama-service.js";
import { PersonalAccessStore } from "../src/personal-access-store.js";

class FixtureAgentAI implements AgentAI {
  async planTask(_request: string, _tools: ToolDescriptor[]): Promise<AgentPlan> {
    return {
      title: "Calculate estimate",
      steps: [{ id: "calculate-total", title: "Calculate the total", toolId: "calculate", input: { expression: "3 * 150" } }]
    };
  }

  async generateTaskResponse(_request: string, results: Array<{ result: unknown }>) {
    return { reply: `Completed using ${results.length} verified result.`, interactionId: "fixture-interaction" };
  }

  async generateArtifactContent() {
    return "Fixture artifact content.";
  }
}

type TestSavedMemory = {
  id: string;
  content: string;
  kind: "preference" | "project" | "conversation_summary" | "task_summary" | "context";
};

async function withServer(
  openrouterService: AIProvider,
  run: (baseUrl: string) => Promise<void>,
  agentEngine?: AgentEngine,
  personalDataStore?: InMemoryPersonalDataStore,
  memoryStore = new InMemoryMemoryStore(),
  ollamaService?: AIProvider,
  personalAccessStore = new PersonalAccessStore(":memory:")
) {
  const app = createApp(openrouterService, agentEngine, personalDataStore, memoryStore, ollamaService, personalAccessStore);
  const server = app.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");

  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.close();
    await once(server, "close");
    memoryStore.close();
    personalAccessStore.close();
  }
}

test("empty chat input is rejected before the OpenRouter service is called", async () => {
  let serviceCalled = false;
  const openrouterService: AIProvider = {
    model: "openrouter-4-hydrogen",
    configured: true,
    async generateReply() {
      serviceCalled = true;
      throw new Error("OpenRouter must not be called for invalid input");
    }
  };
  await withServer(openrouterService, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "test-session", message: "   " })
    });

    const payload = await response.json() as { error: { code: string } };

    assert.equal(response.status, 400);
    assert.equal(payload.error.code, "INVALID_CHAT_REQUEST");
    assert.equal(serviceCalled, false);
  });

});

test("file search does not bypass the configured personal-access lock", async () => {
  const accessStore = new PersonalAccessStore(":memory:");
  accessStore.setup("1234");
  await withServer(
    new OpenRouterService(undefined, "openrouter-4-hydrogen"),
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/files/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "report" })
      });
      const payload = await response.json() as { error: { code: string } };
      assert.equal(response.status, 423);
      assert.equal(payload.error.code, "PERSONAL_ACCESS_LOCKED");
    },
    undefined,
    undefined,
    undefined,
    undefined,
    accessStore
  );
});

test("missing OpenRouter configuration is reported as unavailable", async () => {
  await withServer(new OpenRouterService(undefined, "openrouter-4-hydrogen"), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "test-session", message: "Hello", provider: "openrouter" })
    });
    const payload = await response.json() as { error: { code: string } };

    assert.equal(response.status, 503);
    assert.equal(payload.error.code, "OPENROUTER_NOT_CONFIGURED");
  });
});

test("status endpoint reports provider connectivity, model availability, and session-scoped memory health", async () => {
  const ollamaService: AIProvider = {
    model: "llama3.2:3b",
    configured: true,
    async isAvailable() { return true; },
    async isModelAvailable(model = "llama3.2:3b") { return model === "llama3.2:3b"; },
    async generateReply() { return { reply: "Unused.", interactionId: "unused" }; }
  };
  const openrouterService: AIProvider = {
    model: "openrouter-4-hydrogen",
    configured: true,
    async isAvailable() { return true; },
    async isModelAvailable() { return false; },
    async generateReply() { return { reply: "Unused.", interactionId: "unused" }; }
  };

  await withServer(openrouterService, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/status?sessionId=status-session`);
    const status = await response.json() as {
      backend: string;
      providers: { ollama: { status: string }; openrouter: { status: string } };
      memory: { status: string; scope: string; savedCount: number };
      agents: Array<{ id: string }>;
    };

    assert.equal(response.status, 200);
    assert.equal(status.backend, "Connected");
    assert.equal(status.providers.ollama.status, "Connected");
    assert.equal(status.providers.openrouter.status, "Model unavailable");
    assert.equal(status.memory.status, "Connected");
    assert.equal(status.memory.scope, "Session-scoped persistent SQLite memory");
    assert.equal(status.memory.savedCount, 0);
    assert.deepEqual(status.agents.map((agent) => agent.id), ["research", "productivity", "document", "system", "memory"]);
  }, undefined, undefined, undefined, ollamaService);
});

test("Ollama model management lists installed models and rejects unconfirmed pulls", async () => {
  let pulledModel = "";
  const ollamaService: AIProvider = {
    model: "llama3.2:3b",
    configured: true,
    async listModels() {
      return [{ name: "llama3.2:3b", sizeBytes: 2_000_000_000 }];
    },
    async pullModel(model) {
      pulledModel = model;
    },
    async generateReply() { return { reply: "Unused.", interactionId: "unused" }; }
  };
  await withServer(new OpenRouterService(undefined, "openrouter-4-hydrogen"), async (baseUrl) => {
    const inventoryResponse = await fetch(`${baseUrl}/api/ollama/models`);
    const inventory = await inventoryResponse.json() as {
      status: string;
      activeModel: string;
      activeModelAvailable: boolean;
      models: Array<{ name: string; sizeBytes: number; loaded: boolean }>;
    };
    assert.equal(inventoryResponse.status, 200);
    assert.equal(inventory.status, "Connected");
    assert.equal(inventory.activeModel, "llama3.2:3b");
    assert.equal(inventory.activeModelAvailable, true);
    assert.deepEqual(inventory.models, [{ name: "llama3.2:3b", sizeBytes: 2_000_000_000, loaded: false }]);

    const invalidPull = await fetch(`${baseUrl}/api/ollama/models/pull`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "../llama3.2:3b" })
    });
    assert.equal(invalidPull.status, 400);
    assert.equal(pulledModel, "");

    const pullResponse = await fetch(`${baseUrl}/api/ollama/models/pull`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "llama3.2:3b" })
    });
    assert.equal(pullResponse.status, 400);
    assert.equal(pulledModel, "");
  }, undefined, undefined, undefined, ollamaService);
});

test("model benchmark jobs report genuine results and release models loaded for testing", async () => {
  let loaded = false;
  let loadCalls = 0;
  let unloadCalls = 0;
  let testCalls = 0;
  const model = "benchmark-fixture:latest";
  const ollamaService: AIProvider = {
    model,
    configured: true,
    async listModels() { return [{ name: model, sizeBytes: 1_000_000, capabilities: ["completion"] }]; },
    async listRunningModels() { return loaded ? [{ name: model, sizeBytes: 1_000_000, loaded: true }] : []; },
    async loadModel() { loadCalls += 1; loaded = true; },
    async unloadModel() { unloadCalls += 1; loaded = false; },
    async benchmarkModel(onProgress) {
      testCalls += 1;
      onProgress?.(9, 9);
      return {
        model,
        tests: Array.from({ length: 9 }, (_, index) => ({ id: `test-${index}`, passed: true, latencyMs: 12 })),
        completed: 9,
        total: 9,
        consistency: true
      };
    },
    async generateReply() { return { reply: "Unused.", interactionId: "unused" }; }
  };
  await withServer(new OpenRouterService(undefined, "openrouter-4-hydrogen"), async (baseUrl) => {
    const startResponse = await fetch(`${baseUrl}/api/ollama/models/${encodeURIComponent(model)}/benchmark`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmed: true })
    });
    const start = await startResponse.json() as { jobId: string; status: string };
    assert.equal(startResponse.status, 202);
    assert.equal(start.status, "running");

    let status: Response;
    let job: { jobId: string; status: string; result?: { completed?: number; tests?: unknown[] } };
    const deadline = Date.now() + 10_000;
    do {
      await new Promise((resolve) => setTimeout(resolve, 25));
      status = await fetch(`${baseUrl}/api/ollama/benchmarks/${start.jobId}`);
      job = await status.json() as typeof job;
    } while (job.status === "running" && Date.now() < deadline);

    assert.equal(status.status, 200);
    assert.equal(job.jobId, start.jobId);
    assert.equal(job.status, "completed");
    assert.equal(job.result?.completed, 9);
    assert.equal(job.result?.tests?.length, 9);
    assert.equal(testCalls, 1);
    assert.equal(loadCalls, 1);
    assert.equal(unloadCalls, 1);
    assert.equal(loaded, false);
  }, undefined, undefined, undefined, ollamaService);
});

test("status endpoint degrades memory health when a SQLite retrieval check fails", async () => {
  const memoryStore = new InMemoryMemoryStore();
  memoryStore.list = async () => { throw new Error("SQLite read failed."); };
  const ollamaService: AIProvider = {
    model: "llama3.2:3b",
    configured: true,
    async isAvailable() { return true; },
    async isModelAvailable() { return true; },
    async generateReply() { return { reply: "Unused.", interactionId: "unused" }; }
  };
  const openrouterService: AIProvider = {
    model: "openrouter-4-hydrogen",
    configured: false,
    async generateReply() { return { reply: "Unused.", interactionId: "unused" }; }
  };

  await withServer(openrouterService, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/status?sessionId=status-session`, { headers: { "Connection": "close" } });
    const status = await response.json() as { memory: { status: string; connected: boolean; error: string } };

    assert.equal(response.status, 200);
    assert.equal(status.memory.status, "Degraded");
    assert.equal(status.memory.connected, false);
    assert.equal(status.memory.error, "SQLite read failed.");
  }, undefined, undefined, memoryStore, ollamaService);
});

test("OpenRouter rate limits are returned as an explicit retryable API error", async () => {
  const openrouterService: AIProvider = {
    model: "openrouter-4-hydrogen",
    configured: true,
    async generateReply() {
      throw new AIProviderError(
        "OPENROUTER_RATE_LIMITED",
        "OpenRouter is rate limiting requests. Please wait a moment and try again.",
        429
      );
    }
  };
  await withServer(openrouterService, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "test-session", message: "Hello", provider: "openrouter" })
    });
    const payload = await response.json() as { error: { code: string } };

    assert.equal(response.status, 429);
    assert.equal(payload.error.code, "OPENROUTER_RATE_LIMITED");
  });
});

test("Ollama is the default and remains usable when OpenRouter quota is exhausted without provider fallback", async () => {
  let openrouterCalls = 0;
  let ollamaCalls = 0;
  let receivedOllamaMessages: Array<{ role: string; content: string }> = [];
  const openrouterService: AIProvider = {
    model: "openrouter-4-hydrogen",
    configured: true,
    async generateReply() {
      openrouterCalls += 1;
      throw new AIProviderError("OPENROUTER_RATE_LIMITED", "OpenRouter quota exhausted.", 429);
    }
  };
  const ollamaService = new OllamaService("http://127.0.0.1:11434", "mock-ollama", async (input, init) => {
    if (String(input).endsWith("/api/tags")) {
      return new Response(JSON.stringify({ models: [{ name: "mock-ollama", size: 2_000_000_000 }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    ollamaCalls += 1;
    const body = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ role: string; content: string }> };
    receivedOllamaMessages = body.messages;
    assert.equal(body.model, "mock-ollama");
    return new Response(JSON.stringify({ message: { content: `Local response to ${body.messages.at(-1)?.content}` } }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  });
  ollamaService.isAvailable = async () => true;

  await withServer(openrouterService, async (baseUrl) => {
    const localResponse = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "provider-session",
        message: "Hello",
        conversationHistory: [{ role: "user", content: "Remember that I like concise answers." }]
      })
    });
    const localPayload = await localResponse.json() as { provider: string; reply: string };
    assert.equal(localResponse.status, 200);
    assert.equal(localPayload.provider, "ollama");
    assert.match(localPayload.reply, /Local response/);
    assert.equal(openrouterCalls, 0);
    assert.ok(receivedOllamaMessages.some((message) => message.content.includes("concise answers")));

    const explicitOpenRouterResponse = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "provider-session", message: "Use OpenRouter", provider: "openrouter" })
    });
    assert.equal(explicitOpenRouterResponse.status, 429);
    assert.equal(openrouterCalls, 1);
    assert.equal(ollamaCalls, 1);
  }, undefined, undefined, undefined, ollamaService);
});

test("explicit OpenRouter selection routes to OpenRouter", async () => {
  let openrouterCalls = 0;
  let ollamaCalls = 0;
  const openrouterService: AIProvider = {
    model: "openrouter-4-hydrogen",
    configured: true,
    async generateReply() {
      openrouterCalls += 1;
      return { reply: "OpenRouter response", interactionId: "openrouter-interaction" };
    }
  };
  const ollamaService: AIProvider = {
    model: "llama3.2:3b",
    configured: true,
    async generateReply() {
      ollamaCalls += 1;
      return { reply: "Ollama response", interactionId: "ollama-interaction" };
    }
  };

  await withServer(openrouterService, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "provider-session", message: "Use OpenRouter", provider: "openrouter" })
    });
    const payload = await response.json() as { provider: string; reply: string };

    if (response.status !== 200) console.log("explicit-openrouter-response", response.status, payload);
    assert.equal(response.status, 200);
    assert.equal(payload.provider, "openrouter");
    assert.equal(payload.reply, "OpenRouter response");
    assert.equal(openrouterCalls, 1);
    assert.equal(ollamaCalls, 0);
  }, undefined, undefined, undefined, ollamaService);
});

test("Ollama connection failures do not trigger OpenRouter requests", async () => {
  let openrouterCalls = 0;
  const openrouterService: AIProvider = {
    model: "openrouter-4-hydrogen",
    configured: true,
    async generateReply() {
      openrouterCalls += 1;
      return { reply: "Unexpected OpenRouter response", interactionId: "openrouter-interaction" };
    }
  };
  const ollamaService = new OllamaService("http://localhost:11434", "llama3.2:3b", async () => {
    throw new TypeError("fetch failed");
  });

  await withServer(openrouterService, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "provider-session", message: "Hello", provider: "ollama" })
    });
    const payload = await response.json() as { error: { code: string } };

    if (response.status !== 503) console.log("ollama-failure-response", response.status, payload);
    assert.equal(response.status, 503);
    assert.equal(payload.error.code, "OLLAMA_UNAVAILABLE");
    assert.equal(openrouterCalls, 0);
  }, undefined, undefined, undefined, ollamaService);
});

test("agent task API returns persisted execution state and scopes task lists to the session", async () => {
  const ai = new FixtureAgentAI();
  const engine = new AgentEngine(ai, createAgentToolRegistry(ai), new InMemoryAgentTaskStore());
  const personalDataStore = new InMemoryPersonalDataStore();
  await personalDataStore.createTask("first-session", "Prepare launch notes", undefined, new Date().toISOString());
  await personalDataStore.createReminder(
    "first-session",
    "Check the report",
    undefined,
    new Date(Date.now() + 60_000).toISOString(),
    new Date().toISOString()
  );
  await withServer(new OpenRouterService(undefined, "openrouter-4-hydrogen", "openrouter-4-hydrogen", { databasePath: ":memory:" }), async (baseUrl) => {
    const startedResponse = await fetch(`${baseUrl}/api/agent/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "first-session", message: "Estimate three projects at $150 each." })
    });
    const started = await startedResponse.json() as { task: { id: string; status: string } };
    assert.equal(startedResponse.status, 202);
    assert.equal(started.task.status, "planning");

    let task: { status: string } | undefined;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const taskResponse = await fetch(`${baseUrl}/api/agent/tasks/${started.task.id}?sessionId=first-session`);
      const payload = await taskResponse.json() as { task: { status: string } };
      task = payload.task;
      if (task.status === "completed" || task.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(task?.status, "completed");

    const ownTasksResponse = await fetch(`${baseUrl}/api/agent/tasks?sessionId=first-session`);
    const ownTasks = await ownTasksResponse.json() as { tasks: Array<{ id: string }> };
    const otherTasksResponse = await fetch(`${baseUrl}/api/agent/tasks?sessionId=other-session`);
    const otherTasks = await otherTasksResponse.json() as { tasks: Array<{ id: string }> };
    assert.equal(ownTasks.tasks.length, 1);
    assert.equal(ownTasks.tasks[0].id, started.task.id);
    assert.equal(otherTasks.tasks.length, 0);
    const statusResponse = await fetch(`${baseUrl}/api/status?sessionId=first-session`);
    const status = await statusResponse.json() as {
      defaultProvider: string;
      providers: { ollama: { model: string }; openrouter: { model: string } };
      openrouter: {
        usage: {
          requestsPerDay: number;
          remainingRequestsToday: number;
          limits: { requestsPerMinute: number; requestsPerDay: number; tokensPerMinute: number };
        };
      };
      agents: Array<{ id: string; completedCount: number }>;
      managedTasks: Array<{ title: string; priority: string }>;
      reminders: Array<{ title: string; state: string }>;
      memories: Array<unknown>;
    };
    assert.equal(status.defaultProvider, "ollama");
    assert.equal(status.providers.ollama.model, "llama3.2:3b");
    assert.equal(status.openrouter.model, "openrouter-4-hydrogen");
    assert.equal(status.managedTasks[0].title, "Prepare launch notes");
    assert.equal(status.managedTasks[0].priority, "normal");
    assert.equal(status.reminders[0].title, "Check the report");
    assert.equal(status.reminders[0].state, "scheduled");
    assert.deepEqual(status.agents.map((agent) => agent.id), ["research", "productivity", "document", "system", "memory"]);
    assert.equal(status.agents.find((agent) => agent.id === "productivity")?.completedCount, 1);
    assert.equal(status.memories.length, 0);
  }, engine, personalDataStore);
});

  test("agent task request IDs make accepted submissions idempotent", async () => {
    let planCalls = 0;
    const ai: AgentAI = {
      async planTask() {
        planCalls += 1;
        return {
          title: "Question",
          steps: [],
          response: "A mocked answer.",
          interactionId: "request-id-interaction"
        };
      },
      async generateTaskResponse() {
        return { reply: "A direct answer about idempotency.", interactionId: "direct-interaction" };
      },
      async generateArtifactContent() {
        return "Unused fixture.";
      }
    };
    const engine = new AgentEngine(ai, createAgentToolRegistry(ai), new InMemoryAgentTaskStore());
    const requestId = randomUUID();

    await withServer(new OpenRouterService(undefined, "openrouter-4-hydrogen"), async (baseUrl) => {
      const submit = (message: string) => fetch(`${baseUrl}/api/agent/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "idempotency-session", message, requestId })
      });
      const firstResponse = await submit("Explain idempotency.");
      const first = await firstResponse.json() as { task: { id: string } };
      const duplicateResponse = await submit("Explain idempotency.");
      const duplicate = await duplicateResponse.json() as { task: { id: string } };

      assert.equal(firstResponse.status, 202);
      assert.equal(duplicateResponse.status, 202);
      assert.equal(duplicate.task.id, first.task.id);

      let taskStatus = "";
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const response = await fetch(`${baseUrl}/api/agent/tasks/${first.task.id}?sessionId=idempotency-session`);
        const payload = await response.json() as { task: { status: string } };
        taskStatus = payload.task.status;
        if (taskStatus === "completed" || taskStatus === "failed") break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(taskStatus, "completed");

      const replayResponse = await submit("Explain idempotency.");
      const replay = await replayResponse.json() as { task: { id: string } };
      assert.equal(replay.task.id, first.task.id);
      assert.equal(planCalls, 0);

      const conflictingResponse = await submit("A different message.");
      assert.equal(conflictingResponse.status, 409);
    }, engine);
  });

  test("a greeting submitted through the agent API produces one mocked OpenRouter generation", async () => {
    let generationCalls = 0;
    const service = new OpenRouterService("mock-key", "openrouter/test", "openrouter/test", "https://openrouter.ai/api/v1", (async (_input, init) => {
      generationCalls += 1;
      JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: "Hello! I'm JARVIS." } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }) as typeof fetch);
    const engine = new AgentEngine(service, createAgentToolRegistry(service), new InMemoryAgentTaskStore());

    await withServer(service, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/agent/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: "greeting-api-session",
          message: "Hello",
          provider: "openrouter",
          requestId: randomUUID()
        })
      });
      const payload = await response.json() as { task: { id: string; status: string } };
      assert.equal(response.status, 202);

      let task: { status: string; finalResponse?: string; steps: unknown[] } | undefined;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const taskResponse = await fetch(
          `${baseUrl}/api/agent/tasks/${payload.task.id}?sessionId=greeting-api-session`
        );
        const taskPayload = await taskResponse.json() as { task: typeof task };
        task = taskPayload.task;
        if (task?.status === "completed" || task?.status === "failed") break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      assert.equal(task?.status, "completed");
      assert.equal(task?.finalResponse, "Hello! I'm JARVIS.");
      assert.equal(task?.steps.length, 0);
      assert.equal(generationCalls, 1);
    }, engine);
  });

test("agent approval API accepts its session ID and executes a reviewed document only for that session", async () => {
  const outputDirectory = resolve(process.cwd(), "data", `api-approval-test-${randomUUID()}`);
  const ai: AgentAI = {
    async planTask() {
      return {
        title: "Create an approved note",
        steps: [{ id: "create-note", title: "Create the note", toolId: "create_document", input: { title: "Approval route test" } }]
      };
    },
    async generateTaskResponse() {
      return { reply: "The approved note was created.", interactionId: "approval-fixture" };
    },
    async generateArtifactContent() {
      return "# Approval route test\n\nVerified fixture content.";
    }
  };
  const engine = new AgentEngine(
    ai,
    createAgentToolRegistry(ai, { artifactDirectory: outputDirectory }),
    new InMemoryAgentTaskStore()
  );

  try {
    await withServer(new OpenRouterService(undefined, "openrouter-4-hydrogen"), async (baseUrl) => {
      const startResponse = await fetch(`${baseUrl}/api/agent/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "approval-session", message: "Create an approved note." })
      });
      const started = await startResponse.json() as { task: { id: string } };
      assert.equal(startResponse.status, 202);

      let waitingTask: { status: string; steps: Array<{ id: string; status: string }> } | undefined;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const response = await fetch(`${baseUrl}/api/agent/tasks/${started.task.id}?sessionId=approval-session`);
        const payload = await response.json() as { task: typeof waitingTask };
        waitingTask = payload.task;
        if (waitingTask?.status === "waiting_for_approval" || waitingTask?.status === "failed") break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(waitingTask?.status, "waiting_for_approval");

      const approvalPath = `${baseUrl}/api/agent/tasks/${started.task.id}/approval/create-note`;
      const rejectedSession = await fetch(approvalPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "another-session", action: "approve" })
      });
      assert.equal(rejectedSession.status, 404);

      const approvalResponse = await fetch(approvalPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "approval-session", action: "approve" })
      });
      assert.equal(approvalResponse.status, 200);

      let completedTask: { status: string; steps: Array<{ status: string; result?: { artifactId?: string } }> } | undefined;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const response = await fetch(`${baseUrl}/api/agent/tasks/${started.task.id}?sessionId=approval-session`);
        const payload = await response.json() as { task: typeof completedTask };
        completedTask = payload.task;
        if (completedTask?.status === "completed" || completedTask?.status === "failed") break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(completedTask?.status, "completed");
      const artifactId = completedTask?.steps[0]?.result?.artifactId;
      assert.equal(typeof artifactId, "string");
      assert.match(artifactId ?? "", /\.md$/);
      assert.match(await readFile(resolve(outputDirectory, artifactId ?? ""), "utf8"), /Verified fixture content/);
    }, engine);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
});

test("mission control API validates actions and cancels an approval-pending task only within its session", async () => {
  const outputDirectory = resolve(process.cwd(), "data", `api-control-test-${randomUUID()}`);
  const ai: AgentAI = {
    async planTask() {
      return {
        title: "Create a controlled note",
        steps: [{ id: "create-note", title: "Create the note", toolId: "create_document", input: { title: "Control route test" } }]
      };
    },
    async generateTaskResponse() {
      return { reply: "The controlled note was created.", interactionId: "control-fixture" };
    },
    async generateArtifactContent() {
      return "# Control route test\n\nFixture content.";
    }
  };
  const engine = new AgentEngine(
    ai,
    createAgentToolRegistry(ai, { artifactDirectory: outputDirectory }),
    new InMemoryAgentTaskStore()
  );

  try {
    await withServer(new OpenRouterService(undefined, "openrouter-4-hydrogen"), async (baseUrl) => {
      const startResponse = await fetch(`${baseUrl}/api/agent/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "control-session", message: "Create a controlled note." })
      });
      const started = await startResponse.json() as { task: { id: string } };
      assert.equal(startResponse.status, 202);

      let waiting = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const response = await fetch(`${baseUrl}/api/agent/tasks/${started.task.id}?sessionId=control-session`);
        const payload = await response.json() as { task: { status: string } };
        if (payload.task.status === "waiting_for_approval") {
          waiting = true;
          break;
        }
        assert.notEqual(payload.task.status, "failed");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(waiting, true);

      const controlUrl = `${baseUrl}/api/agent/tasks/${started.task.id}/control`;
      const wrongSession = await fetch(controlUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "other-session", action: "cancel" })
      });
      assert.equal(wrongSession.status, 404);

      const invalidAction = await fetch(controlUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "control-session", action: "stop" })
      });
      assert.equal(invalidAction.status, 400);

      const cancelResponse = await fetch(controlUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "control-session", action: "cancel" })
      });
      const cancelled = await cancelResponse.json() as {
        task: { status: string; steps: Array<{ status: string; approval?: unknown }> };
      };
      assert.equal(cancelResponse.status, 200);
      assert.equal(cancelled.task.status, "cancelled");
      assert.equal(cancelled.task.steps[0].status, "skipped");
      assert.equal(cancelled.task.steps[0].approval, undefined);
    }, engine);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
});

test("PDF artifacts support inline preview and explicit download", async () => {
  const artifactId = `${randomUUID()}.pdf`;
  const artifactPath = resolve(artifactDirectory, artifactId);
  const bytes = Buffer.from("%PDF-1.4\n%%EOF\n", "ascii");
  await mkdir(artifactDirectory, { recursive: true });

  try {
    await writeFile(artifactPath, bytes, { flag: "wx" });
    await withServer(new OpenRouterService(undefined, "openrouter-4-hydrogen"), async (baseUrl) => {
      const preview = await fetch(`${baseUrl}/api/agent/artifacts/${artifactId}?preview=true`);
      assert.equal(preview.status, 200);
      assert.match(preview.headers.get("content-disposition") ?? "", /^inline;/);
      assert.deepEqual(Buffer.from(await preview.arrayBuffer()), bytes);

      const download = await fetch(`${baseUrl}/api/agent/artifacts/${artifactId}`);
      assert.equal(download.status, 200);
      assert.match(download.headers.get("content-disposition") ?? "", /^attachment;/);
    });
  } finally {
    await rm(artifactPath, { force: true });
  }
});

test("vision API sends a validated real PNG upload to the configured provider without storing it", async () => {
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64"
  );
  let receivedImage: Buffer | undefined;
  let receivedMimeType = "";
  let receivedQuestion = "";
  const provider: AIProvider = {
    model: "openrouter-4-hydrogen",
    visionModel: "openrouter-4-hydrogen",
    configured: true,
    async generateReply() {
      return { reply: "unused", interactionId: "unused" };
    },
    async analyzeImage(bytes, mimeType, question) {
      receivedImage = Buffer.from(bytes);
      receivedMimeType = mimeType;
      receivedQuestion = question;
      return { analysis: "Visible image analysis from the provider.", model: "openrouter-4-hydrogen" };
    }
  };

  await withServer(provider, async (baseUrl) => {
    const query = new URLSearchParams({ sessionId: "vision-session", question: "Describe the uploaded image.", provider: "openrouter" });
    const response = await fetch(`${baseUrl}/api/vision/analyze?${query}`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: image
    });
    const payload = await response.json() as { analysis: string; model: string };
    assert.equal(response.status, 200);
    assert.equal(payload.analysis, "Visible image analysis from the provider.");
    assert.equal(payload.model, "openrouter-4-hydrogen");
    assert.deepEqual(receivedImage, image);
    assert.equal(receivedMimeType, "image/png");
    assert.equal(receivedQuestion, "Describe the uploaded image.");

    const mismatch = await fetch(`${baseUrl}/api/vision/analyze?${query}`, {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: image
    });
    assert.equal(mismatch.status, 415);

    const empty = await fetch(`${baseUrl}/api/vision/analyze?${query}`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: Buffer.alloc(0)
    });
    assert.equal(empty.status, 400);

    const status = await fetch(`${baseUrl}/api/status?sessionId=vision-session`);
    const statusPayload = await status.json() as { memories: unknown[] };
    assert.deepEqual(statusPayload.memories, []);
  });
});

test("vision API reports missing OpenRouter configuration instead of fabricating analysis", async () => {
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64"
  );
  await withServer(new OpenRouterService(undefined, "openrouter-4-hydrogen"), async (baseUrl) => {
    const query = new URLSearchParams({ sessionId: "vision-session", question: "Describe this.", provider: "openrouter" });
    const response = await fetch(`${baseUrl}/api/vision/analyze?${query}`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: image
    });
    const payload = await response.json() as { error: { code: string } };
    assert.equal(response.status, 503);
    assert.equal(payload.error.code, "OPENROUTER_NOT_CONFIGURED");
  });
});

test("memory API requires consent, scopes CRUD/search to the session, and rejects credential-like content", async () => {
  const store = new InMemoryMemoryStore();
  await withServer(new OpenRouterService(undefined, "openrouter-4-hydrogen"), async (baseUrl) => {
    const createUrl = `${baseUrl}/api/memories`;
    const createMemory = (body: Record<string, unknown>) => fetch(createUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });

    const noConsent = await createMemory({
      sessionId: "memory-session",
      content: "The project is AgroRover AI.",
      kind: "project"
    });
    assert.equal(noConsent.status, 400);

    const sensitive = await createMemory({
      sessionId: "memory-session",
      content: "The api key=unsafe-token-value",
      kind: "context",
      consent: true
    });
    assert.equal(sensitive.status, 400);

    const createdResponse = await createMemory({
      sessionId: "memory-session",
      content: "My project is AgroRover AI, focused on crop monitoring.",
      tags: ["agriculture", "project"],
      kind: "project",
      consent: true
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json() as { memory: TestSavedMemory };
    assert.equal(created.memory.kind, "project");

    const searchQuery = new URLSearchParams({ sessionId: "memory-session", query: "AgroRover crop" });
    const searchResponse = await fetch(`${baseUrl}/api/memories/search?${searchQuery}`);
    const searchPayload = await searchResponse.json() as { memories: TestSavedMemory[] };
    assert.equal(searchPayload.memories.length, 1);
    assert.equal(searchPayload.memories[0].id, created.memory.id);

    const otherSessionQuery = new URLSearchParams({ sessionId: "other-session", query: "AgroRover" });
    const otherSession = await fetch(`${baseUrl}/api/memories/search?${otherSessionQuery}`);
    assert.equal((await otherSession.json() as { memories: unknown[] }).memories.length, 0);

    const updateResponse = await fetch(`${baseUrl}/api/memories/${created.memory.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "memory-session",
        content: "AgroRover AI builds autonomous crop-monitoring rovers.",
        tags: ["project", "robotics"],
        kind: "project",
        consent: true
      })
    });
    assert.equal(updateResponse.status, 200);
    assert.match((await updateResponse.json() as { memory: TestSavedMemory }).memory.content, /autonomous/);

    const wrongSessionDelete = await fetch(`${baseUrl}/api/memories/${created.memory.id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "other-session", consent: true })
    });
    assert.equal(wrongSessionDelete.status, 404);

    const deleteResponse = await fetch(`${baseUrl}/api/memories/${created.memory.id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "memory-session", consent: true })
    });
    assert.equal(deleteResponse.status, 204);
    assert.equal((await store.list("memory-session")).length, 0);
  }, undefined, undefined, store);
});
