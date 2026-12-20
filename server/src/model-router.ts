import type { AIProviderId } from "./agent/types.js";
import type { LocalAIModel } from "./ai-provider.js";
import type { ModelPreferences, ModelRole } from "./model-management-store.js";

export type ModelPreference = "auto" | AIProviderId;
export type RoutingRequest = { message: string; preference?: ModelPreference; hasImage?: boolean; hasTools?: boolean; requiresWebResearch?: boolean };
export type RoutingDecision = { provider: AIProviderId; modelMode: "auto" | "manual"; reason: string };
export type RouterAvailability = { ollama: boolean; openrouter: boolean };
export type LocalModelDecision = {
  model: string;
  role: ModelRole;
  reason: string;
  manuallySelected: boolean;
  embeddingModel?: string;
};

const programmingPattern = /\b(code|coding|program|programming|typescript|javascript|python|rust|java|debug|compiler|function|class|api|sql|regex)\b/i;
const researchPattern = /\b(research|sources|citations|compare papers|literature review)\b/i;
const planningPattern = /\b(plan|steps|workflow|break down|task list)\b/i;
const retrievalPattern = /\b(document|pdf|knowledge base|saved notes|my notes|retriev|embedding|vector)\b/i;
const shortResponsePattern = /\b(short|brief|concise|one sentence|tl;dr)\b/i;

export function selectLocalModel(
  message: string,
  installedModels: LocalAIModel[],
  preferences: ModelPreferences,
  selectedModel?: string
): LocalModelDecision {
  const installed = new Set(installedModels.map((model) => model.name));
  const resolveInstalled = (candidate: string | undefined) =>
    candidate && (installed.has(candidate) || installed.has(`${candidate}:latest`))
      ? installed.has(candidate) ? candidate : `${candidate}:latest`
      : undefined;

  if (selectedModel) {
    const model = resolveInstalled(selectedModel);
    if (!model) throw new Error(`Selected Ollama model "${selectedModel}" is not installed.`);
    return {
      model,
      role: "assistant",
      reason: `The user explicitly selected ${model}.`,
      manuallySelected: true,
      ...(retrievalPattern.test(message) ? { embeddingModel: resolveInstalled(preferences.agentModels.knowledge_retrieval) } : {})
    };
  }

  const requestedRole: ModelRole = preferences.automaticRouting
    ? programmingPattern.test(message) ? "programming"
      : planningPattern.test(message) ? "task_planning"
        : researchPattern.test(message) ? "research"
          : "assistant"
    : "assistant";
  const assignedModel = resolveInstalled(preferences.agentModels[requestedRole]);
  const defaultModel = resolveInstalled(preferences.defaultModel);
  let selected = assignedModel ?? defaultModel;
  let reason = assignedModel
    ? `Automatic routing selected the configured ${requestedRole} model.`
    : requestedRole === "assistant"
      ? "The configured default general-purpose model was selected."
      : `The configured ${requestedRole} model is unavailable; the configured default model was selected instead.`;

  if (shortResponsePattern.test(message)) {
    const availableLightModel = installedModels
      .filter((model) => model.capabilities?.includes("completion") !== false)
      .filter((model) => {
        const parameterCount = Number.parseFloat(model.details?.parameterSize ?? "");
        return Number.isFinite(parameterCount) && parameterCount <= 4;
      })
      .sort((left, right) => parseParameterCount(left.details?.parameterSize) - parseParameterCount(right.details?.parameterSize))[0];
    if (availableLightModel) {
      selected = availableLightModel.name;
      reason = "A smaller installed model was selected for this explicitly brief request; this is a latency heuristic, not a quality ranking.";
    }
  }

  if (!selected) throw new Error(`No compatible installed Ollama model is available for ${requestedRole} requests.`);
  return {
    model: selected,
    role: requestedRole,
    reason,
    manuallySelected: false,
    ...(retrievalPattern.test(message) ? { embeddingModel: resolveInstalled(preferences.agentModels.knowledge_retrieval) } : {})
  };
}

export function selectAssignedLocalModel(
  role: ModelRole,
  installedModels: LocalAIModel[],
  preferences: ModelPreferences,
  selectedModel?: string
): LocalModelDecision {
  if (selectedModel) return selectLocalModel("", installedModels, preferences, selectedModel);
  const installed = new Set(installedModels.map((model) => model.name));
  const assignment = preferences.agentModels[role] ?? preferences.defaultModel;
  const model = installed.has(assignment)
    ? assignment
    : installed.has(`${assignment}:latest`)
      ? `${assignment}:latest`
      : installed.has(preferences.defaultModel)
        ? preferences.defaultModel
        : installed.has(`${preferences.defaultModel}:latest`)
          ? `${preferences.defaultModel}:latest`
          : undefined;
  if (!model) throw new Error(`Neither the configured ${role} model "${assignment}" nor default "${preferences.defaultModel}" is installed.`);
  return {
    model,
    role,
    reason: model === assignment
      ? `The configured ${role} agent model was selected.`
      : `The configured ${role} model is unavailable; the installed default was selected instead.`,
    manuallySelected: false
  };
}

function parseParameterCount(value?: string) {
  const parsed = Number.parseFloat(value ?? "");
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

export function classifyRoutingRequest(request: RoutingRequest): { provider: AIProviderId; reason: string } {
  if (request.hasImage) return { provider: "openrouter", reason: "This request requires multimodal image understanding." };
  if (request.requiresWebResearch || request.hasTools) return { provider: "openrouter", reason: "This request requires cloud model planning or web research." };
  return { provider: "ollama", reason: "This request can be handled safely by the local model." };
}

export function routeModel(request: RoutingRequest, availability: RouterAvailability): RoutingDecision {
  const preference = request.preference ?? "auto";
  if (preference === "ollama" || preference === "openrouter") {
    if (availability[preference]) return { provider: preference, modelMode: "manual", reason: `${preference} was explicitly selected and is available.` };
    return { provider: preference, modelMode: "manual", reason: `${preference} was selected but is unavailable.` };
  }
  const classification = classifyRoutingRequest(request);
  if (availability[classification.provider]) return { provider: classification.provider, modelMode: "auto", reason: classification.reason };
  if (availability.ollama) return { provider: "ollama", modelMode: "auto", reason: "The preferred provider was unavailable; Ollama was used." };
  if (availability.openrouter) return { provider: "openrouter", modelMode: "auto", reason: "Ollama was unavailable; OpenRouter was used." };
  return { provider: "ollama", modelMode: "auto", reason: "No AI provider is currently available." };
}
