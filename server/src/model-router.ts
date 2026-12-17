import type { AIProviderId } from "./agent/types.js";

export type ModelPreference = "auto" | AIProviderId;

export type RoutingRequest = {
  message: string;
  preference?: ModelPreference;
  hasImage?: boolean;
  hasTools?: boolean;
  requiresWebResearch?: boolean;
};

export type RoutingDecision = {
  provider: AIProviderId;
  modelMode: "auto" | "manual";
  reason: string;
};

export type RouterAvailability = {
  ollama: boolean;
  gemini: boolean;
};

export function classifyRoutingRequest(request: RoutingRequest): { provider: AIProviderId; reason: string } {
  if (request.hasImage) {
    return { provider: "gemini", reason: "This request requires multimodal image understanding." };
  }
  if (request.requiresWebResearch) {
    return { provider: "gemini", reason: "This request requires web research and source synthesis." };
  }
  if (request.hasTools) {
    return { provider: "gemini", reason: "This request requires tool planning or multi-step autonomous work." };
  }

  const message = request.message.trim();
  const lower = message.toLowerCase();
  const complexPatterns = [
    /\b(analy(e|y)sis|debug|refactor|architecture|algorithm|compare|evaluate|reason|derive|proof|investigate)\b/,
    /\b(plan|strategy|roadmap|multi[- ]step|execute|build|implement|create)\b/,
    /\b(code|program|typescript|javascript|python|sql|database)\b/,
    /\b(research|latest|current|news|sources|cite|document)\b/,
  ];
  const localPatterns = [
    /^(hi|hello|hey|good (morning|afternoon|evening)|thanks|thank you)\b/,
    /\b(what is|who is|define|explain simply|rewrite|summarize|short answer)\b/,
  ];

  if (complexPatterns.some((pattern) => pattern.test(lower)) || message.length > 900) {
    return { provider: "gemini", reason: "This request requires advanced reasoning or a longer, structured response." };
  }
  if (lower.length < 240 && (localPatterns.some((pattern) => pattern.test(lower)) || !/[?!]$/.test(message))) {
    return { provider: "ollama", reason: "This request is lightweight conversational or general assistant processing." };
  }
  if (lower.length < 600) {
    return { provider: "ollama", reason: "This request can be handled safely by the local model." };
  }
  return { provider: "gemini", reason: "This request is long enough to benefit from cloud-model context handling." };
}

export function routeModel(request: RoutingRequest, availability: RouterAvailability): RoutingDecision {
  const preference = request.preference ?? "auto";
  if (preference === "gemini") {
    if (availability.gemini) {
      return { provider: "gemini", modelMode: "manual", reason: "Gemini was explicitly selected and is available." };
    }
    return { provider: "gemini", modelMode: "manual", reason: "Gemini was selected but is unavailable." };
  } else if (preference === "ollama") {
    if (availability.ollama) {
      return { provider: "ollama", modelMode: "manual", reason: "Ollama was explicitly selected and is available." };
    }
    return { provider: "ollama", modelMode: "manual", reason: "Ollama was selected but is unavailable." };
  } else {
    const classification = classifyRoutingRequest(request);
    if (classification.provider === "ollama" && availability.ollama) {
      return { provider: "ollama", modelMode: "auto", reason: classification.reason };
    }
    if (classification.provider === "gemini" && availability.gemini) {
      return { provider: "gemini", modelMode: "auto", reason: classification.reason };
    }
    if (availability.ollama) {
      return { provider: "ollama", modelMode: "auto", reason: "The preferred provider was unavailable; the request was safely handled by available Ollama." };
    }
    if (availability.gemini) {
      return { provider: "gemini", modelMode: "auto", reason: "Ollama was unavailable; the request was routed to available Gemini." };
    }
  }
  return { provider: "ollama", modelMode: preference === "auto" ? "auto" : "manual", reason: "No AI provider is currently available." };
}
