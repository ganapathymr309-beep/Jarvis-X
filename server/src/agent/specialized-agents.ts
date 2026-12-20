import { ToolRegistry } from "./tool-registry.js";
import type { AgentDescriptor, SpecializedAgentId, ToolExecutionContext } from "./types.js";

const builtInDescriptors: AgentDescriptor[] = [
  {
    id: "research",
    name: "Research Agent",
    description: "Searches current sources, retrieves cited pages, and returns source-attributed findings.",
    toolIds: ["web_search", "web_research", "search_wikipedia"]
  },
  {
    id: "productivity",
    name: "Productivity Agent",
    description: "Creates and prioritizes tasks, tracks deadlines, and schedules reminders.",
    toolIds: ["task_management", "reminder_create", "calculate"]
  },
  {
    id: "document",
    name: "Document Agent",
    description: "Prepares user-approved documents and source-preserving PDF reports.",
    toolIds: ["create_document", "create_pdf", "create_research_pdf", "save_note"]
  },
  {
    id: "system",
    name: "System Agent",
    description: "Opens approved applications and provides safe access to explicitly approved local system resources.",
    toolIds: ["file_search", "file_read", "open_file", "get_current_time", "open_application", "close_application", "open_website"]
  },
  {
    id: "memory",
    name: "Memory Agent",
    description: "Retrieves session-approved memories and prior recorded agent task conversations; saves information only after approval.",
    toolIds: ["memory_search", "memory_save"]
  }
];

export class SpecializedAgentRegistry {
  private readonly agents = new Map<string, AgentDescriptor>();
  private readonly toolOwners = new Map<string, string>();
  private readonly runtime = new Map<string, {
    initializationStatus: "INITIALIZING" | "INITIALIZED";
    connectionStatus: "CONNECTED" | "OFFLINE";
    executionStatus: "IDLE" | "RUNNING" | "COMPLETED" | "FAILED";
    lastHeartbeat?: string;
    lastSuccessfulExecution?: string;
    lastError?: string;
  }>();

  constructor(
    private readonly tools: ToolRegistry,
    additionalAgents: AgentDescriptor[] = [],
    private readonly healthCheck?: () => Promise<{ healthy: boolean; error?: string }>
  ) {
    for (const descriptor of [...builtInDescriptors, ...additionalAgents]) {
      if (!/^[a-z][a-z0-9_-]{1,39}$/.test(descriptor.id) || !descriptor.name.trim() || !descriptor.description.trim()) {
        throw new Error("Specialized agents must define a valid ID, name, and description.");
      }
      if (this.agents.has(descriptor.id)) {
        throw new Error(`Specialized agent "${descriptor.id}" is already registered.`);
      }
      const availableTools = descriptor.toolIds.filter((toolId) => tools.has(toolId));
      if (availableTools.length !== descriptor.toolIds.length || availableTools.length === 0) {
        throw new Error(`Specialized agent "${descriptor.id}" must own registered tools.`);
      }
      for (const toolId of availableTools) {
        if (this.toolOwners.has(toolId)) throw new Error(`Tool "${toolId}" is already assigned to an agent.`);
        this.toolOwners.set(toolId, descriptor.id);
      }
      this.agents.set(descriptor.id, { ...descriptor, toolIds: availableTools });
      this.runtime.set(descriptor.id, {
        initializationStatus: "INITIALIZING",
        connectionStatus: "OFFLINE",
        executionStatus: "IDLE"
      });
    }
  }

  describe() {
    return Array.from(this.agents.values(), (descriptor) => ({ ...descriptor, toolIds: [...descriptor.toolIds] }));
  }

  async describeStatus(healthOverride?: { healthy: boolean; error?: string }) {
    let health: { healthy: boolean; error?: string };
    try {
      health = healthOverride ?? (this.healthCheck
        ? await this.healthCheck()
        : { healthy: false, error: "No provider health check configured." });
    } catch (error) {
      health = { healthy: false, error: error instanceof Error ? error.message : "Health check failed." };
    }
    const heartbeat = new Date().toISOString();

    return Array.from(this.agents.values(), (descriptor) => {
      const runtime = this.runtime.get(descriptor.id)!;
      runtime.initializationStatus = "INITIALIZED";
      runtime.connectionStatus = health.healthy ? "CONNECTED" : "OFFLINE";
      runtime.lastHeartbeat = heartbeat;
      if (health.healthy) runtime.lastError = undefined;
      else runtime.lastError = health.error;
      return {
        ...descriptor,
        toolIds: [...descriptor.toolIds],
        status: health.healthy ? "connected" : "failed",
        ...runtime,
        lastError: runtime.lastError
      };
    });
  }

  agentForTool(toolId: string): SpecializedAgentId {
    const agentId = this.findAgentForTool(toolId);
    if (!agentId) {
      throw new Error(`No specialized agent is registered for tool "${toolId}".`);
    }
    return agentId;
  }

  findAgentForTool(toolId: string) {
    const agentId = this.toolOwners.get(toolId);
    return agentId && this.tools.has(toolId) ? agentId : undefined;
  }

  assertCanHandle(agentId: SpecializedAgentId, toolId: string) {
    const descriptor = this.agents.get(agentId);
    if (!descriptor || !descriptor.toolIds.includes(toolId) || !this.tools.has(toolId)) {
      throw new Error(`Agent "${agentId}" is not authorized to execute tool "${toolId}".`);
    }
    return descriptor;
  }

  async execute(
    agentId: SpecializedAgentId,
    toolId: string,
    input: unknown,
    context: ToolExecutionContext
  ) {
    this.assertCanHandle(agentId, toolId);
    const runtime = this.runtime.get(agentId);
    if (runtime) runtime.executionStatus = "RUNNING";
    try {
      const result = await this.tools.execute(toolId, input, context);
      if (runtime) {
        runtime.executionStatus = "COMPLETED";
        runtime.lastSuccessfulExecution = new Date().toISOString();
        runtime.lastError = undefined;
      }
      return result;
    } catch (error) {
      if (runtime) {
        runtime.executionStatus = "FAILED";
        runtime.lastError = error instanceof Error ? error.message : "Agent execution failed.";
      }
      throw error;
    }
  }
}
