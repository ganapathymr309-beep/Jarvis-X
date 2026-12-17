import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const defaultStorePath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../data/agent-personal-data.json");

export type ManagedTaskStatus = "open" | "in_progress" | "completed";
export type TaskPriority = "low" | "normal" | "high" | "urgent";

export type ManagedTask = {
  id: string;
  sessionId: string;
  title: string;
  description?: string;
  priority: TaskPriority;
  dueAt?: string;
  status: ManagedTaskStatus;
  createdAt: string;
  updatedAt: string;
};

export type Reminder = {
  id: string;
  sessionId: string;
  title: string;
  note?: string;
  remindAt: string;
  createdAt: string;
};

export interface PersonalDataStore {
  listTasks(sessionId: string): Promise<ManagedTask[]>;
  createTask(
    sessionId: string,
    title: string,
    description: string | undefined,
    at: string,
    options?: { priority?: TaskPriority; dueAt?: string }
  ): Promise<ManagedTask>;
  updateTask(
    sessionId: string,
    taskId: string,
    update: { title?: string; description?: string; priority?: TaskPriority; dueAt?: string; status?: ManagedTaskStatus },
    at: string
  ): Promise<ManagedTask | undefined>;
  listReminders(sessionId: string): Promise<Reminder[]>;
  createReminder(
    sessionId: string,
    title: string,
    note: string | undefined,
    remindAt: string,
    at: string
  ): Promise<Reminder>;
}

type PersonalDataState = {
  tasks: ManagedTask[];
  reminders: Reminder[];
};

const emptyState = (): PersonalDataState => ({ tasks: [], reminders: [] });

const persistedStateSchema = z.object({
  tasks: z.array(z.object({
    id: z.string().uuid(),
    sessionId: z.string().min(1).max(128),
    title: z.string().min(1).max(160),
    description: z.string().max(2000).optional(),
    priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
    dueAt: z.string().datetime({ offset: true }).optional(),
    status: z.enum(["open", "in_progress", "completed"]),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime()
  }).strict()).max(5000),
  reminders: z.array(z.object({
    id: z.string().uuid(),
    sessionId: z.string().min(1).max(128),
    title: z.string().min(1).max(160),
    note: z.string().max(1000).optional(),
    remindAt: z.string().datetime(),
    createdAt: z.string().datetime()
  }).strict()).max(5000)
}).strict();

export class JsonPersonalDataStore implements PersonalDataStore {
  private readonly filePath?: string;
  private readonly ready: Promise<void>;
  private queue: Promise<void> = Promise.resolve();
  private state = emptyState();

  constructor(filePath?: string) {
    this.filePath = filePath ? resolve(filePath) : undefined;
    this.ready = this.load();
  }

  async listTasks(sessionId: string) {
    await this.waitForWrites();
    return structuredClone(this.state.tasks
      .filter((task) => task.sessionId === sessionId)
      .sort((left, right) => taskPriorityOrder(left.priority) - taskPriorityOrder(right.priority) ||
        (left.dueAt ?? "9999").localeCompare(right.dueAt ?? "9999") ||
        right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, 100));
  }

  async createTask(
    sessionId: string,
    title: string,
    description: string | undefined,
    at: string,
    options: { priority?: TaskPriority; dueAt?: string } = {}
  ) {
    return this.mutate((state) => {
      const task: ManagedTask = {
        id: randomUUID(),
        sessionId,
        title,
        ...(description ? { description } : {}),
        priority: options.priority ?? "normal",
        ...(options.dueAt ? { dueAt: options.dueAt } : {}),
        status: "open",
        createdAt: at,
        updatedAt: at
      };
      state.tasks.push(task);
      return task;
    });
  }

  async updateTask(
    sessionId: string,
    taskId: string,
    update: { title?: string; description?: string; priority?: TaskPriority; dueAt?: string; status?: ManagedTaskStatus },
    at: string
  ) {
    return this.mutate((state) => {
      const task = state.tasks.find((item) => item.id === taskId && item.sessionId === sessionId);
      if (!task) return undefined;
      if (update.title !== undefined) task.title = update.title;
      if (update.description !== undefined) task.description = update.description;
      if (update.priority !== undefined) task.priority = update.priority;
      if (update.dueAt !== undefined) task.dueAt = update.dueAt;
      if (update.status !== undefined) task.status = update.status;
      task.updatedAt = at;
      return task;
    });
  }

  async listReminders(sessionId: string) {
    await this.waitForWrites();
    return structuredClone(this.state.reminders
      .filter((reminder) => reminder.sessionId === sessionId)
      .sort((left, right) => left.remindAt.localeCompare(right.remindAt))
      .slice(0, 100));
  }

  async createReminder(sessionId: string, title: string, note: string | undefined, remindAt: string, at: string) {
    return this.mutate((state) => {
      const reminder: Reminder = {
        id: randomUUID(),
        sessionId,
        title,
        ...(note ? { note } : {}),
        remindAt,
        createdAt: at
      };
      state.reminders.push(reminder);
      return reminder;
    });
  }

  private async waitForWrites() {
    await this.ready;
    await this.queue;
  }

  private async mutate<T>(change: (state: PersonalDataState) => T): Promise<T> {
    await this.ready;
    const operation = this.queue.then(async () => {
      const previous = structuredClone(this.state);
      const result = change(this.state);
      try {
        await this.persist();
        return result;
      } catch (error) {
        this.state = previous;
        throw error;
      }
    });
    this.queue = operation.then(() => undefined, () => undefined);
    return structuredClone(await operation);
  }

  private async load() {
    if (!this.filePath) return;
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw) as unknown;
    } catch {
      throw new Error("Persisted JARVIS task and reminder data is not valid JSON.");
    }
    const parsed = persistedStateSchema.safeParse(parsedJson);
    if (!parsed.success) throw new Error("Persisted JARVIS task and reminder data is invalid.");
    this.state = {
      tasks: parsed.data.tasks.map((task) => ({ ...task, priority: task.priority ?? "normal" })),
      reminders: parsed.data.reminders
    };
  }

  private async persist() {
    if (!this.filePath) return;
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, JSON.stringify(this.state), { encoding: "utf8", flag: "wx" });
      await rename(temporaryPath, this.filePath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }
}

function taskPriorityOrder(priority: TaskPriority) {
  return priority === "urgent" ? 0 : priority === "high" ? 1 : priority === "normal" ? 2 : 3;
}

export class FilePersonalDataStore extends JsonPersonalDataStore {
  constructor(filePath = defaultStorePath) {
    super(filePath);
  }
}

export class InMemoryPersonalDataStore extends JsonPersonalDataStore {
  constructor() {
    super();
  }
}
