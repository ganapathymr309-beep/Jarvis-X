import { randomUUID } from "node:crypto";
import { resolveApplicationIdFromName } from "../desktop-action-engine.js";
import type { AgentTaskStore } from "./store.js";
import { SpecializedAgentRegistry } from "./specialized-agents.js";
import { ToolRegistry } from "./tool-registry.js";
import type {
  AgentAI,
  AgentActivity,
  AgentApproval,
  AIProviderId,
  AgentMissionState,
  AgentPlan,
  AgentStep,
  AgentTask,
  AgentTaskStatus,
  ConversationMessage,
  SpecializedAgentId,
  ToolExecutionContext
} from "./types.js";

const MAX_ACTIVE_TASKS_PER_SESSION = 3;
const MAX_PLAN_STEPS = 8;
const MAX_TOOL_RETRIES = 1;

export class AgentEngineError extends Error {
  readonly httpStatus: number;
  readonly code: string;

  constructor(code: string, message: string, httpStatus: number) {
    super(message);
    this.name = "AgentEngineError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class AgentEngine {
  private readonly tasks = new Map<string, AgentTask>();
  private readonly specializedAgents: SpecializedAgentRegistry;
  private persistenceQueue: Promise<void> = Promise.resolve();
  private readonly ready: Promise<void>;

  constructor(
    private readonly ai: AgentAI,
    private readonly tools: ToolRegistry,
    private readonly store: AgentTaskStore,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly makeId: () => string = randomUUID,
    specializedAgents?: SpecializedAgentRegistry
  ) {
    this.specializedAgents = specializedAgents ?? new SpecializedAgentRegistry(tools);
    this.ready = this.restore();
  }

  async startTask(
    sessionId: string,
    request: string,
    previousInteractionId?: string,
    requestId?: string,
    provider: AIProviderId = "ollama",
    conversationHistory: ConversationMessage[] = [],
    model?: string
  ) {
    await this.ready;
    const normalizedRequest = normalizeRequest(request);
    if (requestId) {
      const requestMatch = Array.from(this.tasks.values()).find((task) =>
        task.sessionId === sessionId && task.requestId === requestId
      );
      if (requestMatch) {
        if (
          normalizeRequest(requestMatch.request) !== normalizedRequest ||
          (requestMatch.provider ?? "openrouter") !== provider ||
          requestMatch.model !== model
        ) {
          throw new AgentEngineError("AGENT_REQUEST_ID_REUSED", "This request ID was already used for a different message or provider.", 409);
        }
        return this.copy(requestMatch);
      }
    }

    const existing = Array.from(this.tasks.values()).find((task) =>
      task.sessionId === sessionId &&
      (task.provider ?? "openrouter") === provider &&
      task.model === model &&
      isActive(task.status) &&
      normalizeRequest(task.request) === normalizedRequest
    );
    if (existing) return this.copy(existing);

    const activeCount = Array.from(this.tasks.values()).filter((task) =>
      task.sessionId === sessionId && isActive(task.status)
    ).length;
    if (activeCount >= MAX_ACTIVE_TASKS_PER_SESSION) {
      throw new AgentEngineError("AGENT_TASK_LIMIT", "This session already has three active tasks. Finish or cancel one before starting another.", 429);
    }

    const at = this.now();
    const task: AgentTask = {
      id: this.makeId(),
      sessionId,
      provider,
      ...(model ? { model } : {}),
      conversationHistory: conversationHistory.slice(-12).map((message) => ({
        ...message,
        content: message.content.slice(-1000)
      })),
      ...(requestId ? { requestId } : {}),
      request,
      title: "Planning task",
      status: "planning",
      steps: [],
      progress: 0,
      activity: [this.activity("Task planning started.", "planning")],
      createdAt: at,
      updatedAt: at,
      ...(previousInteractionId ? { previousInteractionId } : {})
    };
    this.tasks.set(task.id, task);
    await this.persist();
    void this.run(task.id).catch((error: unknown) => {
      console.error("[agent] Background task failed to persist", { taskId: task.id, error: readableError(error) });
    });
    return this.copy(task);
  }

  async getTask(taskId: string, sessionId: string) {
    await this.ready;
    const task = this.tasks.get(taskId);
    return task?.sessionId === sessionId ? this.copy(task) : undefined;
  }

  async listTasks(sessionId: string) {
    await this.ready;
    return Array.from(this.tasks.values())
      .filter((task) => task.sessionId === sessionId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, 20)
      .map((task) => this.copy(task));
  }

  async resolveApproval(taskId: string, sessionId: string, stepId: string, action: "approve" | "reject") {
    await this.ready;
    const task = this.tasks.get(taskId);
    if (!task || task.sessionId !== sessionId) return undefined;
    const step = task.steps.find((item) => item.id === stepId);
    if (task.status !== "waiting_for_approval" || step?.status !== "waiting_for_approval" || !step.approval) {
      throw new AgentEngineError("AGENT_APPROVAL_NOT_PENDING", "This task step is no longer waiting for approval.", 409);
    }

    const approvalTitle = step.approval.title;
    delete step.approval;
    if (action === "reject") {
      step.status = "failed";
      step.error = "The operator rejected this action.";
      step.completedAt = this.now();
      task.status = "failed";
      task.error = `${approvalTitle} was rejected. No file was created.`;
      task.currentStepId = step.id;
      this.skipPendingSteps(task);
      this.recordActivity(task, "Action rejected", `${step.title} was rejected. No file was created.`, "failed");
      this.updateTask(task);
      await this.persist();
      return this.copy(task);
    }

    step.status = "pending";
    step.approved = true;
    task.status = "running";
    task.error = undefined;
    task.currentStepId = step.id;
    this.recordActivity(task, "Action approved", `${step.title} approved; execution is starting.`, "running");
    this.updateTask(task);
    await this.persist();
    void this.run(task.id).catch((error: unknown) => {
      console.error("[agent] Background task failed to persist", { taskId: task.id, error: readableError(error) });
    });
    return this.copy(task);
  }

  async controlTask(taskId: string, sessionId: string, action: "pause" | "resume" | "cancel") {
    await this.ready;
    const task = this.tasks.get(taskId);
    if (!task || task.sessionId !== sessionId) return undefined;

    if (action === "resume") {
      if (task.status !== "paused") {
        throw new AgentEngineError("AGENT_TASK_NOT_PAUSED", "Only a paused task can be resumed.", 409);
      }
      task.status = "running";
      task.error = undefined;
      this.recordActivity(task, "Task resumed", "Execution is continuing from the next pending step.", "running");
      this.updateTask(task);
      await this.persist();
      void this.run(task.id).catch((error: unknown) => {
        console.error("[agent] Background task failed to persist", { taskId: task.id, error: readableError(error) });
      });
      return this.copy(task);
    }

    if (action === "pause") {
      if (task.status !== "planning" && task.status !== "running") {
        throw new AgentEngineError("AGENT_TASK_NOT_PAUSABLE", "Only a planning or running task can be paused.", 409);
      }
      if (task.controlRequest) {
        throw new AgentEngineError("AGENT_TASK_CONTROL_PENDING", "A task control request is already pending.", 409);
      }
      task.controlRequest = "pause";
      this.recordActivity(task, "Pause requested", "The current operation will finish before the task pauses.", "pending");
      this.updateTask(task);
      await this.persist();
      return this.copy(task);
    }

    if (task.status === "completed" || task.status === "failed" || task.status === "cancelled") {
      throw new AgentEngineError("AGENT_TASK_NOT_CANCELLABLE", "This task has already finished.", 409);
    }
    if (task.controlRequest) {
      throw new AgentEngineError("AGENT_TASK_CONTROL_PENDING", "A task control request is already pending.", 409);
    }
    if (task.status === "paused" || task.status === "waiting_for_approval") {
      this.cancel(task);
      await this.persist();
      return this.copy(task);
    }

    task.controlRequest = "cancel";
    this.recordActivity(task, "Cancellation requested", "The current operation will finish before the task is cancelled.", "pending");
    this.updateTask(task);
    await this.persist();
    return this.copy(task);
  }

  async status(sessionId: string, healthOverride?: { healthy: boolean; error?: string }) {
    const tasks = await this.listTasks(sessionId);
    const currentTask = tasks.find((task) => isActive(task.status)) ?? tasks[0];
    const allActivity = tasks.flatMap((task) => task.activity.map((item) => ({ ...item, taskTitle: task.title })))
      .sort((left, right) => right.at.localeCompare(left.at))
      .slice(0, 12);
    const tools = tasks.flatMap((task) => task.steps
      .filter((step) => step.attempts > 0 || step.status !== "pending")
      .map((step) => ({
        id: `${task.id}:${step.id}`,
        taskTitle: task.title,
        toolId: step.toolId,
        name: step.title,
        status: step.status,
        at: step.completedAt ?? step.startedAt ?? task.updatedAt,
        result: step.result,
        error: step.error
      })))
      .sort((left, right) => right.at.localeCompare(left.at))
      .slice(0, 8);
    const approvals: AgentApproval[] = tasks.flatMap((task) => task.steps
      .flatMap((step) => step.approval ? [step.approval] : []));
    const healthSnapshots = await this.specializedAgents.describeStatus(healthOverride);
    const agents: AgentMissionState[] = healthSnapshots.map((descriptor) => {
      const assigned = tasks.flatMap((task) => task.steps
        .filter((step) => step.agentId === descriptor.id)
        .map((step) => ({ task, step })))
        .sort((left, right) =>
          (right.step.completedAt ?? right.step.startedAt ?? right.task.updatedAt)
            .localeCompare(left.step.completedAt ?? left.step.startedAt ?? left.task.updatedAt)
        );
      const active = assigned.filter(({ task, step }) => isActive(task.status) &&
        (step.status === "pending" || step.status === "running" || step.status === "waiting_for_approval"));
      const last = assigned[0];
      const executionStatus = active[0]?.step.status === "running"
        ? "RUNNING"
        : descriptor.executionStatus === "FAILED"
          ? "FAILED"
          : last?.step.status === "failed"
            ? "FAILED"
          : last?.step.status === "completed"
            ? "COMPLETED"
            : "IDLE";
      return {
        ...descriptor,
        status: descriptor.connectionStatus === "CONNECTED" ? "connected" : "failed",
        executionStatus,
        assignedTasks: active.slice(0, 4).map(({ task, step }) => ({
          taskId: task.id,
          taskTitle: task.title,
          stepId: step.id,
          stepTitle: step.title,
          status: step.status
        })),
        ...(last?.step.result !== undefined ? { recentOutput: summarizeAgentOutput(last.step.result) } : {}),
        ...(last?.step.error ? { recentError: last.step.error } : {}),
        ...(last ? { updatedAt: last.step.completedAt ?? last.step.startedAt ?? last.task.updatedAt } : {}),
        completedCount: assigned.filter(({ step }) => step.status === "completed").length,
        failedCount: assigned.filter(({ step }) => step.status === "failed").length
      };
    });
    const healthyAgentCount = agents.filter((agent) =>
      agent.initializationStatus === "INITIALIZED" &&
      agent.connectionStatus === "CONNECTED"
    ).length;
    const activeTaskExists = tasks.some((task) => task.status === "planning" || task.status === "running");
    const hasInitializationFailure = agents.some((agent) => agent.initializationStatus !== "INITIALIZED");
    const agentStatus = agents.length === 0 || healthyAgentCount === 0
      ? "Failed"
      : hasInitializationFailure
        ? "Initializing"
        : healthyAgentCount < agents.length
          ? "Partial failure"
          : activeTaskExists
            ? "Running"
            : "Connected";

    return {
      agent: agentStatus,
      currentTask: currentTask?.title ?? "No active mission",
      progress: currentTask?.progress ?? 0,
      currentStep: currentTask?.steps.find((step) => step.id === currentTask.currentStepId)?.title,
      activity: allActivity.map(({ taskTitle, ...item }) => ({
        ...item,
        detail: `${taskTitle}: ${item.detail}`
      })),
      agents,
      tools,
      approvals,
      tasks
    };
  }

  private async restore() {
    const stored = await this.store.loadAll();
    let changed = false;
    for (const task of stored) {
      for (const step of task.steps) {
        const agentId = step.agentId ?? this.specializedAgents.findAgentForTool(step.toolId);
        if (!step.agentId && agentId) {
          step.agentId = agentId;
          changed = true;
        }
      }
      if (task.status === "planning" || task.status === "running") {
        const runningStep = task.steps.find((step) => step.status === "running");
        if (runningStep) {
          runningStep.status = "failed";
          runningStep.error = "The server restarted while this tool was running. Inspect prior results before retrying.";
          runningStep.completedAt = this.now();
        }
        task.status = "failed";
        delete task.controlRequest;
        task.error = "The server restarted before this task could finish. Review the recorded steps and start a new task if needed.";
        task.progress = calculateProgress(task.steps);
        task.updatedAt = this.now();
        task.activity.push(this.activity("Task interrupted", task.error, "failed"));
        changed = true;
      }
      this.tasks.set(task.id, task);
    }
    if (changed) await this.persist();
  }

  private async run(taskId: string) {
    await this.ready;
    const task = this.tasks.get(taskId);
    if (!task || !isActive(task.status)) return;

    try {
      if (task.status === "planning") {
        const desktopRequest = parseDesktopCommandRequest(task.request);
        if (desktopRequest?.kind === "open_application" && this.tools.has("open_application")) {
          if (!desktopRequest.applicationId) {
            task.status = "failed";
            task.error = `Application "${desktopRequest.requestedName}" is not in the approved desktop application registry.`;
            task.finalResponse = task.error;
            task.progress = 100;
            task.currentStepId = undefined;
            this.recordActivity(task, "Desktop action rejected", task.error, "failed");
            this.updateTask(task);
            await this.persist();
            return;
          }
          const applicationId = desktopRequest.applicationId;
          const plan: AgentPlan = {
            title: `Open ${applicationId}`,
            steps: [{
              id: "open-application",
              title: `Open ${applicationId}`,
              agentId: "system",
              toolId: "open_application",
              input: { applicationId }
            }],
            interactionId: randomUUID()
          };
          this.applyPlan(task, plan);
          task.previousInteractionId = plan.interactionId ?? task.previousInteractionId;
          task.status = "running";
          this.recordActivity(task, "Plan ready", "1 execution step planned.", "running");
          this.updateTask(task);
          await this.persist();
        } else if (desktopRequest?.kind === "close_application" && this.tools.has("close_application")) {
          if (!desktopRequest.applicationId) {
            task.status = "failed";
            task.error = `Application "${desktopRequest.requestedName}" is not in the approved desktop application registry.`;
            task.finalResponse = task.error;
            task.progress = 100;
            this.recordActivity(task, "Desktop action rejected", task.error, "failed");
            this.updateTask(task);
            await this.persist();
            return;
          }
          const plan: AgentPlan = {
            title: `Close ${desktopRequest.applicationId}`,
            steps: [{ id: "close-application", title: `Close ${desktopRequest.applicationId}`, agentId: "system", toolId: "close_application", input: { applicationId: desktopRequest.applicationId } }],
            interactionId: randomUUID()
          };
          this.applyPlan(task, plan);
          task.previousInteractionId = plan.interactionId ?? plan.interactionId;
          task.status = "running";
          this.recordActivity(task, "Plan ready", "1 close execution step planned.", "running");
          this.updateTask(task);
          await this.persist();
        } else if (desktopRequest?.kind === "open_website" && this.tools.has("open_website")) {
          const plan: AgentPlan = {
            title: `Open ${desktopRequest.url}`,
            steps: [{ id: "open-website", title: `Open ${desktopRequest.url}`, agentId: "system", toolId: "open_website", input: { url: desktopRequest.url, ...(desktopRequest.browserId ? { browserId: desktopRequest.browserId } : {}) } }],
            interactionId: randomUUID()
          };
          this.applyPlan(task, plan);
          task.previousInteractionId = plan.interactionId ?? plan.interactionId;
          task.status = "running";
          this.recordActivity(task, "Plan ready", "1 website execution step planned.", "running");
          this.updateTask(task);
          await this.persist();
        } else {
          if (isDirectConversation(task.request)) {
          const result = await this.ai.generateTaskResponse(
            task.request,
            [],
            task.previousInteractionId,
            task.id,
            task.provider ?? "openrouter",
            task.conversationHistory,
            task.model
          );
          if (!result.reply.trim() || !result.interactionId) {
            throw new Error("The conversational response could not be verified.");
          }
          if (await this.applyControlRequest(task)) return;
          task.finalResponse = result.reply;
          task.interactionId = result.interactionId;
          task.status = "completed";
          task.progress = 100;
          task.currentStepId = undefined;
          this.recordActivity(task, "Conversation completed", "Answered directly without task planning or tool execution.", "completed");
          this.updateTask(task);
          await this.persist();
          return;
          }
          const tools = this.tools.describe().map((tool) => ({
            ...tool,
            agentId: this.specializedAgents.agentForTool(tool.id)
          }));
          const plan = await this.ai.planTask(
            task.request,
            tools,
            task.previousInteractionId,
            task.id,
            task.provider ?? "openrouter",
            task.conversationHistory,
            (candidate) => this.validatePlan(candidate),
            task.model
          );
          this.applyPlan(task, plan);
          task.previousInteractionId = plan.interactionId ?? task.previousInteractionId;
          task.status = "running";
          this.recordActivity(task, "Plan ready", `${task.steps.length} execution step${task.steps.length === 1 ? "" : "s"} planned.`, "running");
          this.updateTask(task);
          await this.persist();
          if (task.steps.length === 0 && plan.response?.trim()) {
            task.finalResponse = plan.response.trim();
            task.interactionId = plan.interactionId;
            task.status = "completed";
            task.progress = 100;
            task.currentStepId = undefined;
            this.recordActivity(task, "Task completed", "The response was provided directly by the task planner.", "completed");
            this.updateTask(task);
            await this.persist();
            return;
          }
        }
      }

      for (const step of task.steps) {
        if (await this.applyControlRequest(task)) return;
        if (step.status === "completed") continue;
        if (step.status === "failed" || step.status === "skipped") {
          throw new Error(`Execution stopped at "${step.title}".`);
        }

        step.input = resolveStepReferences(step.input, task.steps);
        const tool = this.tools.get(step.toolId);
        const agentId = step.agentId ?? this.specializedAgents.agentForTool(step.toolId);
        const agent = this.specializedAgents.assertCanHandle(agentId, step.toolId);
        const context = this.executionContext(task);
        task.currentStepId = step.id;

        if (tool.descriptor.requiresApproval && !step.approved) {
          if (!step.preparedForApproval && tool.prepareForApproval) {
            step.input = await tool.prepareForApproval(step.input, context);
            step.preparedForApproval = true;
          }
          if (await this.applyControlRequest(task)) return;
          const parsed = tool.schema.safeParse(step.input);
          if (!parsed.success) throw new Error(`The prepared input for "${step.title}" is invalid.`);
          step.input = parsed.data as Record<string, unknown>;
          step.status = "waiting_for_approval";
          step.approval = {
            id: `${task.id}:${step.id}`,
            taskId: task.id,
            stepId: step.id,
            title: tool.descriptor.name,
            detail: tool.approvalDetail?.(step.input) ?? `Approve ${tool.descriptor.name}.`,
            ...(typeof step.input.content === "string" ? { preview: step.input.content.slice(0, 12_000) } : {}),
            status: "pending"
          };
          task.status = "waiting_for_approval";
          this.recordActivity(task, "Approval required", step.approval.detail, "pending");
          this.updateTask(task);
          await this.persist();
          return;
        }

        step.status = "running";
        step.startedAt = this.now();
        step.error = undefined;
        this.recordActivity(task, `${agent.name} started work`, `${tool.descriptor.name} is executing for "${task.title}".`, "running", agentId);
        this.updateTask(task);
        await this.persist();

        let completed = false;
        while (!completed) {
          step.attempts += 1;
          await this.persist();
          try {
            const result = await this.specializedAgents.execute(agentId, step.toolId, step.input, this.executionContext(task));
            if (tool.verify && !await tool.verify(result, step.input)) {
              throw new Error(`${tool.descriptor.name} returned a result that could not be verified.`);
            }
            step.result = limitResultSize(result);
            step.status = "completed";
            step.completedAt = this.now();
            step.error = undefined;
            task.progress = calculateProgress(task.steps);
            this.recordActivity(
              task,
              `${agent.name} completed work`,
              `${step.title} completed; its result was recorded for the final response.`,
              "completed",
              agentId
            );
            this.updateTask(task);
            await this.persist();
            completed = true;
          } catch (error) {
            if (tool.retrySafe && step.attempts <= MAX_TOOL_RETRIES && !isProviderError(error)) {
              this.recordActivity(task, `${agent.name} retrying`, `${tool.descriptor.name} failed; retrying once.`, "running", agentId);
              await this.persist();
              await delay(250);
              continue;
            }
            step.status = "failed";
            step.error = "The tool could not complete this action.";
            step.completedAt = this.now();
            task.status = "running";
            task.error = undefined;
            this.skipPendingSteps(task);
            task.progress = calculateProgress(task.steps);
            this.recordActivity(
              task,
              `${agent.name} could not complete the action`,
              "JARVIS is preparing a response from the available information.",
              "running",
              agentId
            );
            this.updateTask(task);
            await this.persist();
            await this.respondAfterToolFailure(task, step, error);
            return;
          }
        }
      }

      if (await this.applyControlRequest(task)) return;
      const results = task.steps
        .filter((step) => step.status === "completed")
        .map((step) => ({ stepId: step.id, title: step.title, toolId: step.toolId, result: step.result }));
      const desktopStep = task.steps.find((step) => ["open_application", "close_application", "open_website"].includes(step.toolId));
      if (desktopStep) {
        const desktopResult = desktopStep.result;
        const message = isRecord(desktopResult) && typeof desktopResult.message === "string"
          ? desktopResult.message
          : desktopStep.status === "completed"
            ? "The desktop application launch request completed."
            : "The desktop application could not be launched.";
        task.finalResponse = message;
        task.status = desktopResult && isRecord(desktopResult) && desktopResult.succeeded === false ? "failed" : "completed";
        task.progress = 100;
        task.error = task.status === "failed" ? message : undefined;
        task.currentStepId = undefined;
        this.recordActivity(task, "Desktop action completed", message, "completed");
        this.updateTask(task);
        await this.persist();
        return;
      }
      const final = await this.ai.generateTaskResponse(
        task.request,
        results,
        task.previousInteractionId,
        task.id,
        task.provider ?? "openrouter",
        task.conversationHistory,
        task.model
      );
      if (!final.reply.trim() || !final.interactionId) throw new Error("The final response could not be verified.");
      if (await this.applyControlRequest(task)) return;
      task.finalResponse = final.reply;
      task.interactionId = final.interactionId;
      task.status = "completed";
      task.progress = 100;
      task.error = undefined;
      task.currentStepId = undefined;
      this.recordActivity(task, "Task completed", "All planned steps and the final response completed.", "completed");
      this.updateTask(task);
      await this.persist();
    } catch (error) {
      const message = readableError(error);
      const activeStep = task.steps.find((step) => step.status === "running");
      if (activeStep) {
        activeStep.status = "failed";
        activeStep.error = message;
        activeStep.completedAt = this.now();
      }
      task.status = "failed";
      task.error = message;
      this.skipPendingSteps(task);
      this.recordActivity(task, "Task failed", message, "failed");
      this.updateTask(task);
      await this.persist();
    }
  }

  private async respondAfterToolFailure(task: AgentTask, failedStep: AgentStep, cause: unknown) {
    const results = task.steps
      .filter((step) => step.status === "completed")
      .map((step) => ({ stepId: step.id, title: step.title, toolId: step.toolId, result: step.result }));
    results.push({
      stepId: failedStep.id,
      title: failedStep.title,
      toolId: failedStep.toolId,
      result: {
        status: "failed",
        message: "This tool did not produce a usable result. Explain the limitation naturally, do not reveal internal details, and offer an alternative."
      }
    });

    let response: { reply: string; interactionId: string } | undefined;
    const provider = task.provider ?? "openrouter";
    if (!(provider === "openrouter" && isProviderError(cause))) {
      try {
        response = await this.ai.generateTaskResponse(
          task.request,
          results,
          task.previousInteractionId,
          task.id,
          provider,
          task.conversationHistory,
          task.model
        );
        if (!response.reply.trim() || !response.interactionId) response = undefined;
      } catch (error) {
        console.warn("[agent] Could not prepare a response after tool failure", {
          taskId: task.id,
          stepId: failedStep.id,
          provider,
          errorName: error instanceof Error ? error.name : "UnknownError"
        });
      }
    }

    if (await this.applyControlRequest(task)) return;
    task.finalResponse = response?.reply.trim() ??
      "I couldn't complete that action with the available tool. I can still help with what I know or try a different approach.";
    if (response?.interactionId) task.interactionId = response.interactionId;
    task.status = "failed";
    task.error = "A requested action could not be completed. See JARVIS's response for next steps.";
    task.progress = calculateProgress(task.steps);
    task.currentStepId = failedStep.id;
    this.recordActivity(
      task,
      "JARVIS explained the limitation",
      "A requested tool could not complete; the assistant provided a user-facing response.",
      "failed",
      failedStep.agentId
    );
    this.updateTask(task);
    await this.persist();
  }

  private applyPlan(task: AgentTask, plan: AgentPlan) {
    const validationError = this.validatePlan(plan);
    if (validationError) throw new Error(validationError);
    const ids = new Set<string>();
    const steps: AgentStep[] = plan.steps.map((planned) => {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(planned.id) || ids.has(planned.id)) {
        throw new Error("The task plan contains duplicate or invalid step identifiers.");
      }
      ids.add(planned.id);
      if (!planned.title.trim() || planned.title.length > 200) throw new Error("The task plan contains an invalid step title.");
      const tool = this.tools.get(planned.toolId);
      const parsed = tool.schema.safeParse(planned.input);
      if (!parsed.success) {
        throw new Error(`The planner supplied invalid input for ${tool.descriptor.name}: ${parsed.error.issues[0]?.message || "check the arguments."}`);
      }
      const agentId: SpecializedAgentId = planned.agentId ?? this.specializedAgents.agentForTool(planned.toolId);
      this.specializedAgents.assertCanHandle(agentId, planned.toolId);
      return {
        ...planned,
        agentId,
        input: parsed.data as Record<string, unknown>,
        status: "pending",
        attempts: 0
      };
    });
    task.title = plan.title.trim();
    task.steps = steps;
    task.progress = calculateProgress(steps);
  }

