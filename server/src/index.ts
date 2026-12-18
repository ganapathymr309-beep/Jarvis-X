import { createApp } from "./app.js";
import { FileMemoryStore } from "./agent/memory-store.js";
import { config } from "./config.js";
import { OpenRouterService } from "./openrouter-service.js";

const openRouterService = new OpenRouterService(
  config.openRouterApiKey,
  config.openRouterModel,
  config.openRouterVisionModel,
  config.openRouterBaseUrl
);
const memoryStore = new FileMemoryStore();
const app = createApp(openRouterService, undefined, undefined, memoryStore);
const server = app.listen(config.port, config.nodeEnv === "production" ? "0.0.0.0" : "127.0.0.1", () => {
  console.log(`JARVIS API listening on port ${config.port}`);
  console.log(`Default AI provider: ${config.defaultAIProvider}`);
  console.log(`OpenRouter configuration: ${openRouterService.configured ? "configured" : "missing OPENROUTER_API_KEY"}`);
  console.log(`OpenRouter model: ${openRouterService.model}`);
  console.log(`OpenRouter vision model: ${openRouterService.visionModel}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => {
      memoryStore.close();
      process.exit(0);
    });
  });
}
