export type AgentTaskStatus = "planning" | "running" | "waiting_for_approval" | "paused" | "completed" | "failed" | "cancelled";
export type AgentTaskControlRequest = "pause" | "cancel";
export type AgentStepStatus = "pending" | "running" | "waiting_for_approval" | "completed" | "failed" | "skipped";
export type SpecializedAgentId = string;
export type AIProviderId = "ollama" | "openrouter";
export type ConversationMessage = {
  role: "user" | "assistant";
  content: string;
};

export type PlannedStep = {
  id: string;
  title: string;
  toolId: string;
  agentId?: SpecializedAgentId;
  input: Record<string, unknown>;
};

export type AgentPlan = {
  title: string;
  steps: PlannedStep[];
  response?: string;
  interactionId?: string;
};

export type AgentPlanValidator = (plan: AgentPlan) => string | undefined;

export type AgentActivity = {
  id: string;
  title: string;
  detail: string;
  state: string;
  agentId?: SpecializedAgentId;
  at: string;
};

export type AgentDescriptor = {
  id: SpecializedAgentId;
  name: string;
  description: string;
  toolIds: string[];
};

export type AgentMissionState = AgentDescriptor & {
  status: string;
  initializationStatus?: "INITIALIZING" | "INITIALIZED";
  connectionStatus?: "CONNECTED" | "OFFLINE";
  executionStatus?: "IDLE" | "RUNNING" | "COMPLETED" | "FAILED";
  lastHeartbeat?: string;
  lastSuccessfulExecution?: string;
  lastError?: string;
  assignedTasks: Array<{
    taskId: string;
    taskTitle: string;
    stepId: string;
    stepTitle: string;
    status: AgentStepStatus;
  }>;
  recentOutput?: string;
  recentError?: string;
  updatedAt?: string;
  completedCount: number;
  failedCount: number;
};

export type AgentApproval = {
  id: string;
  taskId: string;
  stepId: string;
  title: string;
  detail: string;
  preview?: string;
  status: "pending";
};

export type AgentStep = PlannedStep & {
  status: AgentStepStatus;
  attempts: number;
  approved?: boolean;
  preparedForApproval?: boolean;
  result?: unknown;
  error?: string;
  approval?: AgentApproval;
  startedAt?: string;
  completedAt?: string;
};

export type AgentTask = {
  id: string;
  sessionId: string;
  provider?: AIProviderId;
  model?: string;
  conversationHistory?: ConversationMessage[];
  requestId?: string;
  request: string;
  title: string;
  status: AgentTaskStatus;
  steps: AgentStep[];
  currentStepId?: string;
  controlRequest?: AgentTaskControlRequest;
  progress: number;
  activity: AgentActivity[];
  previousInteractionId?: string;
  finalResponse?: string;
  interactionId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

export type ToolDescriptor = {
  id: string;
  agentId?: SpecializedAgentId;
  name: string;
  description: string;
  inputDescription: string;
  requiresApproval: boolean;
  permissionRequirements: string[];
};

export type ToolExecutionContext = {
  taskId: string;
  sessionId: string;
  request: string;
  provider?: AIProviderId;
  conversationHistory?: ConversationMessage[];
  previousResults: Array<{ stepId: string; title: string; toolId: string; result: unknown }>;
};

export interface AgentAI {
  planTask(
    request: string,
    tools: ToolDescriptor[],
    previousInteractionId?: string,
    requestScope?: string,
    provider?: AIProviderId,
    conversationHistory?: ConversationMessage[],
    validatePlan?: AgentPlanValidator,
    model?: string
  ): Promise<AgentPlan>;
  generateTaskResponse(
    request: string,
    results: ToolExecutionContext["previousResults"],
    previousInteractionId?: string,
    requestScope?: string,
    provider?: AIProviderId,
    conversationHistory?: ConversationMessage[],
    model?: string
  ): Promise<{ reply: string; interactionId: string }>;
  generateArtifactContent(
    request: string,
    results: ToolExecutionContext["previousResults"],
    requestScope?: string,
    provider?: AIProviderId,
    conversationHistory?: ConversationMessage[],
    model?: string
  ): Promise<string>;
  searchWeb?(query: string, maxResults: number, requestScope?: string, provider?: AIProviderId): Promise<WebSearchResult>;
  researchWeb?(query: string, maxSources: number, requestScope?: string, provider?: AIProviderId): Promise<WebResearchResult>;
}

export type WebSearchResult = {
  query: string;
  answer: string;
  sources: Array<{ title: string; url: string }>;
  searchPerformed: boolean;
};

export type WebResearchResult = {
  query: string;
  researchedAt: string;
  executiveSummary: string;
  sources: Array<{
    id: string;
    title: string;
    url: string;
    summary: string;
    sourcedFacts: string[];
  }>;
  comparison: Array<{
    dimension: string;
    observations: Array<{ sourceId: string; statement: string }>;
  }>;
  analysis: string[];
  estimates: Array<{
    label: string;
    value: string;
    assumptions: string[];
    sourceIds: string[];
  }>;
  retrievalWarnings: Array<{ title: string; url: string; status: string }>;
};
