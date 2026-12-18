import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { AgentTask } from "./types.js";

export interface AgentTaskStore {
  loadAll(): Promise<AgentTask[]>;
  saveAll(tasks: AgentTask[]): Promise<void>;
}

export class FileAgentTaskStore implements AgentTaskStore {
  constructor(private readonly filePath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../data/agent-tasks.json")) {}

  async loadAll() {
    let contents: string;
    try {
      contents = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }

    const parsed = z.array(agentTaskSchema).safeParse(JSON.parse(contents) as unknown);
    if (!parsed.success) throw new Error("Persisted agent task data is invalid; inspect data/agent-tasks.json before continuing.");
    return parsed.data as AgentTask[];
  }

  async saveAll(tasks: AgentTask[]) {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, JSON.stringify(tasks), { encoding: "utf8", flag: "wx" });
      await rename(temporaryPath, this.filePath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }
}

export class InMemoryAgentTaskStore implements AgentTaskStore {
  private tasks: AgentTask[] = [];

  async loadAll() {
    return structuredClone(this.tasks);
  }

  async saveAll(tasks: AgentTask[]) {
    this.tasks = structuredClone(tasks);
  }
}

const agentTaskSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().min(1).max(128),
  provider: z.enum(["ollama", "openrouter"]).optional(),
  conversationHistory: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().max(8000)
  }).strict()).max(20).optional(),
  requestId: z.string().uuid().optional(),
  request: z.string().min(1).max(12000),
  title: z.string().min(1).max(200),
  status: z.enum(["planning", "running", "waiting_for_approval", "paused", "completed", "failed", "cancelled"]),
  steps: z.array(z.object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(200),
    toolId: z.string().min(1).max(80),
    agentId: z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/).optional(),
    input: z.record(z.string(), z.unknown()),
    status: z.enum(["pending", "running", "waiting_for_approval", "completed", "failed", "skipped"]),
    attempts: z.number().int().min(0),
    approved: z.boolean().optional(),
    preparedForApproval: z.boolean().optional(),
    result: z.unknown().optional(),
    error: z.string().max(2000).optional(),
    approval: z.object({
      id: z.string(),
      taskId: z.string().uuid(),
      stepId: z.string(),
      title: z.string(),
      detail: z.string(),
      preview: z.string().max(12000).optional(),
      status: z.literal("pending")
    }).optional(),
    startedAt: z.string().datetime().optional(),
    completedAt: z.string().datetime().optional()
  })),
  currentStepId: z.string().optional(),
  controlRequest: z.enum(["pause", "cancel"]).optional(),
  progress: z.number().min(0).max(100),
  activity: z.array(z.object({
    id: z.string().uuid(),
    title: z.string(),
    detail: z.string(),
    state: z.string(),
    agentId: z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/).optional(),
    at: z.string().datetime()
  })),
  previousInteractionId: z.string().max(256).optional(),
  finalResponse: z.string().max(12000).optional(),
  interactionId: z.string().max(256).optional(),
  error: z.string().max(2000).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
});

function isMissingFile(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
