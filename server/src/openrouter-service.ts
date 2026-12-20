import type { AgentAI, AgentPlan, AgentPlanValidator, ConversationMessage, PlannedStep, ToolDescriptor } from "./agent/types.js";
import { AIProviderError, type AIProvider } from "./ai-provider.js";

export type { AIProvider };
export { AIProviderError };

export type OpenRouterReply = {
  reply: string;
  interactionId: string;
  tokenUsage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
};

type FetchLike = typeof fetch;

type CompletionChoice = {
  content: string;
  finishReason?: string;
  toolCalls: unknown[];
  refusal: boolean;
  tokenUsage?: OpenRouterReply["tokenUsage"];
};

type CompletionOptions = {
  allowEmpty?: boolean;
  logPlannerMetadata?: boolean;
};

type PlannerOutputMode = "json_schema" | "json_object" | "tool_call" | "prompt";

type PlannerRequestOptions = {
  mode: PlannerOutputMode;
  options: { tools?: unknown[]; tool_choice?: unknown; response_format?: unknown };
};

export class OpenRouterService implements AIProvider, AgentAI {
  readonly model: string;
  readonly visionModel: string;
  readonly configured: boolean;
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly fetchImpl: FetchLike;
  private modelParameters?: Set<string>;
  private modelParametersPromise?: Promise<Set<string>>;

  constructor(apiKey: string | undefined, model: string, visionModel: string, baseUrlOrOptions: string | { quota?: unknown } = "https://openrouter.ai/api/v1", fetchImpl: FetchLike = fetch) {
    const baseUrl = typeof baseUrlOrOptions === "string" ? baseUrlOrOptions : "https://openrouter.ai/api/v1";
    this.apiKey = apiKey?.trim() || undefined;
    this.model = model;
    this.visionModel = visionModel || model;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.configured = Boolean(this.apiKey);
    this.fetchImpl = fetchImpl;
  }