  private validatePlan(plan: AgentPlan) {
    if (!plan || typeof plan.title !== "string" || !plan.title.trim() || plan.title.length > 200 ||
      !Array.isArray(plan.steps) || plan.steps.length > MAX_PLAN_STEPS) {
      return "The task planner returned an invalid plan.";
    }
    const ids = new Set<string>();
    for (const planned of plan.steps) {
      if (!planned || typeof planned.id !== "string" ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(planned.id) || ids.has(planned.id)) {
        return "The task plan contains duplicate or invalid step identifiers.";
      }
      ids.add(planned.id);
      if (typeof planned.title !== "string" || !planned.title.trim() || planned.title.length > 200) {
        return "The task plan contains an invalid step title.";
      }
      if (typeof planned.toolId !== "string" || !this.tools.has(planned.toolId)) {
        return `The task plan references tool "${String(planned.toolId)}" that is not registered.`;
      }
      const tool = this.tools.get(planned.toolId);
      const parsed = tool.schema.safeParse(planned.input);
      if (!parsed.success) {
        return `The planner supplied invalid input for ${tool.descriptor.name}: ${parsed.error.issues[0]?.message || "check the arguments."}`;
      }
      const agentId: SpecializedAgentId = planned.agentId ?? this.specializedAgents.findAgentForTool(planned.toolId) ?? "";
      try {
        this.specializedAgents.assertCanHandle(agentId, planned.toolId);
      } catch {
        return `The task plan assigns "${planned.toolId}" to an agent that is not authorized: "${agentId}".`;
      }
    }
    return undefined;
  }

