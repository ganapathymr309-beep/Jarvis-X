import type { AgentAI, ConversationMessage } from "./agent/types.js";

export type AIReply = { reply: string; interactionId: string };

export interface AIProvider extends Partial<AgentAI> {
  readonly model: string;
  readonly visionModel?: string;
  readonly configured: boolean;
  isAvailable?(): Promise<boolean>;
  isModelAvailable?(model?: string): Promise<boolean>;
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
