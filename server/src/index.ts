import { createApp } from "./app.js";
import { FileMemoryStore } from "./agent/memory-store.js";
import { config } from "./config.js";
import { GeminiService } from "./gemini-service.js";

const geminiService = new GeminiService(
  config.geminiApiKey,
  config.geminiModel,
  config.geminiVisionModel,
  { quota: config.geminiQuota }
);
const memoryStore = new FileMemoryStore();
const app = createApp(geminiService, undefined, undefined, memoryStore);
const server = app.listen(config.port, config.nodeEnv === "production" ? "0.0.0.0" : "127.0.0.1", () => {
  console.log(`JARVIS API listening on port ${config.port}`);
  console.log(`Default AI provider: ${config.defaultAIProvider}`);
  console.log(`Gemini configuration: ${geminiService.configured ? "configured" : "missing GEMINI_API_KEY"}`);
  console.log(`Gemini model: ${geminiService.model}`);
  console.log(`Gemini vision model: ${geminiService.visionModel}`);
  console.log(`Gemini local limits: ${config.geminiQuota.requestsPerMinute} RPM, ${config.geminiQuota.tokensPerMinute} estimated TPM, ${config.geminiQuota.requestsPerDay} RPD`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => {
      memoryStore.close();
      process.exit(0);
    });
  });
}
