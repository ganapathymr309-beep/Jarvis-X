import type { AgentAI, ConversationMessage } from "./agent/types.js";

export type GeminiUsageStats = {
  requestsPerMinute: number;
  requestsPerDay: number;
};

export type GeminiReply = { reply: string; interactionId: string };

export interface GeminiProvider extends Partial<AgentAI> {
  readonly model: string;
  readonly visionModel?: string;
  readonly configured: boolean;
  isAvailable?(): Promise<boolean>;
  generateReply(message: string, previousInteractionId?: string, requestScope?: string, conversationHistory?: ConversationMessage[]): Promise<{ reply: string; interactionId: string }>;
  analyzeImage?(image: Uint8Array, mimeType: string, question: string, requestScope?: string): Promise<{ analysis: string; model: string }>;
  getUsageStats?(): GeminiUsageStats;
}

export class GeminiServiceError extends Error {
  constructor(readonly code: string, message: string, readonly httpStatus: number, readonly retryAt?: number) {
    super(message);
    this.name = "GeminiServiceError";
  }
}

// Compatibility-only export. Gemini is not an application runtime provider.
export class GeminiService {
  readonly model: string;
  readonly visionModel: string;
  readonly configured = false;

  constructor(_apiKey?: string, model = "", visionModel = "") {
    this.model = model;
    this.visionModel = visionModel;
  }

  async generateReply(): Promise<{ reply: string; interactionId: string }> {
    throw new GeminiServiceError("GEMINI_REMOVED", "Gemini is no longer supported. Configure Ollama or OpenRouter.", 503);
  }
}
