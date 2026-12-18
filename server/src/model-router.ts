import type { AIProviderId } from "./agent/types.js";

export type ModelPreference = "auto" | AIProviderId;
export type RoutingRequest = { message: string; preference?: ModelPreference; hasImage?: boolean; hasTools?: boolean; requiresWebResearch?: boolean };
export type RoutingDecision = { provider: AIProviderId; modelMode: "auto" | "manual"; reason: string };
export type RouterAvailability = { ollama: boolean; openrouter: boolean };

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
