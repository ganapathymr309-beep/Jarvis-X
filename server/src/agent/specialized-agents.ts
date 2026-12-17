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
    description: "Searches and reads only explicitly approved local directories and provides safe read-only system information.",
    toolIds: ["file_search", "file_read", "get_current_time"]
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

  constructor(private readonly tools: ToolRegistry, additionalAgents: AgentDescriptor[] = []) {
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
    }
  }

  describe() {
    return Array.from(this.agents.values(), (descriptor) => ({ ...descriptor, toolIds: [...descriptor.toolIds] }));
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

  execute(
    agentId: SpecializedAgentId,
    toolId: string,
    input: unknown,
    context: ToolExecutionContext
  ) {
    this.assertCanHandle(agentId, toolId);
    return this.tools.execute(toolId, input, context);
  }
}
