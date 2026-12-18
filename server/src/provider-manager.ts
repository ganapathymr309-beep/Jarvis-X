import type { AIProvider } from "./ai-provider.js";

export type ProviderId = "ollama" | "openrouter";

export class AIProviderManager {
  private primary: ProviderId;
  private fallback: ProviderId;
  private fallbackEnabled = true;

  constructor(private readonly services: Record<ProviderId, AIProvider>, primary: ProviderId = "ollama", fallback: ProviderId = "openrouter") {
    this.primary = primary;
    this.fallback = fallback === primary ? (primary === "ollama" ? "openrouter" : "ollama") : fallback;
  }

  setPrimary(provider: ProviderId) { this.primary = provider; }
  setFallback(provider: ProviderId) { this.fallback = provider === this.primary ? (provider === "ollama" ? "openrouter" : "ollama") : provider; }
  setFallbackEnabled(enabled: boolean) { this.fallbackEnabled = enabled; }
  getPreferences() { return { primary: this.primary, fallback: this.fallback, fallbackEnabled: this.fallbackEnabled }; }
  service(provider: ProviderId) { return this.services[provider]; }

  async run<T>(operation: (service: AIProvider) => Promise<T>, preferred = this.primary): Promise<{ value: T; provider: ProviderId }> {
    const attempted = new Set<ProviderId>();
    let provider = preferred;
    for (let attempt = 0; attempt < (this.fallbackEnabled ? 2 : 1); attempt++) {
      if (attempted.has(provider)) break;
      attempted.add(provider);
      try {
        return { value: await operation(this.services[provider]), provider };
      } catch (error) {
        console.warn(`[provider-manager] ${provider} failed`, { code: (error as { code?: string })?.code ?? "UNKNOWN" });
        if (!this.fallbackEnabled || attempt === 1) throw error;
        provider = this.fallback;
      }
    }
    throw new Error(`No AI provider completed the request.`);
  }

  async test(provider: ProviderId) {
    const service = this.services[provider];
    if (!service.configured) return { provider, status: "Disconnected", message: `${provider} is not configured.` };
    try {
      const available = await service.isAvailable?.();
      return { provider, status: available === false ? "Disconnected" : "Connected", message: available === false ? `${provider} is unavailable.` : `${provider} is available.` };
    } catch (error) {
      return { provider, status: "Error", message: (error as Error).message };
    }
  }
}