  async isAvailable(): Promise<boolean> {
    if (!this.apiKey) return false;
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/models`, {
        headers: { "Authorization": `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(3000)
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async isModelAvailable(model = this.model): Promise<boolean> {
    if (!this.apiKey) return false;
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/models`, {
        headers: { "Authorization": `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(3000)
      });
      if (!response.ok) return false;
      const payload = await response.json() as { data?: Array<{ id?: string }> };
      return payload.data?.some((item) => item.id === model) ?? false;
    } catch {
      return false;
    }
  }

  private async request(
    messages: Array<{ role: string; content: unknown }>,
    options: { stream?: boolean; model?: string; tools?: unknown[]; tool_choice?: unknown; response_format?: unknown; max_tokens?: number; temperature?: number } = {},
    timeoutMs = 120_000
  ): Promise<Response> {
    if (!this.apiKey) throw new AIProviderError("OPENROUTER_NOT_CONFIGURED", "OpenRouter is not configured. Set OPENROUTER_API_KEY.", 503);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: options.model ?? this.model,
          messages,
          stream: options.stream ?? false,
          ...(options.tools ? { tools: options.tools } : {}),
          ...(options.tool_choice ? { tool_choice: options.tool_choice } : {}),
          ...(options.response_format ? { response_format: options.response_format } : {}),
          ...(options.max_tokens !== undefined ? { max_tokens: options.max_tokens } : {}),
          ...(options.temperature !== undefined ? { temperature: options.temperature } : {})
        }),
        signal: controller.signal
      });
    } catch (error) {
      if (controller.signal.aborted) throw new AIProviderError("OPENROUTER_TIMEOUT", "OpenRouter did not respond before the timeout.", 504);
      throw new AIProviderError("OPENROUTER_NETWORK_ERROR", "OpenRouter could not be reached.", 502);
    } finally {
      clearTimeout(timer);
    }
  }

  private async parseCompletion(response: Response, options: CompletionOptions = {}): Promise<CompletionChoice> {
    const payload = await response.json().catch(() => null) as unknown;
    if (!response.ok) {
      if (options.logPlannerMetadata) {
        console.warn("[openrouter] Planner request failed", {
          model: this.model,
          httpStatus: response.status,
          choices: isRecord(payload) && Array.isArray(payload.choices) ? payload.choices.length : 0,
          responseShapeValid: isRecord(payload) && Array.isArray(payload.choices)
        });
      }
      const error = isRecord(payload) && isRecord(payload.error) ? payload.error : undefined;
      const message = typeof error?.message === "string" ? error.message : `OpenRouter returned HTTP ${response.status}.`;
      const code = response.status === 401 ? "OPENROUTER_AUTH_FAILED"
        : response.status === 402 ? "OPENROUTER_INSUFFICIENT_CREDIT"
        : response.status === 429 ? "OPENROUTER_RATE_LIMITED"
        : response.status === 404 ? "OPENROUTER_MODEL_UNAVAILABLE"
        : "OPENROUTER_REQUEST_FAILED";
      throw new AIProviderError(code, message, response.status);
    }
    const choices = isRecord(payload) && Array.isArray(payload.choices) ? payload.choices : [];
    const firstChoice = choices.length > 0 && isRecord(choices[0]) ? choices[0] : undefined;
    const message = firstChoice && isRecord(firstChoice.message) ? firstChoice.message : undefined;
    const rawContent = message?.content;
    const contentType = rawContent === null ? "null" : Array.isArray(rawContent) ? "array" : typeof rawContent;
    const content = typeof rawContent === "string"
      ? rawContent.trim()
      : Array.isArray(rawContent)
        ? rawContent.flatMap((part) =>
          isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []
        ).join("").trim()
        : "";
    const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    const toolCallNames = toolCalls.flatMap((toolCall) =>
      isRecord(toolCall) && isRecord(toolCall.function) && typeof toolCall.function.name === "string"
        ? [toolCall.function.name]
        : []
    );
    const finishReason = typeof firstChoice?.finish_reason === "string" ? firstChoice.finish_reason : undefined;
    const refusal = Boolean(message?.refusal);
    const rawUsage = isRecord(payload) && isRecord(payload.usage) ? payload.usage : undefined;
    const tokenUsage = rawUsage ? {
      ...(typeof rawUsage.prompt_tokens === "number" ? { promptTokens: rawUsage.prompt_tokens } : {}),
      ...(typeof rawUsage.completion_tokens === "number" ? { completionTokens: rawUsage.completion_tokens } : {}),
      ...(typeof rawUsage.total_tokens === "number" ? { totalTokens: rawUsage.total_tokens } : {})
    } : undefined;
    if (options.logPlannerMetadata) {
      console.info("[openrouter] Planner response received", {
        model: this.model,
        httpStatus: response.status,
        choices: choices.length,
        contentType,
        contentLength: content.length,
        toolCalls: toolCalls.length,
        toolCallNames,
        finishReason: finishReason ?? "missing",
        refused: refusal,
        responseShapeValid: Boolean(message)
      });
    }
    if (!content && !options.allowEmpty) {
      throw new AIProviderError("OPENROUTER_INVALID_RESPONSE", "OpenRouter returned an unreadable response.", 502);
    }
    return { content, finishReason, toolCalls, refusal, ...(tokenUsage ? { tokenUsage } : {}) };
  }

  private async getModelParameters(): Promise<Set<string>> {
    if (this.modelParameters) return this.modelParameters;
    if (this.modelParametersPromise) return this.modelParametersPromise;

    this.modelParametersPromise = (async () => {
      const modelPath = this.model.split("/").map(encodeURIComponent).join("/");
      try {
        const response = await this.fetchImpl(`${this.baseUrl}/models/${modelPath}/endpoints`, {
          signal: AbortSignal.timeout(3000)
        });
        if (!response.ok) {
          console.warn("[openrouter] Planner capability lookup unavailable", {
            model: this.model,
            httpStatus: response.status
          });
          return new Set<string>();
        }
        const payload = await response.json() as unknown;
        const data = isRecord(payload) && isRecord(payload.data) ? payload.data : undefined;
        const endpoints = data && Array.isArray(data.endpoints) ? data.endpoints : [];
        const parameterSets = endpoints
          .filter(isRecord)
          .map((endpoint) => Array.isArray(endpoint.supported_parameters)
            ? endpoint.supported_parameters.filter((parameter): parameter is string => typeof parameter === "string")
            : []);
        if (parameterSets.length === 0) {
          console.warn("[openrouter] Planner capability lookup returned no endpoint metadata", { model: this.model });
          return new Set<string>();
        }
        return new Set(parameterSets[0].filter((parameter) =>
          parameterSets.every((supported) => supported.includes(parameter))
        ));
      } catch (error) {
        console.warn("[openrouter] Planner capability lookup failed", {
          model: this.model,
          errorName: error instanceof Error ? error.name : "UnknownError"
        });
        return new Set<string>();
      }
    })();

    this.modelParameters = await this.modelParametersPromise;
    this.modelParametersPromise = undefined;
    return this.modelParameters;
  }

  private async plannerRequestOptions(tools: ToolDescriptor[]): Promise<PlannerRequestOptions> {
    const parameters = await this.getModelParameters();
    const schema = createPlanSchema(tools);
    if (parameters.has("structured_outputs") && parameters.has("response_format")) {
      return {
        mode: "json_schema",
        options: {
          response_format: {
            type: "json_schema",
            json_schema: { name: "jarvis_task_plan", strict: false, schema }
          }
        }
      };
    }
    if (parameters.has("response_format")) {
      return { mode: "json_object", options: { response_format: { type: "json_object" } } };
    }
    if (parameters.has("tools") && parameters.has("tool_choice")) {
      return {
        mode: "tool_call",
        options: {
          tools: [{
            type: "function",
            function: {
              name: "submit_task_plan",
              description: "Submit the validated task plan for JARVIS to execute.",
              parameters: schema
            }
          }],
          tool_choice: { type: "function", function: { name: "submit_task_plan" } }
        }
      };
    }
    return { mode: "prompt", options: {} };
  }

  private async parseResponse(response: Response) {
    return (await this.parseCompletion(response)).content;
  }

  async verifyConnection() {
    const disconnected = {
      provider: "openrouter" as const,
      status: "Disconnected",
      model: this.model,
      modelAvailable: false
    };
    if (!this.apiKey) return { ...disconnected, errorCode: "OPENROUTER_NOT_CONFIGURED", message: "OpenRouter API key is not configured." };
    const startedAt = Date.now();
    try {
      const modelsResponse = await this.fetchImpl(`${this.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(7000)
      });
      if (!modelsResponse.ok) {
        const status = modelsResponse.status === 401 ? "Invalid credentials"
          : modelsResponse.status === 402 ? "Quota exhausted"
          : modelsResponse.status === 429 ? "Rate limited"
          : "Disconnected";
        const code = modelsResponse.status === 401 ? "OPENROUTER_AUTH_FAILED"
          : modelsResponse.status === 402 ? "OPENROUTER_INSUFFICIENT_CREDIT"
          : modelsResponse.status === 429 ? "OPENROUTER_RATE_LIMITED"
          : "OPENROUTER_ENDPOINT_UNAVAILABLE";
        return { ...disconnected, status, errorCode: code, message: `OpenRouter model verification returned HTTP ${modelsResponse.status}.`, latencyMs: Date.now() - startedAt };
      }
      const modelPayload: unknown = await modelsResponse.json().catch(() => undefined);
      if (!isRecord(modelPayload) || !Array.isArray(modelPayload.data)) {
        return { ...disconnected, status: "Disconnected", errorCode: "OPENROUTER_INVALID_MODEL_LIST", message: "OpenRouter returned an invalid model list.", latencyMs: Date.now() - startedAt };
      }
      const availableModels = modelPayload.data.flatMap((item) =>
        isRecord(item) && typeof item.id === "string" ? [item.id] : []
      );
      if (!availableModels.includes(this.model)) {
        return {
          ...disconnected,
          status: "Model unavailable",
          modelCount: availableModels.length,
          errorCode: "OPENROUTER_MODEL_UNAVAILABLE",
          message: `The selected OpenRouter model "${this.model}" is not listed as available.`,
          latencyMs: Date.now() - startedAt
        };
      }
      const completionStartedAt = Date.now();
      const completion = await this.parseCompletion(await this.request(
        [{ role: "user", content: "Reply with exactly: JARVIS connection verified." }],
        { max_tokens: 16, temperature: 0 },
        15000
      ));
      return {
        provider: "openrouter" as const,
        status: "Connected",
        model: this.model,
        modelAvailable: true,
        modelCount: availableModels.length,
        latencyMs: Date.now() - completionStartedAt,
        totalVerificationMs: Date.now() - startedAt,
        ...(completion.tokenUsage ? { tokenUsage: completion.tokenUsage } : {}),
        reply: completion.content.slice(0, 100)
      };
    } catch (error) {
      const code = error instanceof AIProviderError ? error.code
        : error instanceof Error && error.name === "TimeoutError" ? "OPENROUTER_TIMEOUT"
          : "OPENROUTER_NETWORK_ERROR";
      const status = code === "OPENROUTER_AUTH_FAILED" ? "Invalid credentials"
        : code === "OPENROUTER_INSUFFICIENT_CREDIT" ? "Quota exhausted"
        : code === "OPENROUTER_RATE_LIMITED" ? "Rate limited"
        : code === "OPENROUTER_TIMEOUT" ? "Connection timeout"
        : "Disconnected";
      const message = status === "Invalid credentials" ? "OpenRouter rejected the configured API key."
        : status === "Quota exhausted" ? "OpenRouter reports insufficient quota or credit."
        : status === "Rate limited" ? "OpenRouter is rate limiting verification requests."
        : status === "Connection timeout" ? "OpenRouter verification timed out."
        : "OpenRouter could not be reached or returned an invalid response.";
      return { ...disconnected, status, errorCode: code, message, latencyMs: Date.now() - startedAt };
    }
  }

  async generateReply(message: string, _previousInteractionId?: string, _requestScope?: string, conversationHistory: ConversationMessage[] = []): Promise<OpenRouterReply> {
    const messages = [
      { role: "system", content: "You are JARVIS, a professional, calm, concise personal AI assistant." },
      ...conversationHistory.map((item) => ({ role: item.role, content: item.content })),
      { role: "user", content: message }
    ];
    const completion = await this.parseCompletion(await this.request(messages));
    return {
      reply: completion.content,
      interactionId: `openrouter-${Date.now()}`,
      ...(completion.tokenUsage ? { tokenUsage: completion.tokenUsage } : {})
    };
  }

  async streamReply(message: string, onChunk: (chunk: string) => void, _previousInteractionId?: string, _requestScope?: string, conversationHistory: ConversationMessage[] = [], signal?: AbortSignal): Promise<OpenRouterReply> {
    if (!this.apiKey) throw new AIProviderError("OPENROUTER_NOT_CONFIGURED", "OpenRouter is not configured. Set OPENROUTER_API_KEY.", 503);
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    signal?.addEventListener("abort", abortFromCaller, { once: true });
    const timeout = setTimeout(() => controller.abort(), 120_000);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.model,
          stream: true,
          messages: [
            { role: "system", content: "You are JARVIS, a professional, calm, concise personal AI assistant." },
            ...conversationHistory.map((item) => ({ role: item.role, content: item.content })),
            { role: "user", content: message }
          ]
        }),
        signal: controller.signal
      });
      if (!response.ok || !response.body) {
        throw new AIProviderError("OPENROUTER_REQUEST_FAILED", `OpenRouter returned HTTP ${response.status}.`, response.status);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let full = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? "";
        for (const event of events) {
          for (const line of event.split(/\r?\n/)) {
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            const payload = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }>; error?: { message?: string } };
            if (payload.error?.message) throw new AIProviderError("OPENROUTER_REQUEST_FAILED", payload.error.message, 502);
            const chunk = payload.choices?.[0]?.delta?.content;
            if (typeof chunk === "string" && chunk) {
              full += chunk;
              onChunk(chunk);
            }
          }
        }
      }
      if (!full.trim()) throw new AIProviderError("OPENROUTER_INVALID_RESPONSE", "OpenRouter returned an unreadable response.", 502);
      return { reply: full.trim(), interactionId: `openrouter-${Date.now()}` };
    } catch (error) {
      if (controller.signal.aborted) throw new AIProviderError("OPENROUTER_TIMEOUT", "OpenRouter streaming was cancelled or timed out.", 504);
      if (error instanceof AIProviderError) throw error;
      throw new AIProviderError("OPENROUTER_NETWORK_ERROR", "OpenRouter could not be reached.", 502);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abortFromCaller);
    }
  }

  async analyzeImage(image: Uint8Array, mimeType: string, question: string): Promise<{ analysis: string; model: string }> {
    if (!this.configured) throw new AIProviderError("OPENROUTER_NOT_CONFIGURED", "OpenRouter is not configured.", 503);
    const dataUrl = `data:${mimeType};base64,${Buffer.from(image).toString("base64")}`;
    const messages = [{ role: "user", content: [{ type: "text", text: question }, { type: "image_url", image_url: { url: dataUrl } }] }];
    const response = await this.parseResponse(await this.request(messages, { model: this.visionModel }));
    return { analysis: response, model: this.visionModel };
  }

  async planTask(
    request: string,
    tools: ToolDescriptor[],
    _previousInteractionId?: string,
    _requestScope?: string,
    _provider?: "ollama" | "openrouter",
    conversationHistory: ConversationMessage[] = [],
    validatePlan?: AgentPlanValidator
  ): Promise<AgentPlan> {
    if (!this.apiKey) {
      throw new AIProviderError("OPENROUTER_NOT_CONFIGURED", "OpenRouter is not configured. Set OPENROUTER_API_KEY.", 503);
    }
    const plannerOptions = await this.plannerRequestOptions(tools);
    const toolDescriptions = tools.map((tool) => JSON.stringify({
      id: tool.id,
      agentId: tool.agentId,
      name: tool.name,
      description: tool.description,
      inputShape: tool.inputDescription,
      requiresApproval: tool.requiresApproval,
      permissionRequirements: tool.permissionRequirements
    })).join("\n");
    const messages: Array<{ role: string; content: unknown }> = [
      {
        role: "system",
        content: [
          plannerOptions.mode === "tool_call"
            ? "Call submit_task_plan exactly once with the plan. Do not send explanatory text."
            : "Create a task plan as exactly one valid JSON object. Do not use markdown or explanatory text.",
          'Use this shape: {"title":"...","steps":[{"id":"unique-kebab-case","title":"...","toolId":"exact tool id","input":{},"agentId":"optional registered agent id"}],"response":"optional response for a plan with no steps"}.',
          "Use no more than 8 steps. For a request requiring no tool, use an empty steps array and provide response.",
          "Use only the supplied tools. Match each inputShape exactly, include all required fields and no unlisted fields, and use only values supported by the request or earlier step results.",
          "If agentId is included, use the registered agent assigned to that tool; the server assigns it when omitted.",
          "Respect requiresApproval and permissionRequirements. Never claim a tool has run or invent a result.",
          `Available tools (one JSON object per line):\n${toolDescriptions}`
        ].join(" ")
      },
      ...conversationHistory.map((item) => ({ role: item.role, content: item.content })),
      { role: "user", content: request }
    ];

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const completion = await this.parseCompletion(
        await this.request(messages, plannerOptions.options),
        { allowEmpty: true, logPlannerMetadata: true }
      );
      const parsed = parseAgentPlanResponse(completion, tools);
      const validationError = "plan" in parsed && parsed.plan ? validatePlan?.(parsed.plan) : undefined;
      if ("plan" in parsed && parsed.plan && !validationError) return parsed.plan;
      const reason = validationError ? `backend_validation: ${validationError}` : parsed.reason;

      console.warn("[openrouter] Planner returned an invalid plan", {
        model: this.model,
        attempt: attempt + 1,
        reason
      });
      if (attempt === 0) {
        messages.push(
          { role: "assistant", content: completion.content || "I attempted a structured task plan." },
          {
            role: "user",
            content: `Your previous output was invalid (${reason}). Correct this and submit exactly one plan using the required format and supplied tool input shapes. Do not add prose or markdown.`
          }
        );
      }
    }
    throw new AIProviderError(
      "OPENROUTER_PLAN_INVALID",
      "OpenRouter could not produce a valid task plan after one correction attempt.",
      502
    );
  }

  async generateTaskResponse(request: string, results: Array<{ stepId: string; title: string; toolId: string; result: unknown }>, _previousInteractionId?: string, _requestScope?: string, _provider?: "ollama" | "openrouter", history: ConversationMessage[] = []): Promise<{ reply: string; interactionId: string }> {
    if (results.length === 0) {
      return this.generateReply(request, _previousInteractionId, _requestScope, history);
    }
    const messages = [
      { role: "system", content: "Turn tool results into a natural answer. Never claim tools succeeded unless results show success." },
      ...history.map((item) => ({ role: item.role, content: item.content })),
      { role: "user", content: `${request}\nTool results:\n${JSON.stringify(results)}` }
    ];
    return { reply: await this.parseResponse(await this.request(messages)), interactionId: `openrouter-${Date.now()}` };
  }

  async generateArtifactContent(request: string, results: Array<{ stepId: string; title: string; toolId: string; result: unknown }>, _requestScope?: string, _provider?: "ollama" | "openrouter", history: ConversationMessage[] = []): Promise<string> {
    const messages = [
      { role: "system", content: "Create the requested artifact content from the supplied results." },
      ...history.map((item) => ({ role: item.role, content: item.content })),
      { role: "user", content: `${request}\n${JSON.stringify(results)}` }
    ];
    return this.parseResponse(await this.request(messages));
  }
}

function parseAgentPlan(text: string, tools: ToolDescriptor[]) {
  let reason = "invalid_json";

  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const character = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === "\"") inString = false;
        continue;
      }
      if (character === "\"") inString = true;
      else if (character === "{") depth += 1;
      else if (character === "}") {
        depth -= 1;
        if (depth !== 0) continue;

        let candidate: unknown;
        try {
          candidate = JSON.parse(text.slice(start, index + 1));
        } catch {
          reason = "invalid_json";
          break;
        }
        const validation = validateAgentPlan(candidate, tools);
        if ("plan" in validation) return validation;
        if (candidate && typeof candidate === "object" && ("title" in candidate || "steps" in candidate)) {
          return validation;
        }
        reason = validation.reason;
        break;
      }
    }
  }
  return { reason };
}

function parseAgentPlanResponse(completion: CompletionChoice, tools: ToolDescriptor[]) {
  if (completion.finishReason === "length") return { reason: "response_truncated" };
  if (completion.toolCalls.length > 0) {
    if (completion.toolCalls.length !== 1) return { reason: "unexpected_tool_call_count" };
    const toolCall = completion.toolCalls[0];
    if (!isRecord(toolCall) || !isRecord(toolCall.function)) return { reason: "invalid_tool_call" };
    if (toolCall.function.name !== "submit_task_plan") return { reason: "unexpected_tool_call" };
    if (typeof toolCall.function.arguments !== "string") return { reason: "invalid_tool_call_arguments" };
    try {
      return validateAgentPlan(JSON.parse(toolCall.function.arguments) as unknown, tools);
    } catch {
      return { reason: "invalid_tool_call_json" };
    }
  }
  if (!completion.content) return { reason: completion.refusal ? "model_refusal" : "empty_content" };
  return parseAgentPlan(completion.content, tools);
}

function createPlanSchema(tools: ToolDescriptor[]) {
  const toolIds = tools.map((tool) => tool.id);
  const agentIds = [...new Set(tools.map((tool) => tool.agentId).filter((id): id is string => Boolean(id)))];
  const stepProperties: Record<string, unknown> = {
    id: { type: "string" },
    title: { type: "string" },
    toolId: { type: "string", enum: toolIds },
    input: { type: "object", additionalProperties: true }
  };
  if (agentIds.length > 0) stepProperties.agentId = { type: "string", enum: agentIds };

  return {
    type: "object",
    properties: {
      title: { type: "string" },
      steps: {
        type: "array",
        maxItems: 8,
        items: {
          type: "object",
          properties: stepProperties,
          required: ["id", "title", "toolId", "input"],
          additionalProperties: false
        }
      },
      response: { type: "string" },
      interactionId: { type: "string" }
    },
    required: ["title", "steps"],
    additionalProperties: false
  };
}

function validateAgentPlan(candidate: unknown, tools: ToolDescriptor[]) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { reason: "invalid_shape" };
  }
  const plan = candidate as Record<string, unknown>;
  if (Object.keys(plan).some((key) => !["title", "steps", "response", "interactionId"].includes(key))) {
    return { reason: "unexpected_plan_field" };
  }
  if (typeof plan.title !== "string" || !plan.title.trim() || plan.title.length > 200) return { reason: "invalid_title" };
  if (!Array.isArray(plan.steps) || plan.steps.length > 8) return { reason: "invalid_steps" };
  if (plan.response !== undefined && typeof plan.response !== "string") return { reason: "invalid_response" };
  if (plan.interactionId !== undefined && typeof plan.interactionId !== "string") return { reason: "invalid_interaction_id" };

  const stepIds = new Set<string>();
  const steps: PlannedStep[] = [];
  for (const step of plan.steps) {
    if (!step || typeof step !== "object" || Array.isArray(step)) return { reason: "invalid_step_shape" };
    const item = step as Record<string, unknown>;
    if (Object.keys(item).some((key) => !["id", "title", "toolId", "input", "agentId"].includes(key))) {
      return { reason: "unexpected_step_field" };
    }
    if (typeof item.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) || stepIds.has(item.id)) {
      return { reason: "invalid_step_id" };
    }
    stepIds.add(item.id);
    if (typeof item.title !== "string" || !item.title.trim() || item.title.length > 200) {
      return { reason: "invalid_step_title" };
    }
    if (typeof item.toolId !== "string" || !tools.some((tool) => tool.id === item.toolId)) return { reason: "unknown_tool" };
    if (!item.input || typeof item.input !== "object" || Array.isArray(item.input)) {
      return { reason: "invalid_tool_input" };
    }
    if (item.agentId !== undefined && (typeof item.agentId !== "string" || item.agentId !== tools.find((tool) => tool.id === item.toolId)?.agentId)) {
      return { reason: "invalid_agent" };
    }
    steps.push({
      id: item.id,
      title: item.title,
      toolId: item.toolId,
      input: item.input as Record<string, unknown>,
      ...(typeof item.agentId === "string" ? { agentId: item.agentId } : {})
    });
  }
  return {
    plan: {
      title: plan.title,
      steps,
      ...(typeof plan.response === "string" ? { response: plan.response } : {}),
      ...(typeof plan.interactionId === "string" ? { interactionId: plan.interactionId } : {})
    } satisfies AgentPlan,
    reason: ""
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