  private executionContext(task: AgentTask): ToolExecutionContext {
    return {
      taskId: task.id,
      sessionId: task.sessionId,
      request: task.request,
      provider: task.provider ?? "openrouter",
      conversationHistory: task.conversationHistory,
      previousResults: task.steps
        .filter((step) => step.status === "completed")
        .map((step) => ({ stepId: step.id, title: step.title, toolId: step.toolId, result: step.result }))
    };
  }

  private activity(title: string, state: string, detail = title, agentId?: SpecializedAgentId): AgentActivity {
    return { id: this.makeId(), title, detail, state, ...(agentId ? { agentId } : {}), at: this.now() };
  }

  private recordActivity(task: AgentTask, title: string, detail: string, state: string, agentId?: SpecializedAgentId) {
    task.activity.push(this.activity(title, state, detail, agentId));
    if (task.activity.length > 50) task.activity.splice(0, task.activity.length - 50);
  }

  private updateTask(task: AgentTask) {
    task.updatedAt = this.now();
    task.progress = task.status === "completed" ? 100 : calculateProgress(task.steps);
  }

  private async applyControlRequest(task: AgentTask) {
    if (!task.controlRequest) return false;
    const request = task.controlRequest;
    delete task.controlRequest;
    if (request === "pause") {
      task.status = "paused";
      this.recordActivity(task, "Task paused", "Execution paused at a safe step boundary.", "pending");
    } else {
      this.cancel(task);
    }
    this.updateTask(task);
    await this.persist();
    return true;
  }

