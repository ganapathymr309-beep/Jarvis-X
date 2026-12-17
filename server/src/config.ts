import "dotenv/config";
import { delimiter, resolve } from "node:path";
import { z } from "zod";

const environmentSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  GEMINI_API_KEY: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().min(1).optional()
  ),
  GEMINI_MODEL: z.string().trim().min(1).max(100).default("gemini-4-hydrogen"),
  GEMINI_VISION_MODEL: z.string().trim().min(1).max(100).default("gemini-4-hydrogen"),
  GEMINI_RPM: z.coerce.number().int().min(1).max(3).default(3),
  GEMINI_TPM: z.coerce.number().int().min(1).max(10_000).default(10_000),
  GEMINI_RPD: z.coerce.number().int().min(1).max(10).default(10),
  GEMINI_QUOTA_TIME_ZONE: z.string().trim().min(1).max(80).default("UTC"),
  GEMINI_USAGE_DB_PATH: z.string().trim().min(1).default(resolve(process.cwd(), "data", "gemini-usage.sqlite")),
  AI_PROVIDER: z.enum(["auto", "ollama", "gemini"]).default("ollama"),
  OLLAMA_BASE_URL: z.string().url().default("http://localhost:11434"),
  OLLAMA_MODEL: z.string().trim().min(1).max(100).default("llama3.2:3b"),
  FRONTEND_ORIGINS: z.string().default("http://localhost:5173,http://127.0.0.1:5173"),
  CHAT_RATE_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
  JARVIS_APPROVED_DIRS: z.string().default("")
  ,DATABASE_URL: z.string().trim().optional(),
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
  geminiApiKey: parsedEnvironment.GEMINI_API_KEY,
  geminiModel: parsedEnvironment.GEMINI_MODEL,
  geminiVisionModel: parsedEnvironment.GEMINI_VISION_MODEL,
  geminiQuota: {
    requestsPerMinute: parsedEnvironment.GEMINI_RPM,
    tokensPerMinute: parsedEnvironment.GEMINI_TPM,
    requestsPerDay: parsedEnvironment.GEMINI_RPD,
    timeZone: parsedEnvironment.GEMINI_QUOTA_TIME_ZONE,
    databasePath: resolve(parsedEnvironment.GEMINI_USAGE_DB_PATH)
  },
  ollamaBaseUrl: parsedEnvironment.OLLAMA_BASE_URL.replace(/\/+$/, ""),
  ollamaModel: parsedEnvironment.OLLAMA_MODEL,
  defaultAIProvider: parsedEnvironment.AI_PROVIDER,
  frontendOrigins: parsedEnvironment.FRONTEND_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean),
  chatRateLimit: parsedEnvironment.CHAT_RATE_LIMIT,
  approvedDirectories: (configuredApprovedDirectories.length > 0
    ? configuredApprovedDirectories
    : [resolve(process.cwd(), "data", "approved-files")]).map((directory) => resolve(directory))
};
