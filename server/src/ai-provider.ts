import type { AgentAI, ConversationMessage } from "./agent/types.js";

export type AIReply = { reply: string; interactionId: string };
export type ModelPullProgress = { status: string; completed?: number; total?: number };
export type LocalAIModel = {
  name: string;
  sizeBytes: number;
  modifiedAt?: string;
  digest?: string;
  details?: {
    format?: string;
    family?: string;
    families?: string[];
    parameterSize?: string;
    quantizationLevel?: string;
    contextLength?: number;
    embeddingLength?: number;
  };
  capabilities?: string[];
  loaded?: boolean;
  sizeVramBytes?: number;
  expiresAt?: string;
};

export interface AIProvider extends Partial<AgentAI> {
  readonly model: string;
  readonly visionModel?: string;
  readonly configured: boolean;
  isAvailable?(): Promise<boolean>;
  isModelAvailable?(model?: string): Promise<boolean>;
  listModels?(): Promise<LocalAIModel[]>;
  listRunningModels?(): Promise<LocalAIModel[]>;
  showModel?(model: string): Promise<Record<string, unknown>>;
  estimateRegistryModelSize?(model: string): Promise<number>;
  loadModel?(model: string, keepAlive?: string): Promise<void>;
  unloadModel?(model: string): Promise<void>;
  deleteModel?(model: string): Promise<void>;
  benchmarkModel?(onProgress?: (completed: number, total: number) => void, signal?: AbortSignal): Promise<{
    model: string;
    tests: Array<{ id: string; passed: boolean; latencyMs: number; timeToFirstTokenMs?: number; tokensPerSecond?: number; responsePreview?: string; error?: string }>;
    completed: number;
    total: number;
    consistency: boolean;
    requestSuccessRate?: number;
    cancelled?: boolean;
    evaluationNote?: string;
  }>;
  withModel?(model: string, keepAlive?: string): AIProvider;
  pullModel?(model: string, onProgress?: (progress: ModelPullProgress) => void): Promise<void>;
  generateReply(message: string, previousInteractionId?: string, requestScope?: string, conversationHistory?: ConversationMessage[]): Promise<AIReply>;
  streamReply?(message: string, onChunk: (chunk: string) => void, previousInteractionId?: string, requestScope?: string, conversationHistory?: ConversationMessage[], signal?: AbortSignal): Promise<AIReply>;
  analyzeImage?(image: Uint8Array, mimeType: string, question: string, requestScope?: string): Promise<{ analysis: string; model: string }>;
  getUsageStats?(): unknown;
}

export class AIProviderError extends Error {
  constructor(readonly code: string, message: string, readonly httpStatus: number, readonly retryAt?: number) {
    super(message);
    this.name = "AIProviderError";
  }
}
