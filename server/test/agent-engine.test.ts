import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { AgentEngine, isDirectConversation, parseApplicationOpenRequest, parseDesktopCommandRequest } from "../src/agent/engine.js";
import { FileMemoryStore, InMemoryMemoryStore } from "../src/agent/memory-store.js";
import { FilePersonalDataStore, InMemoryPersonalDataStore } from "../src/agent/personal-data-store.js";
import { FileAgentTaskStore, InMemoryAgentTaskStore } from "../src/agent/store.js";
import { createAgentToolRegistry, createToolContext } from "../src/agent/tools.js";
import { SpecializedAgentRegistry } from "../src/agent/specialized-agents.js";
import type { AgentAI, AgentPlan, AgentTask, ToolDescriptor } from "../src/agent/types.js";
import { OpenRouterService } from "../src/openrouter-service.js";
import { AIProviderError } from "../src/ai-provider.js";
import { OllamaService } from "../src/ollama-service.js";

test("desktop application requests are parsed and unknown applications remain identifiable", () => {
  assert.equal(parseApplicationOpenRequest("Open Spotify")?.applicationId, "spotify");
  assert.equal(parseApplicationOpenRequest("Please can you launch Google Chrome")?.applicationId, "chrome");
  assert.equal(parseApplicationOpenRequest("open command prompt")?.applicationId, "command_prompt");
  assert.deepEqual(parseApplicationOpenRequest("open unknown app"), {
    applicationId: undefined,
    requestedName: "unknown app"
  });

  test("personal task setup requests route to clarification instead of planning", () => {
    assert.equal(isDirectConversation("Help me create a personal task. Ask for the details you need."), true);
    assert.equal(isDirectConversation("Create a personal task"), true);
    assert.equal(isDirectConversation("Create a task for buying groceries"), false);
  });
  assert.equal(parseDesktopCommandRequest("close notepad")?.kind, "close_application");
  assert.deepEqual(parseDesktopCommandRequest("open YouTube in Chrome"), {
    kind: "open_website",
    url: "https://youtube.com",
    browserId: "chrome"
  });
});

class FixturePlanner implements AgentAI {
  constructor(private readonly plan: AgentPlan) {}

  async planTask(_request: string, _tools: ToolDescriptor[]) {
    return this.plan;
  }

  async generateTaskResponse(_request: string, results: Array<{ result: unknown }>) {
    return { reply: `Verified ${results.length} tool result(s).`, interactionId: "test-interaction" };
  }

  async generateArtifactContent(_request: string, results: Array<{ title: string; result: unknown }>) {
    return `## Actual tool results\n\n${results.map((item) => `${item.title}: ${JSON.stringify(item.result)}`).join("\n\n")}`;
  }
}

test("agent network health is independent of the latest task failure", async () => {
  const planner: AgentAI = {
    async planTask() {
      throw new Error("OpenRouter returned an invalid task plan.");
    },
    async generateTaskResponse() {
      return { reply: "Unused.", interactionId: "unused" };
    },
    async generateArtifactContent() {
      return "Unused.";
    }
  };
  const tools = createAgentToolRegistry(planner);
  const registry = new SpecializedAgentRegistry(tools, [], async () => ({ healthy: true }));
  const engine = new AgentEngine(planner, tools, new InMemoryAgentTaskStore(), undefined, undefined, registry);
  const started = await engine.startTask("health-session", "Plan a task.", undefined, undefined, "openrouter");
  await waitForTask(engine, started.id, "failed", "health-session");

  const status = await engine.status("health-session");

  assert.equal(status.agent, "Connected");
  assert.deepEqual(status.agents.map((agent) => agent.id), ["research", "productivity", "document", "system", "memory"]);
  assert.ok(status.agents.every((agent) => agent.initializationStatus === "INITIALIZED" && agent.connectionStatus === "CONNECTED"));
});

const wikipediaFetcher: typeof fetch = async () => new Response(JSON.stringify({
  query: {
    search: [
      { title: "Artificial intelligence", snippet: "A field of computer science." },
      { title: "Machine learning", snippet: "A field of study in artificial intelligence." }
    ]
  }
}), { status: 200, headers: { "Content-Type": "application/json" } });

const fixtureResearch = {
  query: "AI agriculture projects",
  researchedAt: "2025-03-08T12:00:00.000Z",
  executiveSummary: "Retrieved sources describe different approaches to crop monitoring and decision support.",
  sources: [
    {
      id: "source-1",
      title: "Agriculture AI project",
      url: "https://example.com/agriculture-ai",
      summary: "The page describes a crop-monitoring project.",
      sourcedFacts: ["The project uses satellite imagery to monitor crop conditions."]
    },
    {
      id: "source-2",
      title: "Farm decision support",
      url: "https://example.org/farm-support",
      summary: "The page describes decision-support tools for farmers.",
      sourcedFacts: ["The platform provides recommendations based on farm data."]
    }
  ],
  comparison: [{
    dimension: "Primary capability",
    observations: [
      { sourceId: "source-1", statement: "Focuses on satellite-based crop monitoring." },
      { sourceId: "source-2", statement: "Focuses on farm decision support." }
    ]
  }],
  analysis: ["The sources cover complementary parts of an agriculture workflow."],
  estimates: [{
    label: "Implementation effort",
    value: "No sourced cost figure is available.",
    assumptions: ["No vendor pricing was present in the retrieved pages."],
    sourceIds: []
  }],
  retrievalWarnings: []
};

test("research plan executes a real registered search tool then calculates from recorded results", async () => {
  const task = await runTask("Research AI topics and estimate 3 projects at $150 each.", {
    title: "AI project estimate",
    steps: [
      { id: "step-1", title: "Search for AI topics", toolId: "search_wikipedia", input: { query: "artificial intelligence", maxResults: 2 } },
      { id: "step-2", title: "Calculate the project estimate", toolId: "calculate", input: { expression: "3 * 150" } }
    ]
  });

  assert.equal(task.status, "completed");
  assert.equal(task.progress, 100);
  assert.equal((task.steps[0].result as { results: unknown[] }).results.length, 2);
  assert.equal((task.steps[1].result as { value: number }).value, 450);
  assert.doesNotMatch(JSON.stringify(task.activity), /Artificial intelligence|Machine learning|A field of computer science/);
  assert.match(task.finalResponse ?? "", /Verified 2 tool result/);
});

