import { z } from "zod";
import type { ToolDescriptor, ToolExecutionContext } from "./types.js";

export type AgentTool = {
  descriptor: ToolDescriptor;
  schema: z.ZodType;
  retrySafe: boolean;
  execute: (input: unknown, context: ToolExecutionContext) => Promise<unknown>;
  prepareForApproval?: (input: unknown, context: ToolExecutionContext) => Promise<Record<string, unknown>>;
  approvalDetail?: (input: unknown) => string;
  verify?: (result: unknown, input: unknown) => Promise<boolean>;
};

export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();

  register<TSchema extends z.ZodType>(definition: {
    descriptor: ToolDescriptor;
    schema: TSchema;
    retrySafe: boolean;
    execute: (input: z.output<TSchema>, context: ToolExecutionContext) => Promise<unknown>;
    prepareForApproval?: (input: z.output<TSchema>, context: ToolExecutionContext) => Promise<Record<string, unknown>>;
    approvalDetail?: (input: z.output<TSchema>) => string;
    verify?: (result: unknown, input: z.output<TSchema>) => Promise<boolean>;
  }) {
    if (this.tools.has(definition.descriptor.id)) {
      throw new Error(`Agent tool "${definition.descriptor.id}" is already registered.`);
    }
    if (Array.from(this.tools.values()).some((tool) =>
      tool.descriptor.name.toLowerCase() === definition.descriptor.name.toLowerCase()
    )) {
      throw new Error(`Agent tool name "${definition.descriptor.name}" is already registered.`);
    }
    if (!definition.descriptor.name.trim() || definition.descriptor.permissionRequirements.length === 0) {
      throw new Error("Agent tools must define a name and explicit permission requirements.");
    }

    const tool: AgentTool = {
      descriptor: definition.descriptor,
      schema: definition.schema,
      retrySafe: definition.retrySafe,
      execute: (input, context) => definition.execute(definition.schema.parse(input), context),
      ...(definition.prepareForApproval
        ? { prepareForApproval: (input: unknown, context: ToolExecutionContext) => definition.prepareForApproval!(definition.schema.parse(input), context) }
        : {}),
      ...(definition.approvalDetail
        ? { approvalDetail: (input: unknown) => definition.approvalDetail!(definition.schema.parse(input)) }
        : {}),
      ...(definition.verify
        ? { verify: (result: unknown, input: unknown) => definition.verify!(result, definition.schema.parse(input)) }
        : {})
    };
    this.tools.set(definition.descriptor.id, tool);
    return this;
  }

  get(toolId: string) {
    const tool = this.tools.get(toolId);
    if (!tool) throw new Error(`The requested tool "${toolId}" is not registered.`);
    return tool;
  }

  has(toolId: string) {
    return this.tools.has(toolId);
  }

  describe() {
    return Array.from(this.tools.values(), (tool) => tool.descriptor);
  }

  async execute(toolId: string, input: unknown, context: ToolExecutionContext) {
    const tool = this.get(toolId);
    const parsed = tool.schema.safeParse(input);
    if (!parsed.success) {
      throw new Error(`Invalid input for ${tool.descriptor.name}: ${parsed.error.issues[0]?.message || "check the tool arguments."}`);
    }
    return tool.execute(parsed.data, context);
  }
}