  private cancel(task: AgentTask) {
    delete task.controlRequest;
    task.status = "cancelled";
    task.error = undefined;
    this.skipPendingSteps(task);
    this.recordActivity(task, "Task cancelled", "No further steps will be started.", "cancelled");
    this.updateTask(task);
  }

  private skipPendingSteps(task: AgentTask) {
    for (const step of task.steps) {
      if (step.status === "pending" || step.status === "waiting_for_approval") {
        step.status = "skipped";
        delete step.approval;
      }
    }
  }

  private async persist() {
    const snapshot = Array.from(this.tasks.values(), (task) => this.copy(task));
    this.persistenceQueue = this.persistenceQueue.then(() => this.store.saveAll(snapshot));
    await this.persistenceQueue;
  }

  private copy(task: AgentTask): AgentTask {
    return structuredClone(task);
  }
}

function calculateProgress(steps: AgentStep[]) {
  if (steps.length === 0) return 0;
  return Math.floor((steps.filter((step) => step.status === "completed").length / steps.length) * 100);
}

function isActive(status: AgentTaskStatus) {
  return status === "planning" || status === "running" || status === "waiting_for_approval" || status === "paused";
}

function statusLabel(status: AgentTaskStatus) {
  return status === "waiting_for_approval"
    ? "Waiting for approval"
    : status.charAt(0).toUpperCase() + status.slice(1);
}