test("project budget plan executes calculations in order and uses the first result in its recorded plan", async () => {
  const task = await runTask("Calculate a project budget of 3 units at $1,250 each, then add 10% contingency.", {
    title: "Project budget with contingency",
    steps: [
      { id: "step-1", title: "Calculate the base budget", toolId: "calculate", input: { expression: "3 * 1250" } },
      { id: "step-2", title: "Calculate the budget with contingency", toolId: "calculate", input: { expression: "3750 * 1.1" } }
    ]
  });

  assert.equal(task.status, "completed");
  assert.deepEqual(task.steps.map((step) => (step.result as { value: number }).value), [3750, 4125]);
  assert.equal(task.progress, 100);
});

test("general knowledge questions bypass planning and use a direct conversational response", async () => {
  let planCalls = 0;
  let finalResponseCalls = 0;
  const ai: AgentAI = {
    async planTask() {
      planCalls += 1;
      throw new Error("A general knowledge question should not be planned.");
    },
    async generateTaskResponse() {
      finalResponseCalls += 1;
      return {
        reply: "Artificial intelligence lets computers perform tasks that typically require human reasoning.",
        interactionId: "final-interaction"
      };
    },
    async generateArtifactContent() {
      return "Artifact";
    }
  };
  const engine = new AgentEngine(
    ai,
    createAgentToolRegistry(ai),
    new InMemoryAgentTaskStore()
  );
  const requestId = "9e061ca5-9cdf-4c62-9e45-e652be2d9909";
  const started = await engine.startTask("conversation-session", "Explain artificial intelligence.", undefined, requestId);
  const duplicate = await engine.startTask("conversation-session", "  explain   artificial intelligence. ", undefined, requestId);
  const completed = await waitForTask(engine, started.id, "completed", "conversation-session");
  const replayed = await engine.startTask("conversation-session", "Explain artificial intelligence.", undefined, requestId);

  assert.equal(duplicate.id, started.id);
  assert.equal(replayed.id, started.id);
  assert.equal(completed.finalResponse, "Artificial intelligence lets computers perform tasks that typically require human reasoning.");
  assert.equal(completed.interactionId, "final-interaction");
  assert.equal(completed.progress, 100);
  assert.equal(planCalls, 0);
  assert.equal(finalResponseCalls, 1);
  await assert.rejects(
    engine.startTask("conversation-session", "A different request", undefined, requestId),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "AGENT_REQUEST_ID_REUSED"
  );
});

test("casual conversation bypasses planning while explicit retrieval still uses the planner", async () => {
  let planCalls = 0;
  let searchCalls = 0;
  const ai: AgentAI = {
    async planTask() {
      planCalls += 1;
      return {
        title: "Search current information",
        steps: [{
          id: "search-step",
          title: "Search the web",
          toolId: "web_search",
          input: { query: "latest JARVIS news", maxResults: 2 }
        }],
        interactionId: "planner-interaction"
      };
    },
    async generateTaskResponse() {
      return { reply: "You're welcome!", interactionId: "direct-interaction" };
    },
    async searchWeb(query) {
      searchCalls += 1;
      return {
        query,
        answer: "A current source was retrieved.",
        sources: [{ title: "JARVIS update", url: "https://example.com/jarvis" }],
        searchPerformed: true
      };
    },
    async generateArtifactContent() {
      return "Unused fixture.";
    }
  };
  const engine = new AgentEngine(ai, createAgentToolRegistry(ai), new InMemoryAgentTaskStore());

  const casual = await engine.startTask("routing-session", "Thanks, JARVIS.");
  const casualResult = await waitForTask(engine, casual.id, "completed", "routing-session");
  assert.equal(casualResult.finalResponse, "You're welcome!");
  assert.equal(casualResult.steps.length, 0);
  assert.equal(planCalls, 0);

  const retrieval = await engine.startTask("routing-session", "Find the latest JARVIS news.");
  const retrievalResult = await waitForTask(engine, retrieval.id, "completed", "routing-session");
  assert.equal(retrievalResult.steps[0]?.toolId, "web_search");
  assert.equal(planCalls, 1);
  assert.equal(searchCalls, 1);
});

test("tool failures and empty results produce a natural response without leaking internal errors", async () => {
  for (const failure of ["exception", "empty result", "finalizer error"] as const) {
    let searchCalls = 0;
    let finalizationResults: Array<{ result: unknown }> = [];
    const internalError = "private provider diagnostic must not reach the user";
    const ai: AgentAI = {
      async planTask() {
        return {
          title: "Find current information",
          steps: [{
            id: "search-step",
            title: "Search the web",
            toolId: "web_search",
            input: { query: "current JARVIS news", maxResults: 2 }
          }],
          interactionId: "planner-interaction"
        };
      },
      async generateTaskResponse(_request, results) {
        finalizationResults = results;
        if (failure === "finalizer error") throw new Error("private finalizer diagnostic must not reach the user");
        return {
          reply: "I couldn't retrieve current sources. I can answer from general knowledge or try another search.",
          interactionId: "final-interaction"
        };
      },
      async generateArtifactContent() {
        return "Unused fixture.";
      }
    };
    const engine = new AgentEngine(
      ai,
      createAgentToolRegistry(ai, {
        webSearch: async () => {
          searchCalls += 1;
          if (failure === "exception") throw new Error(internalError);
          return { query: "current JARVIS news", answer: "", sources: [], searchPerformed: false };
        }
      }),
      new InMemoryAgentTaskStore()
    );

    const started = await engine.startTask(`failure-session-${failure}`, "Find the latest JARVIS news.");
    const task = await waitForTask(engine, started.id, "failed", `failure-session-${failure}`);
    const responseResult = finalizationResults[finalizationResults.length - 1]?.result as {
      status: string;
      message: string;
    };

    assert.equal(searchCalls, 2);
    assert.equal(task.steps[0]?.status, "failed");
    if (failure === "finalizer error") {
      assert.match(task.finalResponse ?? "", /couldn't complete that action/i);
      assert.doesNotMatch(task.finalResponse ?? "", /private finalizer diagnostic/);
    } else {
      assert.equal(task.finalResponse, "I couldn't retrieve current sources. I can answer from general knowledge or try another search.");
    }
    assert.match(task.error ?? "", /requested action could not be completed/i);
    assert.doesNotMatch(task.error ?? "", /private provider diagnostic/);
    assert.doesNotMatch(task.steps[0]?.error ?? "", /private provider diagnostic/);
    assert.doesNotMatch(JSON.stringify(task.activity), /private provider diagnostic/);
    assert.equal(responseResult.status, "failed");
    assert.match(responseResult.message, /do not reveal internal details/i);
  }
});

test("an OpenRouter greeting bypasses planning and issues exactly one generation request", async () => {
  const generationRequests: unknown[] = [];
  const service = new OpenRouterService("mock-key", "openrouter/test", "openrouter/test", "https://openrouter.ai/api/v1", (async (_input, init) => {
    generationRequests.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: "Hello! I'm JARVIS." } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  }) as typeof fetch);
  const engine = new AgentEngine(
    service,
    createAgentToolRegistry(service),
    new InMemoryAgentTaskStore()
  );

  const started = await engine.startTask("greeting-session", "Hello");
  const completed = await waitForTask(engine, started.id, "completed", "greeting-session");

  assert.equal(completed.finalResponse, "Hello! I'm JARVIS.");
  assert.equal(completed.steps.length, 0);
  assert.equal(generationRequests.length, 1);
  assert.equal(typeof generationRequests[0], "object");
});

