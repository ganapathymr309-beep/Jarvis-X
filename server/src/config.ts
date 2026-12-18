import "dotenv/config";
import { delimiter, resolve } from "node:path";
import { z } from "zod";

const environmentSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  OPENROUTER_API_KEY: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().min(1).optional()
  ),
  OPENROUTER_MODEL: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().min(1).max(200).default("openai/gpt-4o-mini")
  ),
  OPENROUTER_VISION_MODEL: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().min(1).max(200).default("openai/gpt-4o-mini")
  ),
  OPENROUTER_BASE_URL: z.string().url().default("https://openrouter.ai/api/v1"),
  AI_PROVIDER: z.enum(["auto", "ollama", "openrouter"]).default("ollama"),
  AI_FALLBACK_PROVIDER: z.enum(["ollama", "openrouter"]).default("openrouter"),
  OLLAMA_BASE_URL: z.string().url().default("http://localhost:11434"),
  OLLAMA_MODEL: z.string().trim().min(1).max(100).default("llama3.2:3b"),
  OLLAMA_VISION_MODEL: z.string().trim().min(1).max(100).default("llava:7b"),
  FRONTEND_ORIGINS: z.string().default("http://localhost:5173,http://127.0.0.1:5173"),
  CHAT_RATE_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
  VOICE_WAKE_ENGINE: z.enum(["browser", "local", "disabled"]).default("browser"),
  VOICE_RECOGNITION_MODE: z.enum(["browser", "manual"]).default("browser"),
  VOICE_LOCAL_WAKE_URL: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().url().optional()
  ),
  VOICE_RECOGNITION_FALLBACK: z.enum(["manual", "disabled"]).default("manual"),
  JARVIS_APPROVED_DIRS: z.string().default("")
  ,DATABASE_URL: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().optional()
  ),
  SESSION_SECRET: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().min(16).default("development-only-change-this-session-secret")
  ),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development")
});

export function parseServerEnvironment(environment: NodeJS.ProcessEnv) {
  const parsedEnvironment = environmentSchema.safeParse(environment);
  if (!parsedEnvironment.success) {
    throw new Error(`Invalid server environment: ${parsedEnvironment.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  }
  return parsedEnvironment.data;
}

const parsedEnvironment = parseServerEnvironment(process.env);

const configuredApprovedDirectories = parsedEnvironment.JARVIS_APPROVED_DIRS
  .split(delimiter)
  .map((directory) => directory.trim())
  .filter(Boolean);

export const config = {
  port: parsedEnvironment.PORT,
  databaseUrl: parsedEnvironment.DATABASE_URL,
  sessionSecret: parsedEnvironment.SESSION_SECRET,
  nodeEnv: parsedEnvironment.NODE_ENV,
  openRouterApiKey: parsedEnvironment.OPENROUTER_API_KEY,
  openRouterBaseUrl: parsedEnvironment.OPENROUTER_BASE_URL.replace(/\/+$/, ""),
  openRouterModel: parsedEnvironment.OPENROUTER_MODEL,
  openRouterVisionModel: parsedEnvironment.OPENROUTER_VISION_MODEL,
  openrouterApiKey: parsedEnvironment.OPENROUTER_API_KEY,
  openrouterBaseUrl: parsedEnvironment.OPENROUTER_BASE_URL.replace(/\/+$/, ""),
  openrouterModel: parsedEnvironment.OPENROUTER_MODEL,
  openrouterVisionModel: parsedEnvironment.OPENROUTER_VISION_MODEL,
  ollamaBaseUrl: parsedEnvironment.OLLAMA_BASE_URL.replace(/\/+$/, ""),
  ollamaModel: parsedEnvironment.OLLAMA_MODEL,
  ollamaVisionModel: parsedEnvironment.OLLAMA_VISION_MODEL,
  defaultAIProvider: parsedEnvironment.AI_PROVIDER,
  fallbackAIProvider: parsedEnvironment.AI_FALLBACK_PROVIDER,
  frontendOrigins: parsedEnvironment.FRONTEND_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean),
  chatRateLimit: parsedEnvironment.CHAT_RATE_LIMIT,
  voiceWakeEngine: parsedEnvironment.VOICE_WAKE_ENGINE,
  voiceRecognitionMode: parsedEnvironment.VOICE_RECOGNITION_MODE,
  voiceLocalWakeUrlConfigured: Boolean(parsedEnvironment.VOICE_LOCAL_WAKE_URL),
  voiceRecognitionFallback: parsedEnvironment.VOICE_RECOGNITION_FALLBACK,
  approvedDirectories: (configuredApprovedDirectories.length > 0
    ? configuredApprovedDirectories
    : [resolve(process.cwd(), "data", "approved-files")]).map((directory) => resolve(directory))
};