function summarizeAgentOutput(result: unknown) {
  const text = JSON.stringify(result);
  return text && text.length > 1200 ? `${text.slice(0, 1197)}...` : text || "Result recorded.";
}

function limitResultSize(result: unknown): unknown {
  const json = JSON.stringify(result);
  if (!json) throw new Error("Tool returned a non-serializable result.");
  if (json.length > 20_000) throw new Error("Tool result exceeded the 20 KB task storage limit.");
  return JSON.parse(json) as unknown;
}

function readableError(error: unknown) {
  if (error instanceof Error && error.message.trim()) return error.message.slice(0, 1000);
  return "The tool could not complete this operation.";
}

function normalizeRequest(request: string) {
  return request.trim().replace(/\s+/g, " ").toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseApplicationOpenRequest(request: string): { applicationId?: string; requestedName: string } | undefined {
  const normalized = normalizeRequest(request)
    .replace(/^(?:please\s+)?(?:can you\s+)?/, "")
    .replace(/[.!?]+$/, "")
    .trim();
  if (!/^(?:open|launch|start)\s+.+$/.test(normalized)) return undefined;

  const name = normalized.replace(/^(?:open|launch|start)\s+/, "").trim();
  const aliases: Record<string, string> = {
    whatsapp: "whatsapp",
    spotify: "spotify",
    chrome: "chrome",
    "google chrome": "chrome",
    "cmd": "command_prompt",
    "command prompt": "command_prompt",
    "windows command prompt": "command_prompt",
    "task manager": "task_manager",
    edge: "edge",
    "microsoft edge": "edge",
    vscode: "vscode",
    "vs code": "vscode",
    "visual studio code": "vscode",
    explorer: "explorer",
    "file explorer": "explorer",
    "windows explorer": "explorer",
    notepad: "notepad",
    paint: "paint",
    calculator: "calculator",
    terminal: "terminal",
    settings: "settings",
    teams: "teams",
    "microsoft teams": "teams",
    outlook: "outlook",
    word: "word",
    "microsoft word": "word",
    excel: "excel",
    "microsoft excel": "excel",
    powerpoint: "powerpoint",
    "microsoft powerpoint": "powerpoint",
    discord: "discord",
    telegram: "telegram"
  };
  return {
    applicationId: aliases[name] ?? resolveApplicationIdFromName(name),
    requestedName: name
  };
}

export function detectApplicationOpenRequest(request: string): string | undefined {
  return parseApplicationOpenRequest(request)?.applicationId;
}

export function parseDesktopCommandRequest(request: string): 
  | { kind: "open_application"; applicationId?: string; requestedName: string }
  | { kind: "close_application"; applicationId?: string; requestedName: string }
  | { kind: "open_website"; url: string; browserId?: "chrome" | "edge" }
  | undefined {
  const normalized = normalizeRequest(request).replace(/[.!?]+$/, "").trim();
  const closeMatch = normalized.match(/^(?:please\s+)?(?:close|exit|quit)\s+(.+)$/);
  if (closeMatch) {
    const requestedName = closeMatch[1].replace(/^(?:the\s+)/, "").trim();
    const parsed = parseApplicationOpenRequest(`open ${requestedName}`);
    return { kind: "close_application", applicationId: parsed?.applicationId, requestedName };
  }

  const websiteMatch = normalized.match(/^open\s+(.+?)\s+(?:in|with)\s+(chrome|google chrome|edge|microsoft edge)$/);
  if (websiteMatch) {
    const target = websiteMatch[1].trim();
    const browser = websiteMatch[2];
    const url = /^https?:\/\//i.test(target) ? target : `https://${target.includes(".") ? target : `${target}.com`}`;
    try {
      new URL(url);
      return { kind: "open_website", url, browserId: browser.includes("edge") ? "edge" : "chrome" };
    } catch {
      return undefined;
    }
  }

  const open = parseApplicationOpenRequest(request);
  return open ? { kind: "open_application", applicationId: open.applicationId, requestedName: open.requestedName } : undefined;
}

export function isDirectConversation(request: string) {
  const normalized = normalizeRequest(request).replace(/[.!?]+$/, "").replace(/,/g, "");
  if (/^help me create (?:a )?(?:personal )?task(?:\.? ask for the details you need)?$/.test(normalized) ||
      /^create (?:a )?(?:personal )?task(?:\.? ask for (?:the )?details)?$/.test(normalized)) {
    return true;
  }
  if (/^(?:hi|hello|hey|hello there|hi there|good morning|good afternoon|good evening|good night|how are you(?: doing)?|how are you today|how(?:'s| is) it going|what(?:'s| is) up|thanks|thank you|thanks a lot|goodbye|bye|nice to meet you|tell me a joke|who are you|(?:please )?introduce yourself(?: confidently)?|tell me about yourself|what can you do)(?: jarvis)?$/.test(normalized)) {
    return true;
  }
  const generalQuestion = /^(?:what|who|why|how|where|when|explain|describe|define|tell me about|can you explain|could you explain)\b/.test(normalized);
  const requiresExternalContext = /\b(?:latest|today|right now|currently|news|weather|(?:stock|share|market) price|current (?:price|news|events|weather|status|version|time)|up[- ]to[- ]date|this (?:week|month|year)|my|our|previous|prior|saved|calendar|reminder|task|file|document)\b/.test(normalized);
  const explicitRetrieval = /\b(?:find|look up|search for|check (?:the|my)|research (?:the|about|for))\b/.test(normalized);
  return generalQuestion && !requiresExternalContext && !explicitRetrieval;
}

function isProviderError(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  const code = error.code;
  return typeof code === "string" && (code.startsWith("OLLAMA_") || code.startsWith("OPENROUTER_"));
}

function delay(milliseconds: number) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function resolveStepReferences(value: unknown, steps: AgentStep[]): Record<string, unknown> {
  const resolveValue = (current: unknown): unknown => {
    if (typeof current === "string") {
      const match = current.match(/^\{\{([a-zA-Z0-9_-]+)\.result((?:\.[a-zA-Z0-9_-]+)*)\}\}$/);
      if (!match) return current;
      const sourceStep = steps.find((step) => step.id === match[1]);
      if (!sourceStep || sourceStep.status !== "completed") {
        throw new Error(`Step reference "${match[1]}" does not point to a completed step.`);
      }
      const path = match[2].split(".").filter(Boolean);
      let referenced: unknown = sourceStep.result;
      for (const segment of path) {
        if (segment === "__proto__" || segment === "prototype" || segment === "constructor") {
          throw new Error("Step reference contains a restricted property.");
        }
        if (Array.isArray(referenced) && /^\d+$/.test(segment)) {
          referenced = referenced[Number(segment)];
        } else if (referenced && typeof referenced === "object" && Object.prototype.hasOwnProperty.call(referenced, segment)) {
          referenced = (referenced as Record<string, unknown>)[segment];
        } else {
          throw new Error(`Step reference "${current}" could not be resolved from its recorded result.`);
        }
      }
      if (referenced === undefined || referenced === null) {
        throw new Error(`Step reference "${current}" resolved to an empty value.`);
      }
      return referenced;
    }
    if (Array.isArray(current)) return current.map(resolveValue);
    if (current && typeof current === "object") {
      return Object.fromEntries(Object.entries(current).map(([key, item]) => [key, resolveValue(item)]));
    }
    return current;
  };

  const resolved = resolveValue(value);
  if (!resolved || typeof resolved !== "object" || Array.isArray(resolved)) {
    throw new Error("Agent tool input must be an object.");
  }
  return resolved as Record<string, unknown>;
}