test("the default Ollama greeting path skips planning and includes provider-independent history", async () => {
  let requests = 0;
  let messages: Array<{ role: string; content: string }> = [];
  const ollama = new OllamaService("http://127.0.0.1:11434", "mock-ollama", async (_input, init) => {
    requests += 1;
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    messages = body.messages;
    return new Response(JSON.stringify({ message: { content: "Hello from local JARVIS." } }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  });
  const engine = new AgentEngine(ollama, createAgentToolRegistry(ollama), new InMemoryAgentTaskStore());
  const started = await engine.startTask(
    "ollama-session",
    "Hello",
    undefined,
    undefined,
    "ollama",
    [{ role: "user", content: "Call me Operator." }]
  );
  const task = await waitForTask(engine, started.id, "completed", "ollama-session");

  assert.equal(task.provider, "ollama");
  assert.equal(task.finalResponse, "Hello from local JARVIS.");
  assert.equal(task.steps.length, 0);
  assert.equal(requests, 1);
  assert.ok(messages.some((message) => message.content === "Call me Operator."));
  assert.ok(messages.some((message) => message.content.includes("Hello")));
});

test("request IDs remain idempotent after persisted tasks are reloaded", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-agent-request-id-"));
  const storePath = join(directory, "agent-tasks.json");
  let planCalls = 0;
  const ai: AgentAI = {
    async planTask() {
      planCalls += 1;
      return {
        title: "Persisted answer",
        steps: [],
        response: "A persisted answer.",
        interactionId: "persisted-interaction"
      };
    },
    async generateTaskResponse() {
      return { reply: "A direct answer about request IDs.", interactionId: "direct-interaction" };
    },
    async generateArtifactContent() {
      return "Unused fixture.";
    }
  };
  const requestId = "b9ac8de3-9631-4df4-a343-1b9ed34f1381";
  try {
    const firstStore = new FileAgentTaskStore(storePath);
    const firstEngine = new AgentEngine(ai, createAgentToolRegistry(ai), firstStore);
    const started = await firstEngine.startTask("persisted-session", "Explain request IDs.", undefined, requestId);
    await waitForTask(firstEngine, started.id, "completed", "persisted-session");

    let persistedTask: AgentTask | undefined;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      persistedTask = (await firstStore.loadAll()).find((task) => task.id === started.id);
      if (persistedTask?.status === "completed") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(persistedTask?.requestId, requestId);
    assert.equal(persistedTask?.status, "completed");

    const restoredEngine = new AgentEngine(ai, createAgentToolRegistry(ai), new FileAgentTaskStore(storePath));
    const replay = await restoredEngine.startTask("persisted-session", "Explain request IDs.", undefined, requestId);

    assert.equal(replay.id, started.id);
    assert.equal(replay.status, "completed");
    assert.equal(planCalls, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an ordinary question uses one mocked OpenRouter generation request", async () => {
  const generationRequests: unknown[] = [];
  const service = new OpenRouterService("mock-key", "openrouter/test", "openrouter/test", "https://openrouter.ai/api/v1", (async (_input, init) => {
    generationRequests.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: "Photosynthesis lets plants convert light into chemical energy." } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  }) as typeof fetch);
  const engine = new AgentEngine(
    service,
    createAgentToolRegistry(service),
    new InMemoryAgentTaskStore()
  );

  const started = await engine.startTask("question-session", "What is photosynthesis?");
  const completed = await waitForTask(engine, started.id, "completed", "question-session");

  assert.equal(completed.finalResponse, "Photosynthesis lets plants convert light into chemical energy.");
  assert.equal(generationRequests.length, 1);
});

test("report plan pauses for approval and only completes after a verified PDF is saved", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-agent-pdf-"));
  try {
    const planner = new FixturePlanner({
      title: "Research report",
      steps: [
        { id: "step-1", title: "Read the current server time", toolId: "get_current_time", input: {} },
        { id: "step-2", title: "Calculate the report estimate", toolId: "calculate", input: { expression: "2500 * 1.08" } },
        { id: "step-3", title: "Create the report PDF", toolId: "create_pdf", input: { title: "Research report" } }
      ]
    });
    const engine = new AgentEngine(
      planner,
      createAgentToolRegistry(planner, { artifactDirectory: directory }),
      new InMemoryAgentTaskStore()
    );
    const started = await engine.startTask("test-session", "Prepare a research report with the current time and a $2,500 budget plus 8%.");
    const waiting = await waitForTask(engine, started.id, "waiting_for_approval");

    assert.equal(waiting.steps[0].status, "completed");
    assert.equal(waiting.steps[1].status, "completed");
    assert.equal(waiting.steps[2].status, "waiting_for_approval");
    assert.match(waiting.steps[2].approval?.preview ?? "", /4125|2700/);
    assert.deepEqual(await readdir(directory), []);

    await engine.resolveApproval(started.id, "test-session", "step-3", "approve");
    const completed = await waitForTask(engine, started.id, "completed");
    const artifact = completed.steps[2].result as { artifactId: string; downloadUrl: string };
    const pdf = await readFile(resolve(directory, artifact.artifactId));

    assert.equal(completed.progress, 100);
    assert.equal(pdf.subarray(0, 8).toString("ascii"), "%PDF-1.4");
    assert.match(artifact.downloadUrl, /^\/api\/agent\/artifacts\/[0-9a-f-]+\.pdf$/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("pause takes effect after the active tool, and a persisted paused task resumes at the next step", async () => {
  let releaseResearch!: (result: typeof fixtureResearch) => void;
  let announceResearchStart!: () => void;
  const researchStarted = new Promise<void>((resolveStarted) => {
    announceResearchStart = resolveStarted;
  });
  const researchGate = new Promise<typeof fixtureResearch>((resolveResearch) => {
    releaseResearch = resolveResearch;
  });
  const planner = new FixturePlanner({
    title: "Research and calculate",
    steps: [
      { id: "research-step", title: "Research the topic", toolId: "web_research", input: { query: "AI agriculture", maxSources: 2 } },
      { id: "calculate-step", title: "Calculate the estimate", toolId: "calculate", input: { expression: "3 * 50" } }
    ]
  });
  const store = new InMemoryAgentTaskStore();
  const tools = createAgentToolRegistry(planner, {
    webResearch: async (query) => {
      announceResearchStart();
      const result = await researchGate;
      return { ...result, query };
    }
  });
  const engine = new AgentEngine(planner, tools, store);
  const started = await engine.startTask("control-session", "Research AI agriculture and calculate an estimate.");

  await researchStarted;
  const requested = await engine.controlTask(started.id, "control-session", "pause");
  assert.equal(requested?.status, "running");
  assert.equal(requested?.controlRequest, "pause");

  releaseResearch(fixtureResearch);
  const paused = await waitForTask(engine, started.id, "paused", "control-session");
  assert.equal(paused.steps[0].status, "completed");
  assert.equal(paused.steps[1].status, "pending");

  const restoredEngine = new AgentEngine(planner, tools, store);
  const restored = await restoredEngine.getTask(started.id, "control-session");
  assert.equal(restored?.status, "paused");
  const resumed = await restoredEngine.controlTask(started.id, "control-session", "resume");
  assert.equal(resumed?.status, "running");
  const completed = await waitForTask(restoredEngine, started.id, "completed", "control-session");
  assert.equal(completed.steps[1].status, "completed");
  assert.equal(completed.status, "completed");
});

test("cancellation requested during a tool waits for its result and prevents the next step", async () => {
  let releaseResearch!: (result: typeof fixtureResearch) => void;
  let announceResearchStart!: () => void;
  const researchStarted = new Promise<void>((resolveStarted) => {
    announceResearchStart = resolveStarted;
  });
  const researchGate = new Promise<typeof fixtureResearch>((resolveResearch) => {
    releaseResearch = resolveResearch;
  });
  const planner = new FixturePlanner({
    title: "Research and calculate",
    steps: [
      { id: "research-step", title: "Research the topic", toolId: "web_research", input: { query: "AI agriculture", maxSources: 2 } },
      { id: "calculate-step", title: "Calculate the estimate", toolId: "calculate", input: { expression: "3 * 50" } }
    ]
  });
  const engine = new AgentEngine(
    planner,
    createAgentToolRegistry(planner, {
      webResearch: async (query) => {
        announceResearchStart();
        const result = await researchGate;
        return { ...result, query };
      }
    }),
    new InMemoryAgentTaskStore()
  );
  const started = await engine.startTask("cancel-session", "Research AI agriculture and calculate an estimate.");

  await researchStarted;
  const requested = await engine.controlTask(started.id, "cancel-session", "cancel");
  assert.equal(requested?.status, "running");
  assert.equal(requested?.controlRequest, "cancel");

  releaseResearch(fixtureResearch);
  const cancelled = await waitForTask(engine, started.id, "cancelled", "cancel-session");
  assert.equal(cancelled.steps[0].status, "completed");
  assert.equal(cancelled.steps[1].status, "skipped");
  assert.equal(cancelled.finalResponse, undefined);
});

test("source-grounded research flows into an approved ReportLab PDF with citations", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-research-report-"));
  const planner = new FixturePlanner({
    title: "AI agriculture research report",
    steps: [
      { id: "step-1", title: "Research agriculture AI projects", toolId: "web_research", input: { query: "AI agriculture projects", maxSources: 3 } },
      { id: "step-2", title: "Create a sourced report", toolId: "create_research_pdf", input: { title: "AI agriculture research", research: "{{step-1.result}}" } }
    ]
  });
  const engine = new AgentEngine(
    planner,
    createAgentToolRegistry(planner, {
      artifactDirectory: directory,
      webResearch: async (query) => ({ ...fixtureResearch, query })
    }),
    new InMemoryAgentTaskStore()
  );
  try {
    const started = await engine.startTask("test-session", "Research AI agriculture projects and prepare a sourced PDF report.");
    const waiting = await waitForTask(engine, started.id, "waiting_for_approval");

    assert.equal(waiting.steps[0].status, "completed");
    assert.equal((waiting.steps[0].result as typeof fixtureResearch).sources.length, 2);
    assert.equal(waiting.steps[1].status, "waiting_for_approval");
    assert.match(waiting.steps[1].approval?.preview ?? "", /https:\/\/example\.com\/agriculture-ai/);
    assert.match(waiting.steps[1].approval?.preview ?? "", /sourced findings/i);
    assert.deepEqual(await readdir(directory), []);

    await engine.resolveApproval(started.id, "test-session", "step-2", "approve");
    const completed = await waitForTask(engine, started.id, "completed");
    const artifact = completed.steps[1].result as { artifactId: string; downloadUrl: string };
    const pdf = await readFile(resolve(directory, artifact.artifactId));

    assert.equal(pdf.subarray(0, 8).toString("ascii"), "%PDF-1.4");
    assert.ok(pdf.includes(Buffer.from("%%EOF")));
    assert.match(artifact.downloadUrl, /^\/api\/agent\/artifacts\/[0-9a-f-]+\.pdf$/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("failed research does not proceed to PDF generation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-research-failure-"));
  const planner = new FixturePlanner({
    title: "Research report",
    steps: [
      { id: "step-1", title: "Retrieve web research", toolId: "web_research", input: { query: "Unavailable research topic", maxSources: 2 } },
      { id: "step-2", title: "Create a sourced report", toolId: "create_research_pdf", input: { title: "Unavailable report", research: "{{step-1.result}}" } }
    ]
  });
  const engine = new AgentEngine(
    planner,
    createAgentToolRegistry(planner, {
      artifactDirectory: directory,
      webResearch: async () => {
        throw new Error("No source webpages could be retrieved.");
      }
    }),
    new InMemoryAgentTaskStore()
  );
  try {
    const started = await engine.startTask("test-session", "Research an unavailable topic and make a PDF.");
    const failed = await waitForTask(engine, started.id, "failed");

    assert.match(failed.error ?? "", /requested action could not be completed/i);
    assert.doesNotMatch(failed.error ?? "", /No source webpages could be retrieved/);
    assert.equal(failed.finalResponse, "Verified 1 tool result(s).");
    assert.equal(failed.steps[0].status, "failed");
    assert.doesNotMatch(failed.steps[0].error ?? "", /No source webpages could be retrieved/);
    assert.equal(failed.steps[1].status, "skipped");
    assert.deepEqual(await readdir(directory), []);
    const status = await engine.status("test-session");
    assert.equal(status.agents.find((agent) => agent.id === "research")?.failedCount, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("OpenRouter provider errors are not retried by the agent tool loop", async () => {
  let providerCalls = 0;
  let finalResponseCalls = 0;
  const planner: AgentAI = {
    async planTask() {
      return {
        title: "Search the web",
        steps: [{ id: "search-step", title: "Search", toolId: "web_search", input: { query: "JARVIS", maxResults: 2 } }],
        interactionId: "planner-interaction"
      };
    },
    async generateTaskResponse() {
      finalResponseCalls += 1;
      return { reply: "Unexpected retry.", interactionId: "final-interaction" };
    },
    async generateArtifactContent() {
      return "Unused fixture.";
    }
  };
  const tools = createAgentToolRegistry(planner, {
    webSearch: async () => {
      providerCalls += 1;
      throw new AIProviderError(
        "OPENROUTER_BILLING_REQUIRED",
        "OpenRouter access is blocked by a billing restriction.",
        402
      );
    }
  });
  const engine = new AgentEngine(planner, tools, new InMemoryAgentTaskStore());

  const started = await engine.startTask("provider-failure-session", "Search for JARVIS.", undefined, undefined, "openrouter");
  const failed = await waitForTask(engine, started.id, "failed", "provider-failure-session");

  assert.equal(providerCalls, 1);
  assert.equal(failed.steps[0].attempts, 1);
  assert.match(failed.error ?? "", /requested action could not be completed/i);
  assert.doesNotMatch(failed.error ?? "", /billing restriction/i);
  assert.equal(finalResponseCalls, 0);
  assert.match(failed.finalResponse ?? "", /couldn't complete that action/i);
});

test("orchestrator delegates research, productivity, document, and approved memory work to distinct agents", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-multi-agent-"));
  const memoryStore = new InMemoryMemoryStore();
  const personalDataStore = new InMemoryPersonalDataStore();
  const taskStore = new InMemoryAgentTaskStore();
  const dueAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const planner = new FixturePlanner({
    title: "AI agriculture research mission",
    steps: [
      { id: "research-step", title: "Research AI agriculture projects", agentId: "research", toolId: "web_research", input: { query: "AI agriculture projects", maxSources: 3 } },
      { id: "productivity-step", title: "Create a high-priority review task", agentId: "productivity", toolId: "task_management", input: { action: "create", title: "Review AI agriculture report", priority: "high", dueAt } },
      { id: "document-step", title: "Generate the sourced PDF report", agentId: "document", toolId: "create_research_pdf", input: { title: "AI agriculture projects", research: "{{research-step.result}}" } },
      { id: "memory-save-step", title: "Save approved project context", agentId: "memory", toolId: "memory_save", input: { content: "Research covers satellite crop monitoring and farm decision support.", tags: ["AI agriculture", "project"] } },
      { id: "memory-search-step", title: "Retrieve the saved context", agentId: "memory", toolId: "memory_search", input: { query: "AI agriculture project context", maxResults: 5 } }
    ]
  });
  const engine = new AgentEngine(
    planner,
    createAgentToolRegistry(planner, {
      artifactDirectory: directory,
      webResearch: async (query) => ({ ...fixtureResearch, query }),
      personalDataStore,
      memoryStore,
      taskHistoryStore: taskStore
    }),
    taskStore
  );
  try {
    const started = await engine.startTask(
      "test-session",
      "Research AI agriculture projects, create a high-priority report review task due tomorrow, generate a sourced PDF, and remember the key context."
    );
    const pdfApproval = await waitForTask(engine, started.id, "waiting_for_approval");
    assert.deepEqual(pdfApproval.steps.slice(0, 2).map((step) => step.agentId), ["research", "productivity"]);
    assert.equal(pdfApproval.steps[1].status, "completed");
    assert.equal((pdfApproval.steps[1].result as { task: { priority: string; dueAt: string } }).task.priority, "high");
    assert.equal((pdfApproval.steps[1].result as { task: { dueAt: string } }).task.dueAt, dueAt);
    assert.equal((await memoryStore.list("test-session")).length, 0);

    await engine.resolveApproval(started.id, "test-session", "document-step", "approve");
    const memoryApproval = await waitForTask(engine, started.id, "waiting_for_approval");
    assert.equal(memoryApproval.steps[2].status, "completed");
    assert.equal(memoryApproval.steps[3].status, "waiting_for_approval");
    assert.match(memoryApproval.steps[3].approval?.preview ?? "", /satellite crop monitoring/);
    assert.equal((await memoryStore.list("test-session")).length, 0);

    await engine.resolveApproval(started.id, "test-session", "memory-save-step", "approve");
    const completed = await waitForTask(engine, started.id, "completed");
    const saved = await memoryStore.list("test-session");
    assert.equal(saved.length, 1);
    assert.equal(saved[0].approved, true);
    assert.equal(completed.steps[4].agentId, "memory");
    assert.equal((completed.steps[4].result as { memories: Array<{ id: string }> }).memories[0]?.id, saved[0].id);

    const roster = await engine.status("test-session");
    assert.ok(roster.agents.find((agent) => agent.id === "research")?.completedCount);
    assert.ok(roster.agents.find((agent) => agent.id === "productivity")?.completedCount);
    assert.ok(roster.agents.find((agent) => agent.id === "document")?.completedCount);
    assert.equal(roster.agents.find((agent) => agent.id === "memory")?.completedCount, 2);
    assert.ok(completed.activity.some((event) => event.agentId === "research"));
    assert.ok(completed.activity.some((event) => event.agentId === "memory"));
  } finally {
    memoryStore.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("planner cannot invoke unregistered code or tools", async () => {
  const planner = new FixturePlanner({
    title: "Unsafe plan",
    steps: [{ id: "step-1", title: "Run generated code", toolId: "execute_shell", input: { code: "process.exit()" } }]
  });
  const engine = new AgentEngine(
    planner,
    createAgentToolRegistry(planner),
    new InMemoryAgentTaskStore()
  );
  const started = await engine.startTask("test-session", "Run this code.");
  const failed = await waitForTask(engine, started.id, "failed");

  assert.match(failed.error ?? "", /not registered/i);
  assert.equal(failed.steps.length, 0);
});

test("planner cannot assign a tool to an unauthorized specialized agent", async () => {
  const planner = new FixturePlanner({
    title: "Invalid delegation",
    steps: [{ id: "step-1", title: "Search files", agentId: "document", toolId: "file_search", input: { query: "project" } }]
  });
  const engine = new AgentEngine(
    planner,
    createAgentToolRegistry(planner),
    new InMemoryAgentTaskStore()
  );
  const started = await engine.startTask("test-session", "Search my approved project files.");
  const failed = await waitForTask(engine, started.id, "failed");

  assert.match(failed.error ?? "", /not authorized/i);
  assert.equal(failed.steps.length, 0);
});

test("each new tool validates and verifies its real registered operation", async () => {
  const root = await mkdtemp(join(tmpdir(), "jarvis-approved-files-"));
  const artifacts = await mkdtemp(join(tmpdir(), "jarvis-tool-artifacts-"));
  const data = new InMemoryPersonalDataStore();
  const taskHistoryStore = new InMemoryAgentTaskStore();
  const historyAt = new Date().toISOString();
  await taskHistoryStore.saveAll([{
    id: crypto.randomUUID(),
    sessionId: "tool-test-session",
    request: "Research AI agriculture projects for the field pilot.",
    title: "AI agriculture field pilot",
    status: "completed",
    steps: [],
    progress: 100,
    activity: [],
    finalResponse: "The recorded research compared crop monitoring and decision support.",
    createdAt: historyAt,
    updatedAt: historyAt
  } satisfies AgentTask]);
  const planner = new FixturePlanner({ title: "Tool contract test", steps: [] });
  const memoryStore = new InMemoryMemoryStore();
  const registry = createAgentToolRegistry(planner, {
    artifactDirectory: artifacts,
    approvedDirectories: [root],
    personalDataStore: data,
    memoryStore,
    taskHistoryStore,
    webSearch: async (query, maxResults) => ({
      query,
      answer: "A grounded search answer.",
      sources: [{ title: "JARVIS test source", url: "https://example.com/source" }].slice(0, maxResults),
      searchPerformed: true
    }),
    webResearch: async (query) => ({ ...fixtureResearch, query })
  });
  const context = createToolContext("tool-test-task", "tool-test-session", "Create and manage test outputs.", []);
  const descriptors = registry.describe();
  for (const id of ["web_search", "web_research", "file_search", "file_read", "create_document", "create_pdf", "create_research_pdf", "task_management", "reminder_create", "memory_search", "memory_save"]) {
    assert.ok(descriptors.some((tool) => tool.id === id), `${id} should be registered.`);
  }
  assert.equal(new Set(descriptors.map((tool) => tool.name.toLowerCase())).size, descriptors.length);
  assert.ok(descriptors.every((tool) => tool.permissionRequirements.length > 0));

  try {
    await writeFile(join(root, "project-report.md"), "# Project report\n\nActual source text for a summary.", "utf8");
    await writeFile(join(root, ".env"), "SECRET=must-not-be-found", "utf8");

    const search = await registry.execute("web_search", { query: "JARVIS search test", maxResults: 3 }, context);
    assert.equal(await registry.get("web_search").verify?.(search, { query: "JARVIS search test", maxResults: 3 }), true);
    const research = await registry.execute("web_research", { query: "AI agriculture projects", maxSources: 2 }, context);
    assert.equal((research as typeof fixtureResearch).sources.length, 2);
    assert.equal(await registry.get("web_research").verify?.(research, { query: "AI agriculture projects", maxSources: 2 }), true);

    const files = await registry.execute("file_search", { query: "project report" }, context) as {
      results: Array<{ fileId: string; path: string }>;
    };
    assert.equal(files.results.length, 1);
    assert.equal(files.results[0].path, "project-report.md");
    assert.doesNotMatch(JSON.stringify(files), /must-not-be-found|SECRET/);

    const readTool = registry.get("file_read");
    assert(readTool.prepareForApproval);
    await assert.rejects(
      readTool.prepareForApproval({ fileId: "approved-1:../outside.md" }, context),
      /invalid or restricted path/i
    );
    const approvedFile = await readTool.prepareForApproval?.({ fileId: files.results[0].fileId }, context);
    assert(approvedFile);
    const read = await registry.execute("file_read", approvedFile, context) as { content: string };
    assert.match(read.content, /Actual source text/);
    assert.equal(await readTool.verify?.(read, approvedFile), true);

    const documentTool = registry.get("create_document");
    const preparedDocument = await documentTool.prepareForApproval?.({ title: "Tool test document" }, context);
    assert(preparedDocument);
    const document = await registry.execute("create_document", preparedDocument, context) as { artifactId: string };
    assert.equal(await documentTool.verify?.(document, preparedDocument), true);
    assert.match(await readFile(resolve(artifacts, document.artifactId), "utf8"), /Actual tool results/);

    const pdfTool = registry.get("create_pdf");
    const preparedPdf = await pdfTool.prepareForApproval?.({ title: "Tool test PDF" }, context);
    assert(preparedPdf);
    const pdf = await registry.execute("create_pdf", preparedPdf, context) as { artifactId: string };
    assert.equal(await pdfTool.verify?.(pdf, preparedPdf), true);
    assert.equal((await readFile(resolve(artifacts, pdf.artifactId))).subarray(0, 8).toString("ascii"), "%PDF-1.4");

    const researchPdfTool = registry.get("create_research_pdf");
    const preparedResearchPdf = await researchPdfTool.prepareForApproval?.({
      title: "Agriculture research",
      research: fixtureResearch
    }, context);
    assert(preparedResearchPdf);
    assert.match(String(preparedResearchPdf.content), /https:\/\/example\.com\/agriculture-ai/);
    const researchPdf = await registry.execute("create_research_pdf", preparedResearchPdf, context) as { artifactId: string };
    assert.equal(await researchPdfTool.verify?.(researchPdf, preparedResearchPdf), true);
    assert.equal((await readFile(resolve(artifacts, researchPdf.artifactId))).subarray(0, 8).toString("ascii"), "%PDF-1.4");

    const created = await registry.execute("task_management", {
      action: "create",
      title: "Independent tool task",
      description: "Created by the unit test."
    }, context) as { task: { id: string; status: string } };
    assert.equal(created.task.status, "open");
    const listed = await registry.execute("task_management", { action: "list" }, context) as { tasks: Array<{ id: string }> };
    assert.equal(listed.tasks[0].id, created.task.id);
    const updated = await registry.execute("task_management", {
      action: "update",
      taskId: created.task.id,
      priority: "urgent",
      status: "completed"
    }, context) as { task: { status: string; priority: string } };
    assert.equal(updated.task.status, "completed");
    assert.equal(updated.task.priority, "urgent");

    const memoryTool = registry.get("memory_save");
    assert(memoryTool.prepareForApproval);
    const preparedMemory = await memoryTool.prepareForApproval?.({
      content: "JARVIS AI uses Vite for the frontend.",
      tags: ["project", "technology"]
    }, context);
    assert(preparedMemory);
    assert.equal((await registry.execute("memory_search", { query: "JARVIS AI project" }, context) as { memories: unknown[] }).memories.length, 0);
    const savedMemory = await registry.execute("memory_save", preparedMemory, context) as { id: string; approved: boolean };
    assert.equal(savedMemory.approved, true);
    assert.equal(await memoryTool.verify?.(savedMemory, preparedMemory), true);
    const recalled = await registry.execute("memory_search", { query: "Vite frontend" }, context) as {
      memories: Array<{ id: string; content: string }>;
    };
    assert.equal(recalled.memories[0].id, savedMemory.id);
    assert.match(recalled.memories[0].content, /Vite/);
    const history = await registry.execute("memory_search", { query: "AI agriculture field pilot" }, context) as {
      taskHistory: Array<{ title: string; summary?: string }>;
    };
    assert.equal(history.taskHistory[0].title, "AI agriculture field pilot");
    assert.match(history.taskHistory[0].summary ?? "", /decision support/);
    await assert.rejects(
      memoryTool.prepareForApproval({ content: "password=unsafe-value", tags: [] }, context),
      /Credential-like secrets cannot be saved/i
    );

    const reminder = await registry.execute("reminder_create", {
      title: "Check the test report",
      remindAt: new Date(Date.now() + 60_000).toISOString()
    }, context) as { reminder: { id: string }; state: string };
    assert.equal(reminder.state, "scheduled");
    assert.equal((await data.listReminders(context.sessionId))[0].id, reminder.reminder.id);
    assert.equal(await registry.get("reminder_create").verify?.(reminder, {
      title: "Check the test report",
      remindAt: new Date(Date.now() + 60_000).toISOString()
    }), true);
  } finally {
    memoryStore.close();
    await rm(root, { recursive: true, force: true });
    await rm(artifacts, { recursive: true, force: true });
  }
});

test("agent resolves file search output, pauses for read approval, and executes all seven requested tools", async () => {
  const root = await mkdtemp(join(tmpdir(), "jarvis-agent-approved-files-"));
  const artifacts = await mkdtemp(join(tmpdir(), "jarvis-agent-artifacts-"));
  const personalData = new InMemoryPersonalDataStore();
  try {
    await writeFile(join(root, "project-report.md"), "# Actual project report\n\nThe project delivered a verified prototype.", "utf8");
    const plan: AgentPlan = {
      title: "Review and organize project report",
      steps: [
        { id: "step-1", title: "Search the web", toolId: "web_search", input: { query: "JARVIS agent tools", maxResults: 2 } },
        { id: "step-2", title: "Find the project report", toolId: "file_search", input: { query: "project report", maxResults: 5 } },
        { id: "step-3", title: "Read the actual report", toolId: "file_read", input: { fileId: "{{step-2.result.results.0.fileId}}" } },
        { id: "step-4", title: "Create a Markdown summary", toolId: "create_document", input: { title: "Project report summary" } },
        { id: "step-5", title: "Generate a PDF copy", toolId: "create_pdf", input: { title: "Project report summary PDF" } },
        { id: "step-6", title: "Track the report review", toolId: "task_management", input: { action: "create", title: "Review project report" } },
        { id: "step-7", title: "Schedule the follow-up", toolId: "reminder_create", input: { title: "Check project report follow-up", remindAt: new Date(Date.now() + 60_000).toISOString() } }
      ]
    };
    const planner = new FixturePlanner(plan);
    const engine = new AgentEngine(
      planner,
      createAgentToolRegistry(planner, {
        artifactDirectory: artifacts,
        approvedDirectories: [root],
        personalDataStore: personalData,
        webSearch: async (query) => ({
          query,
          answer: "Search completed with a grounded source.",
          sources: [{ title: "JARVIS tools", url: "https://example.com/jarvis-tools" }],
          searchPerformed: true
        })
      }),
      new InMemoryAgentTaskStore()
    );

    const started = await engine.startTask("test-session", "Find my project report, summarize it, create a PDF, track it, and remind me.");
    let task = await waitForTask(engine, started.id, "waiting_for_approval");
    assert.equal(task.steps[0].status, "completed");
    assert.equal(task.steps[1].status, "completed");
    assert.match(task.steps[2].approval?.preview ?? "", /verified prototype/);

    await engine.resolveApproval(started.id, "test-session", "step-3", "approve");
    task = await waitForTask(engine, started.id, "waiting_for_approval");
    assert.equal(task.steps[2].status, "completed");
    assert.match(JSON.stringify(task.steps[2].result), /verified prototype/);
    await engine.resolveApproval(started.id, "test-session", "step-4", "approve");

    task = await waitForTask(engine, started.id, "waiting_for_approval");
    await engine.resolveApproval(started.id, "test-session", "step-5", "approve");
    task = await waitForTask(engine, started.id, "completed");

    assert.equal(task.steps.length, 7);
    assert.ok(task.steps.every((step) => step.status === "completed"));
    assert.ok(task.steps[3].result);
    assert.ok(task.steps[4].result);
    assert.equal((await personalData.listTasks("test-session")).length, 1);
    assert.equal((await personalData.listReminders("test-session")).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(artifacts, { recursive: true, force: true });
  }
});

test("task and reminder records survive reloading their file-backed store", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-personal-data-"));
  try {
    const filePath = join(directory, "personal-data.json");
    const firstStore = new FilePersonalDataStore(filePath);
    const dueAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await firstStore.createTask("persist-session", "Persisted task", undefined, new Date().toISOString(), {
      priority: "urgent",
      dueAt
    });
    await firstStore.createReminder(
      "persist-session",
      "Persisted reminder",
      "Stored across restarts.",
      new Date(Date.now() + 60_000).toISOString(),
      new Date().toISOString()
    );

    const reloadedStore = new FilePersonalDataStore(filePath);
    const savedTask = (await reloadedStore.listTasks("persist-session"))[0];
    assert.equal(savedTask.title, "Persisted task");
    assert.equal(savedTask.priority, "urgent");
    assert.equal(savedTask.dueAt, dueAt);
    assert.equal((await reloadedStore.listReminders("persist-session"))[0].note, "Stored across restarts.");
    assert.equal((await reloadedStore.listTasks("other-session")).length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite memories migrate legacy JSON, persist across restarts, remain scoped, searchable, editable, and deletable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-memory-store-"));
  const filePath = join(directory, "memories.sqlite");
  const legacyPath = join(directory, "legacy-memories.json");
  const legacyId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  await writeFile(legacyPath, JSON.stringify([{
    id: legacyId,
    sessionId: "memory-session",
    content: "The user prefers concise project summaries.",
    tags: ["preference"],
    sourceTaskId: crypto.randomUUID(),
    approved: true,
    createdAt
  }]), "utf8");
  let firstStore: FileMemoryStore | undefined;
  let reloadedStore: FileMemoryStore | undefined;
  try {
    firstStore = new FileMemoryStore(filePath, legacyPath);
    const migrated = await firstStore.get("memory-session", legacyId);
    assert.equal(migrated?.kind, "context");
    assert.equal(migrated?.updatedAt, createdAt);

    const saved = await firstStore.save(
      "memory-session",
      "The project is AgroRover AI, focused on crop monitoring.",
      ["agriculture", "project"],
      crypto.randomUUID(),
      new Date().toISOString(),
      "project"
    );
    assert.equal(saved.approved, true);
    assert.equal((await firstStore.search("memory-session", "AgroRover crop")).length, 1);
    assert.equal((await firstStore.search("other-session", "AgroRover")).length, 0);

    firstStore.close();
    firstStore = undefined;
    reloadedStore = new FileMemoryStore(filePath, legacyPath);
    const memories = await reloadedStore.list("memory-session");
    assert.equal(memories.length, 2);
    assert.ok(memories.some((memory) => memory.id === saved.id));

    const edited = await reloadedStore.update(
      "memory-session",
      saved.id,
      "AgroRover AI develops autonomous crop-monitoring rovers.",
      ["robotics", "project"],
      "project",
      new Date(Date.now() + 1000).toISOString()
    );
    assert.match(edited?.content ?? "", /autonomous crop-monitoring/);
    assert.equal(await reloadedStore.delete("other-session", saved.id), false);
    assert.equal(await reloadedStore.delete("memory-session", saved.id), true);
    assert.equal((await reloadedStore.list("memory-session")).length, 1);
    assert.equal(await reloadedStore.delete("memory-session", legacyId), true);
    reloadedStore.close();
    reloadedStore = undefined;

    const afterDeletion = new FileMemoryStore(filePath, legacyPath);
    assert.equal((await afterDeletion.list("memory-session")).length, 0);
    afterDeletion.close();
  } finally {
    firstStore?.close();
    reloadedStore?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

async function runTask(request: string, plan: AgentPlan) {
  const planner = new FixturePlanner(plan);
  const directory = await mkdtemp(join(tmpdir(), "jarvis-agent-task-"));
  try {
    const engine = new AgentEngine(
      planner,
      createAgentToolRegistry(planner, { artifactDirectory: directory, fetcher: wikipediaFetcher }),
      new InMemoryAgentTaskStore()
    );
    const started = await engine.startTask("test-session", request);
    return await waitForTask(engine, started.id, "completed");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function waitForTask(
  engine: AgentEngine,
  taskId: string,
  expected: "completed" | "failed" | "waiting_for_approval" | "paused" | "cancelled",
  sessionId = "test-session"
) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const task = await engine.getTask(taskId, sessionId);
    assert(task, "Task should remain available in the session.");
    if (task.status === expected) return task;
    if (task.status === "failed" && expected !== "failed") {
      assert.fail(task.error ?? "Task failed unexpectedly.");
    }
    if (task.status === "cancelled" && expected !== "cancelled") assert.fail("Task was cancelled unexpectedly.");
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
  }
  assert.fail(`Task did not reach ${expected} in time.`);
}
