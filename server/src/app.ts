import cors from "cors";
import express, { type ErrorRequestHandler, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { AgentEngine, AgentEngineError } from "./agent/engine.js";
import { assertSafeMemoryContent, FileMemoryStore, memoryKindSchema } from "./agent/memory-store.js";
import type { ApprovedMemory } from "./agent/memory-store.js";
import type { MemoryStore } from "./agent/memory-store.js";
import { FilePersonalDataStore } from "./agent/personal-data-store.js";
import type { PersonalDataStore } from "./agent/personal-data-store.js";
import { FileAgentTaskStore } from "./agent/store.js";
import { artifactDirectory, createAgentToolRegistry } from "./agent/tools.js";
import type { AgentAI, AgentPlanValidator, AIProviderId, ConversationMessage } from "./agent/types.js";
import { config } from "./config.js";
import { OpenRouterService, AIProviderError, type AIProvider } from "./openrouter-service.js";
import { OllamaService } from "./ollama-service.js";
import { SpecializedAgentRegistry } from "./agent/specialized-agents.js";
import { routeModel, type ModelPreference } from "./model-router.js";
import { createUsageStore } from "./usage-store-factory.js";
import { AccountStoreError, sessionCookieName, type UserPreferences } from "./account-store.js";
import { createAccountStore } from "./account-store-factory.js";
import { executeDesktopAction, validateDesktopAction, type DesktopAction } from "./desktop-action-engine.js";
import { getSystemMetrics } from "./system-metrics.js";
import { isValidPin, PersonalAccessStore } from "./personal-access-store.js";

const chatRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
  message: z.string().trim().min(1, "Message must not be empty.").max(12000),
  previousInteractionId: z.string().trim().min(1).max(256).optional(),
  requestId: z.string().uuid().optional(),
  provider: z.enum(["auto", "ollama", "openrouter"]).default(
    config.defaultAIProvider === "auto" ? "auto" : config.defaultAIProvider
  ),
  conversationHistory: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().trim().min(1).max(1000)
  }).strict()).max(12).default([])
});
const agentTaskRequestSchema = chatRequestSchema.extend({
  provider: z.enum(["auto", "ollama", "openrouter"]).default("ollama")
});
const sessionIdSchema = z.string().trim().min(1).max(128);
const approvalRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
  action: z.enum(["approve", "reject"])
}).strict();
const agentTaskControlSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
  action: z.enum(["pause", "resume", "cancel"])
}).strict();
const memoryIdSchema = z.string().uuid();
const memoryReadQuerySchema = z.object({ sessionId: z.string().trim().min(1).max(128) }).strict();
const memorySearchQuerySchema = memoryReadQuerySchema.extend({
  query: z.string().trim().min(2).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(10)
}).strict();
const memoryWriteSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
  content: z.string().trim().min(1).max(2000),
  tags: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
  kind: memoryKindSchema.default("context"),
  consent: z.literal(true)
}).strict();
const visionQuerySchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
  question: z.string().trim().min(1).max(2000),
  provider: z.enum(["auto", "ollama", "openrouter"]).default(
    config.defaultAIProvider === "auto" ? "auto" : config.defaultAIProvider
  )
}).strict();
const artifactIdSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:pdf|md)$/i);
const registrationSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(128)
}).strict();
const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128)
}).strict();
const providerSettingsSchema = z.object({
  provider: z.enum(["ollama", "openrouter"]),
  model: z.string().trim().min(1).max(200),
  baseUrl: z.string().url().max(500),
  apiKey: z.string().trim().max(500).optional(),
  visionModel: z.string().trim().min(1).max(200).optional()
}).strict();

export function createApp(
  openRouterService: AIProvider = new OpenRouterService(
    config.openrouterApiKey,
    config.openrouterModel,
    config.openrouterVisionModel,
    config.openrouterBaseUrl
  ),
  injectedAgentEngine?: AgentEngine,
  injectedPersonalDataStore?: PersonalDataStore,
  injectedMemoryStore?: MemoryStore,
  ollamaService: AIProvider = new OllamaService(config.ollamaBaseUrl, config.ollamaModel, fetch, 300_000, console, config.ollamaVisionModel),
  injectedPersonalAccessStore?: PersonalAccessStore
) {
  const app = express();
  const usageStore = createUsageStore();
  const accountStore = createAccountStore();
  const personalAccessStore = injectedPersonalAccessStore ?? new PersonalAccessStore();
  const allowedOrigins = new Set(config.frontendOrigins);
  const agentAI = createAgentAIAdapter(() => openRouterService, () => ollamaService);
  const personalDataStore = injectedPersonalDataStore ?? new FilePersonalDataStore();
  const memoryStore = injectedMemoryStore ?? new FileMemoryStore();
  const taskStore = new FileAgentTaskStore();
  const agentTools = createAgentToolRegistry(agentAI, {
    approvedDirectories: config.approvedDirectories,
    personalDataStore,
    memoryStore,
    taskHistoryStore: taskStore
  });
  const specializedAgents = new SpecializedAgentRegistry(agentTools, [], async () => {
    if (config.defaultAIProvider === "ollama") {
      if (!(await ollamaService.isAvailable?.())) return { healthy: false, error: "Ollama is unreachable." };
      if (ollamaService instanceof OllamaService && !(await ollamaService.isModelAvailable())) {
        return { healthy: false, error: `Ollama model "${ollamaService.model}" is unavailable.` };
      }
      return { healthy: true };
    }
    if (!(await openRouterService.isAvailable?.())) return { healthy: false, error: "OpenRouter is unavailable." };
    return { healthy: true };
  });
  const agentEngine = injectedAgentEngine ?? new AgentEngine(
    agentAI,
    agentTools,
    taskStore,
    undefined,
    undefined,
    specializedAgents
  );

  app.disable("x-powered-by");
  app.use(cors({
    credentials: true,
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error("Origin is not allowed by CORS."));
    }
  }));
  app.use(express.json({ limit: "64kb" }));

  app.use((request, response, next) => {
    if (!personalAccessStore.isConfigured()) {
      next();
      return;
    }
    const allowed = [
      "/api/personal-access/",
      "/api/auth/",
      "/api/health",
      "/api/csrf"
    ].some((path) => request.path === path || request.path.startsWith(path));
    if (allowed) {
      next();
      return;
    }
    const accessToken = readCookie(request.headers.cookie, "jarvis_personal_access");
    if (personalAccessStore.hasSession(accessToken)) {
      next();
      return;
    }
    response.status(423).json({ error: { code: "PERSONAL_ACCESS_LOCKED", message: "JARVIS is locked. Unlock with your PIN." } });
  });

  app.get("/api/health", (_request, response) => {
    response.json({
      status: "ok",
      database: config.databaseUrl ? "postgresql" : "sqlite",
      environment: config.nodeEnv
    });
  });

  app.get("/api/csrf", (_request, response) => {
    const token = randomBytes(32).toString("base64url");
    response.setHeader("Set-Cookie", `jarvis_csrf=${token}; Path=/; HttpOnly; SameSite=Lax${config.nodeEnv === "production" ? "; Secure" : ""}`);
    response.json({ csrfToken: token });
  });

  app.use((request, response, next) => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
      next();
      return;
    }
    if (!readSessionCookie(request.headers.cookie)) {
      next();
      return;
    }
    const origin = request.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      response.status(403).json({ error: { code: "CSRF_ORIGIN_REJECTED", message: "Cross-origin request rejected." } });
      return;
    }
    const csrfCookie = readCookie(request.headers.cookie, "jarvis_csrf");
    const csrfHeader = request.headers["x-csrf-token"];
    if (!csrfCookie || typeof csrfHeader !== "string" || csrfCookie !== csrfHeader) {
      response.status(403).json({ error: { code: "CSRF_TOKEN_REQUIRED", message: "A valid CSRF token is required." } });
      return;
    }
    next();
  });

  const chatLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.chatRateLimit,
    standardHeaders: true,
    legacyHeaders: false,
    handler(_request, response) {
      response.status(429).json({
        error: {
          code: "CHAT_RATE_LIMITED",
          message: "Too many chat requests. Please wait a moment and try again."
        }
      });
    }
  });
  const visionLimiter = rateLimit({
    windowMs: 60_000,
    limit: 6,
    standardHeaders: true,
    legacyHeaders: false,
    handler(_request, response) {
      response.status(429).json({
        error: {
          code: "VISION_RATE_LIMITED",
          message: "Too many image analyses were requested. Wait a moment before trying again."
        }
      });
    }
  });

  const authLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    handler(_request, response) {
      response.status(429).json({
        error: { code: "AUTH_RATE_LIMITED", message: "Too many authentication attempts. Please wait and try again." }
      });
    }
  });

  app.get("/api/status", async (request, response, next) => {
    const parsedSession = sessionIdSchema.safeParse(request.query.sessionId);
    if (!parsedSession.success) {
      response.status(400).json({
        error: { code: "INVALID_SESSION_ID", message: "A valid sessionId query parameter is required." }
      });
      return;
    }

    try {
      const [ollamaHealth, openrouterHealth] = await Promise.all([
        checkProviderHealth(ollamaService),
        checkProviderHealth(openRouterService)
      ]);
      const defaultAgentProvider = config.defaultAIProvider === "openrouter" ? openrouterHealth : ollamaHealth;
      const agentStatus = await agentEngine.status(parsedSession.data, {
        healthy: defaultAgentProvider.status === "Connected",
        ...(defaultAgentProvider.message ? { error: defaultAgentProvider.message } : {})
      });
      const [managedTasksResult, remindersResult, memoriesResult, memoryCountResult] = await Promise.allSettled([
        personalDataStore.listTasks(parsedSession.data),
        personalDataStore.listReminders(parsedSession.data),
        memoryStore.list(parsedSession.data, 20),
        memoryStore.count(parsedSession.data)
      ]);
      const memoryResults = [memoriesResult, memoryCountResult];
      const memorySuccessCount = memoryResults.filter((result) => result.status === "fulfilled").length;
      const memoryStatus = memorySuccessCount === 2 ? "Connected" : memorySuccessCount === 0 ? "Disconnected" : "Degraded";
      const memoryFailure = memoryResults.find((result) => result.status === "rejected");
      const memoryError = memoryFailure?.status === "rejected"
        ? statusError(memoryFailure.reason)
        : undefined;
      const managedTasks = managedTasksResult.status === "fulfilled" ? managedTasksResult.value : [];
      const reminders = remindersResult.status === "fulfilled" ? remindersResult.value : [];
      const memories = memoriesResult.status === "fulfilled" ? memoriesResult.value : [];
      const memoryCount = memoryCountResult.status === "fulfilled" ? memoryCountResult.value : undefined;
      response.json({
        backend: "Connected",
        defaultProvider: config.defaultAIProvider,
        providers: {
          ollama: { status: ollamaHealth.status, model: ollamaService.model, ...(ollamaHealth.message ? { error: ollamaHealth.message } : {}) },
          openrouter: { status: openrouterHealth.status, model: openRouterService.model, ...(openrouterHealth.message ? { error: openrouterHealth.message } : {}) }
        },
        openrouter: {
          status: openrouterHealth.status,
          connected: openrouterHealth.status === "Connected",
          ...(openrouterHealth.message ? { error: openrouterHealth.message } : {}),
          model: openRouterService.model,
          visionModel: openRouterService.visionModel ?? "Not reported",
          usage: openRouterService.getUsageStats?.()
        },
        voice: {
          wakeEngine: config.voiceWakeEngine,
          recognitionMode: config.voiceRecognitionMode,
          fallback: config.voiceRecognitionFallback,
          localWakeUrlConfigured: config.voiceLocalWakeUrlConfigured,
          browserWakeIsOffline: false,
          localWakeReady: false
        },
        memory: {
          status: memoryStatus,
          connected: memoryStatus === "Connected",
          scope: "Session-scoped persistent SQLite memory",
          ...(memoryCount !== undefined ? { savedCount: memoryCount } : {}),
          ...(memoryError ? { error: memoryError } : {})
        },
        memories: memories.map((memory) => ({
          id: memory.id,
          content: memory.content,
          tags: memory.tags,
          kind: memory.kind,
          createdAt: memory.createdAt,
          updatedAt: memory.updatedAt,
          ...(memory.sourceTaskId ? { sourceTaskId: memory.sourceTaskId } : {})
        })),
        managedTasks: managedTasks.map((task) => ({
          id: task.id,
          title: task.title,
          ...(task.description ? { description: task.description } : {}),
          priority: task.priority,
          ...(task.dueAt ? { dueAt: task.dueAt } : {}),
          status: task.status,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt
        })),
        reminders: reminders.map((reminder) => ({
          ...reminder,
          state: Date.parse(reminder.remindAt) <= Date.now() ? "due" : "scheduled"
        })),
        ...agentStatus
      });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/system/metrics", async (_request, response, next) => {
    try {
      response.set("Cache-Control", "no-store");
      response.json(await getSystemMetrics());
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/providers/settings", async (request, response, next) => {
    const parsed = providerSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_PROVIDER_SETTINGS", message: parsed.error.issues[0]?.message ?? "Invalid provider settings." } });
      return;
    }
    try {
      const settings = parsed.data;
      if (settings.provider === "openrouter") {
        openRouterService = new OpenRouterService(settings.apiKey || config.openrouterApiKey, settings.model, settings.model, settings.baseUrl);
      } else {
        ollamaService = new OllamaService(settings.baseUrl, settings.model, fetch, 300_000, console, settings.visionModel || config.ollamaVisionModel);
      }
      response.json({
        provider: settings.provider,
        model: settings.model,
        visionModel: settings.visionModel,
        baseUrl: settings.baseUrl,
        apiKeyConfigured: settings.provider === "openrouter" ? Boolean(settings.apiKey || config.openrouterApiKey) : undefined
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/providers/test", async (request, response, next) => {
    const parsed = providerSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_PROVIDER_SETTINGS", message: parsed.error.issues[0]?.message ?? "Invalid provider settings." } });
      return;
    }
    try {
      const settings = parsed.data;
      const service: AIProvider = settings.provider === "openrouter"
        ? new OpenRouterService(settings.apiKey || config.openrouterApiKey, settings.model, settings.model, settings.baseUrl)
        : new OllamaService(settings.baseUrl, settings.model, fetch, 300_000, console, settings.visionModel || config.ollamaVisionModel);
      if (!service.configured) {
        response.status(503).json({ provider: settings.provider, status: "Disconnected", message: `${settings.provider} is not configured.` });
        return;
      }
      const result = await service.generateReply("Reply with exactly: JARVIS provider OK");
      response.json({ provider: settings.provider, status: "Connected", model: settings.model, reply: result.reply });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/personal-access/status", (request, response) => {
    response.set("Cache-Control", "no-store");
    const token = readCookie(request.headers.cookie, "jarvis_personal_access");
    response.json(personalAccessStore.status(token));
  });

  app.post("/api/personal-access/setup", (request, response) => {
    const parsed = z.object({ pin: z.string(), confirmPin: z.string() }).strict().safeParse(request.body);
    if (!parsed.success || parsed.data.pin !== parsed.data.confirmPin || !isValidPin(parsed.data.pin)) {
      response.status(400).json({ error: { code: "INVALID_PIN", message: "Enter matching PIN codes containing 4 to 8 digits." } });
      return;
    }
    try {
      personalAccessStore.setup(parsed.data.pin);
      const token = personalAccessStore.createSession();
      setPersonalAccessCookie(response, token);
      response.status(201).json({ configured: true, unlocked: true });
    } catch (error) {
      response.status(409).json({ error: { code: "PIN_SETUP_FAILED", message: error instanceof Error ? error.message : "PIN setup failed." } });
    }
  });

  app.post("/api/personal-access/unlock", (request, response) => {
    const parsed = z.object({ pin: z.string().min(1).max(8) }).strict().safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_PIN", message: "A valid PIN is required." } });
      return;
    }
    const result = personalAccessStore.verify(parsed.data.pin);
    if (result.status === "blocked") {
      response.status(429).json({ error: { code: "PERSONAL_ACCESS_BLOCKED", message: "Too many incorrect attempts. Try again later.", retryAt: "retryAt" in result ? result.retryAt : undefined } });
      return;
    }
    if (result.status !== "valid") {
      response.status(401).json({ error: { code: "INVALID_PIN", message: "Incorrect PIN.", attemptsRemaining: "attemptsRemaining" in result ? result.attemptsRemaining : 0 } });
      return;
    }
    const token = personalAccessStore.createSession();
    setPersonalAccessCookie(response, token);
    response.json({ configured: true, unlocked: true });
  });

  app.post("/api/personal-access/change", (request, response) => {
    const accessToken = readCookie(request.headers.cookie, "jarvis_personal_access");
    if (!personalAccessStore.hasSession(accessToken)) {
      response.status(423).json({ error: { code: "PERSONAL_ACCESS_LOCKED", message: "Unlock JARVIS before changing the PIN." } });
      return;
    }
    const parsed = z.object({ currentPin: z.string(), newPin: z.string(), confirmPin: z.string() }).strict().safeParse(request.body);
    if (!parsed.success || parsed.data.newPin !== parsed.data.confirmPin || !isValidPin(parsed.data.newPin)) {
      response.status(400).json({ error: { code: "INVALID_PIN", message: "Enter the current PIN and matching 4 to 8 digit new PIN." } });
      return;
    }
    const result = personalAccessStore.change(parsed.data.currentPin, parsed.data.newPin);
    if (result.status !== "changed") {
      response.status(result.status === "blocked" ? 429 : 401).json({ error: { code: result.status === "blocked" ? "PERSONAL_ACCESS_BLOCKED" : "INVALID_PIN", message: result.status === "blocked" ? "Too many incorrect attempts." : "The current PIN is incorrect." } });
      return;
    }
    response.json({ changed: true });
  });

  app.post("/api/personal-access/touch", (request, response) => {
    const token = readCookie(request.headers.cookie, "jarvis_personal_access");
    if (!token || !personalAccessStore.touch(token)) {
      clearPersonalAccessCookie(response);
      response.status(423).json({ error: { code: "PERSONAL_ACCESS_LOCKED", message: "JARVIS access expired." } });
      return;
    }
    setPersonalAccessCookie(response, token);
    response.status(204).end();
  });

  app.post("/api/personal-access/lock", (request, response) => {
    const token = readCookie(request.headers.cookie, "jarvis_personal_access");
    if (token) personalAccessStore.revoke(token);
    clearPersonalAccessCookie(response);
    response.status(204).end();
  });

  app.post("/api/auth/register", authLimiter, async (request, response, next) => {
    const parsed = registrationSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: { code: "INVALID_REGISTRATION", message: parsed.error.issues[0]?.message ?? "Valid name, email and password are required." }
      });
      return;
    }
    try {
      const result = await accountStore.register(parsed.data.name, parsed.data.email, parsed.data.password);
      setSessionCookie(response, result.sessionId);
      response.status(201).json({ user: result.user, preferences: await accountStore.getPreferences(result.user.id) });
    } catch (error) { next(error); }
  });

  app.post("/api/auth/login", authLimiter, async (request, response, next) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_LOGIN", message: "Email and password are required." } });
      return;
    }
    try {
      const result = await accountStore.login(parsed.data.email, parsed.data.password);
      setSessionCookie(response, result.sessionId);
      response.json({ user: result.user, preferences: await accountStore.getPreferences(result.user.id) });
    } catch (error) { next(error); }
  });

  app.post("/api/auth/logout", async (request, response) => {
    const sessionId = readSessionCookie(request.headers.cookie);
    if (sessionId) await accountStore.logout(sessionId);
    clearSessionCookie(response);
    response.status(204).end();
  });

  app.get("/api/auth/me", async (request, response) => {
    const sessionId = readSessionCookie(request.headers.cookie);
    const user = sessionId ? await accountStore.getUser(sessionId) : undefined;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHORIZED", message: "Sign in to access this account." } });
      return;
    }
    response.json({ user, preferences: await accountStore.getPreferences(user.id) });
  });

  app.put("/api/auth/preferences", async (request, response) => {
    const sessionId = readSessionCookie(request.headers.cookie);
    const user = sessionId ? await accountStore.getUser(sessionId) : undefined;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHORIZED", message: "Sign in to save preferences." } });
      return;
    }
    const current = await accountStore.getPreferences(user.id);
    const parsed = z.object({
      theme: z.string().max(40).optional(),
      accentColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
      fontSize: z.enum(["small", "medium", "large"]).optional(),
      interfaceDensity: z.enum(["compact", "comfortable", "expanded"]).optional(),
      assistantName: z.string().trim().min(1).max(40).optional(),
      assistantPersonality: z.string().max(40).optional(),
      responseTone: z.enum(["formal", "friendly", "professional", "concise"]).optional(),
      modelPreference: z.enum(["auto", "ollama", "openrouter"]).optional(),
      language: z.string().max(20).optional(),
      voiceURI: z.string().max(256).optional(),
      wakeWordEnabled: z.boolean().optional(),
      layoutConfiguration: z.record(z.string(), z.unknown()).optional()
    }).strict().safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_PREFERENCES", message: "One or more preferences are invalid." } });
      return;
    }
    const preferences: UserPreferences = {
      ...current,
      ...parsed.data
    };
    await accountStore.savePreferences(user.id, preferences);
    response.json({ preferences });
  });

  app.post("/api/devices/pairing", async (request, response) => {
    const sessionId = readSessionCookie(request.headers.cookie);
    const user = sessionId ? await accountStore.getUser(sessionId) : undefined;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHORIZED", message: "Sign in before pairing a desktop device." } });
      return;
    }
    const deviceName = typeof request.body?.deviceName === "string" ? request.body.deviceName : "Windows Companion";
    response.json(await accountStore.createDevicePairing(user.id, deviceName));
  });

  app.post("/api/devices/pair", async (request, response, next) => {
    const code = typeof request.body?.code === "string" ? request.body.code.trim() : "";
    const deviceName = typeof request.body?.deviceName === "string" ? request.body.deviceName : "Windows Companion";
    if (!/^\d{6}$/.test(code)) {
      response.status(400).json({ error: { code: "INVALID_PAIRING_CODE", message: "Enter the six-digit pairing code." } });
      return;
    }
    try {
      response.json(await accountStore.pairDevice(code, deviceName));
    } catch (error) { next(error); }
  });

  app.get("/api/devices", async (request, response) => {
    const sessionId = readSessionCookie(request.headers.cookie);
    const user = sessionId ? await accountStore.getUser(sessionId) : undefined;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHORIZED", message: "Sign in before listing devices." } });
      return;
    }
    response.json({ devices: await accountStore.listDevices(user.id) });
  });

  app.post("/api/devices/:deviceId/revoke", async (request, response) => {
    const sessionId = readSessionCookie(request.headers.cookie);
    const user = sessionId ? await accountStore.getUser(sessionId) : undefined;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHORIZED", message: "Sign in before revoking a device." } });
      return;
    }
    const revoked = await accountStore.revokeDevice(user.id, request.params.deviceId);
    if (!revoked) {
      response.status(404).json({ error: { code: "DEVICE_NOT_FOUND", message: "This device is not available to revoke." } });
      return;
    }
    response.status(204).end();
  });

  app.post("/api/devices/actions", async (request, response, next) => {
    const deviceId = typeof request.headers["x-device-id"] === "string" ? request.headers["x-device-id"] : "";
    const credential = typeof request.headers["x-device-credential"] === "string" ? request.headers["x-device-credential"] : "";
    const device = await accountStore.validateDeviceCredential(deviceId, credential);
    if (!device) {
      response.status(401).json({ error: { code: "DEVICE_UNAUTHORIZED", message: "Pair this Windows device or sign in again." } });
      return;
    }
    const parsed = z.object({
      action: z.enum(["open_app", "close_app", "open_url", "open_folder", "open_contact_chat"]),
      applicationId: z.string().max(40).optional(),
      url: z.string().max(2048).optional(),
      folder: z.string().max(2048).optional(),
      phone: z.string().max(16).optional(),
      browserId: z.enum(["chrome", "edge"]).optional()
    }).strict().safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_DESKTOP_ACTION", message: "The desktop action is invalid." } });
      return;
    }
    if (!validateDesktopAction(parsed.data as DesktopAction)) {
      response.status(400).json({ error: { code: "DESKTOP_ACTION_NOT_ALLOWED", message: "This action is not in the approved desktop capability registry." } });
      return;
    }
    try {
      const result = await executeDesktopAction(parsed.data as DesktopAction);
      response.status(result.succeeded ? 200 : 502).json({ result, device: { id: device.id, name: device.deviceName } });
    } catch (error) { next(error); }
  });

  app.get("/api/usage", async (request, response, next) => {
    const parsedSession = sessionIdSchema.safeParse(request.query.sessionId);
    if (!parsedSession.success) {
      response.status(400).json({
        error: { code: "INVALID_SESSION_ID", message: "A valid sessionId query parameter is required." }
      });
      return;
    }
    try {
      response.json({
        usage: await usageStore.summarize(parsedSession.data),
        disclaimer: "Ollama counts are provider-reported where returned. Saved avoided-token and cost figures are estimates, not executed OpenRouter calls."
      });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/memories", async (request, response, next) => {
    const parsed = memoryReadQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_MEMORY_REQUEST", message: parsed.error.issues[0]?.message ?? "A valid sessionId is required." } });
      return;
    }
    try {
      response.json({ memories: (await memoryStore.list(parsed.data.sessionId, 100)).map(publicMemory) });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/memories/search", async (request, response, next) => {
    const parsed = memorySearchQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_MEMORY_SEARCH", message: parsed.error.issues[0]?.message ?? "A valid query and sessionId are required." } });
      return;
    }
    try {
      const memories = await memoryStore.search(parsed.data.sessionId, parsed.data.query, parsed.data.limit);
      response.json({ memories: memories.map(publicMemory) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/memories", async (request, response, next) => {
    const parsed = memoryWriteSchema.extend({ sourceTaskId: z.string().uuid().optional() }).safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_MEMORY", message: parsed.error.issues[0]?.message ?? "Review the memory details and confirm storage consent." } });
      return;
    }
    try {
      assertSafeMemoryContent(parsed.data.content);
    } catch (error) {
      response.status(400).json({
        error: {
          code: "SENSITIVE_MEMORY_REJECTED",
          message: error instanceof Error ? error.message : "Credential-like content cannot be stored."
        }
      });
      return;
    }
    try {
      const memory = await memoryStore.save(
        parsed.data.sessionId,
        parsed.data.content,
        parsed.data.tags,
        parsed.data.sourceTaskId ?? "manual",
        new Date().toISOString(),
        parsed.data.kind
      );
      response.status(201).json({ memory: publicMemory(memory) });
    } catch (error) {
      next(error);
    }
  });

  app.patch("/api/memories/:memoryId", async (request, response, next) => {
    const parsedId = memoryIdSchema.safeParse(request.params.memoryId);
    const parsed = memoryWriteSchema.safeParse(request.body);
    if (!parsedId.success || !parsed.success) {
      response.status(400).json({ error: { code: "INVALID_MEMORY", message: "A valid memory ID, details, and storage consent are required." } });
      return;
    }
    try {
      assertSafeMemoryContent(parsed.data.content);
    } catch (error) {
      response.status(400).json({
        error: {
          code: "SENSITIVE_MEMORY_REJECTED",
          message: error instanceof Error ? error.message : "Credential-like content cannot be stored."
        }
      });
      return;
    }
    try {
      const memory = await memoryStore.update(
        parsed.data.sessionId,
        parsedId.data,
        parsed.data.content,
        parsed.data.tags,
        parsed.data.kind,
        new Date().toISOString()
      );
      if (!memory) {
        response.status(404).json({ error: { code: "MEMORY_NOT_FOUND", message: "This memory was not found in the current session." } });
        return;
      }
      response.json({ memory: publicMemory(memory) });
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/memories/:memoryId", async (request, response, next) => {
    const parsedId = memoryIdSchema.safeParse(request.params.memoryId);
    const parsed = z.object({
      sessionId: z.string().trim().min(1).max(128),
      consent: z.literal(true)
    }).strict().safeParse(request.body);
    if (!parsedId.success || !parsed.success) {
      response.status(400).json({ error: { code: "INVALID_MEMORY_DELETE", message: "Confirm the deletion and provide a valid sessionId." } });
      return;
    }
    try {
      if (!await memoryStore.delete(parsed.data.sessionId, parsedId.data)) {
        response.status(404).json({ error: { code: "MEMORY_NOT_FOUND", message: "This memory was not found in the current session." } });
        return;
      }
      response.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/chat/stream", chatLimiter, async (request, response, next) => {
    const parsedRequest = chatRequestSchema.safeParse(request.body);
    if (!parsedRequest.success) {
      response.status(400).json({ error: { code: "INVALID_CHAT_REQUEST", message: parsedRequest.error.issues[0]?.message ?? "Invalid chat request." } });
      return;
    }
    const preference = parsedRequest.data.provider as ModelPreference;
    let providerId: "ollama" | "openrouter";
    if (preference === "auto") {
      const ollamaAvailable = ollamaService.configured && (!ollamaService.isAvailable || await ollamaService.isAvailable().catch(() => false));
      providerId = ollamaAvailable ? "ollama" : "openrouter";
    } else {
      providerId = preference;
    }
    const service = getProviderService(providerId, openRouterService, ollamaService);
    if (!service.configured) {
      next(providerNotConfigured(providerId));
      return;
    }
    response.setHeader("Content-Type", "text/event-stream");
    response.setHeader("Cache-Control", "no-cache");
    response.setHeader("Connection", "keep-alive");
    response.flushHeaders();
    const abortController = new AbortController();
    request.on("aborted", () => abortController.abort());
    try {
      if (service.streamReply) {
        await service.streamReply(
          parsedRequest.data.message,
          (chunk) => response.write(`data: ${JSON.stringify({ chunk })}\n\n`),
          providerId === "openrouter" ? parsedRequest.data.previousInteractionId : undefined,
          parsedRequest.data.sessionId,
          parsedRequest.data.conversationHistory,
          abortController.signal
        );
      } else {
        const result = await service.generateReply(parsedRequest.data.message, providerId === "openrouter" ? parsedRequest.data.previousInteractionId : undefined, parsedRequest.data.sessionId, parsedRequest.data.conversationHistory);
        response.write(`data: ${JSON.stringify({ chunk: result.reply })}\n\n`);
      }
      response.write(`data: ${JSON.stringify({ done: true, provider: providerId })}\n\n`);
      response.end();
    } catch (error) {
      if (!response.writableEnded) {
        const providerError = error as AIProviderError;
        response.write(`event: error\ndata: ${JSON.stringify({ code: providerError.code ?? "STREAM_ERROR", message: providerError.message })}\n\n`);
        response.end();
      }
    }
  });

  app.post("/api/chat", chatLimiter, async (request, response, next) => {
    const parsedRequest = chatRequestSchema.safeParse(request.body);
    if (!parsedRequest.success) {
      response.status(400).json({
        error: {
          code: "INVALID_CHAT_REQUEST",
          message: parsedRequest.error.issues[0]?.message || "A non-empty message is required."
        }
      });
      return;
    }

    const preference = parsedRequest.data.provider as ModelPreference;
    const ollamaAvailable = ollamaService.configured
      ? ollamaService.isAvailable
        ? await ollamaService.isAvailable().catch(() => false)
        : true
      : false;
    const openrouterAvailable = openRouterService.configured;
    const decision = routeModel({
      message: parsedRequest.data.message,
      preference
    }, { ollama: ollamaAvailable, openrouter: openrouterAvailable });
    if (preference === "openrouter" && !openrouterAvailable) {
      next(providerNotConfigured("openrouter"));
      return;
    }
    if (preference === "ollama" && !ollamaAvailable) {
      next(ollamaService.configured
        ? new AIProviderError("OLLAMA_UNAVAILABLE", "Ollama could not be reached. Start the local Ollama service and try again.", 503)
        : providerNotConfigured("ollama"));
      return;
    }
    if (!ollamaAvailable && !openrouterAvailable) {
      next(new AIProviderError(
        "NO_AI_PROVIDER_AVAILABLE",
        "Neither Ollama nor OpenRouter is currently available. Check provider configuration and try again.",
        503
      ));
      return;
    }
    const startedAt = Date.now();
    try {
      let activeDecision = decision;
      let selectedProvider = getProviderService(activeDecision.provider, openRouterService, ollamaService);
      if (!selectedProvider.configured) {
        throw providerNotConfigured(activeDecision.provider);
      }
      let providerResult: { reply: string; interactionId: string };
      try {
        providerResult = await selectedProvider.generateReply(
          parsedRequest.data.message,
          activeDecision.provider === "openrouter" ? parsedRequest.data.previousInteractionId : undefined,
          parsedRequest.data.sessionId,
          parsedRequest.data.conversationHistory
        );
      } catch (error) {
        const failedProvider = activeDecision.provider;
        const fallbackProvider = config.fallbackAIProvider;
        const fallbackAvailable = fallbackProvider === "openrouter" ? openrouterAvailable : ollamaAvailable;
        if (fallbackProvider !== activeDecision.provider && fallbackAvailable) {
          activeDecision = {
            provider: fallbackProvider,
            modelMode: activeDecision.modelMode,
            reason: `${selectedProvider.model} failed for this request; ${fallbackProvider} was used as configured fallback.`
          };
          selectedProvider = getProviderService(fallbackProvider, openRouterService, ollamaService);
          providerResult = await selectedProvider.generateReply(
            parsedRequest.data.message,
            fallbackProvider === "openrouter" ? parsedRequest.data.previousInteractionId : undefined,
            parsedRequest.data.sessionId,
            parsedRequest.data.conversationHistory
          );
          usageStore.record({
            sessionId: parsedRequest.data.sessionId,
            provider: failedProvider,
            model: getProviderService(failedProvider, openRouterService, ollamaService).model,
            inputTokens: 0,
            outputTokens: 0,
            estimatedTokensAvoided: 0,
            estimatedCostUsd: 0,
            latencyMs: Date.now() - startedAt,
            routingReason: `Fallback attempt from unavailable ${failedProvider}`,
            status: "failed",
            timestamp: new Date().toISOString()
          });
        } else {
          throw error;
        }
      }
      const estimatedInput = estimateEquivalentTokens(parsedRequest.data.message);
      usageStore.record({
        sessionId: parsedRequest.data.sessionId,
        provider: activeDecision.provider,
        model: selectedProvider.model,
        inputTokens: 0,
        outputTokens: 0,
        estimatedTokensAvoided: activeDecision.provider === "ollama" ? estimatedInput + 160 : 0,
        estimatedCostUsd: 0,
        latencyMs: Date.now() - startedAt,
        routingReason: activeDecision.reason,
        status: "succeeded",
        timestamp: new Date().toISOString()
      });
      response.json({
        ...providerResult,
        model: selectedProvider.model,
        provider: activeDecision.provider,
        routing: {
          mode: activeDecision.modelMode,
          reason: activeDecision.reason
        }
      });
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/vision/analyze",
    visionLimiter,
    express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "10mb" }),
    async (request, response, next) => {
      const parsedQuery = visionQuerySchema.safeParse({
        sessionId: request.query.sessionId,
        question: request.query.question,
        provider: request.query.provider
      });
      if (!parsedQuery.success) {
        response.status(400).json({
          error: {
            code: "INVALID_VISION_REQUEST",
            message: parsedQuery.error.issues[0]?.message ?? "A sessionId and image question are required."
          }
        });
        return;
      }

      const contentType = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (!contentType || !isSupportedImageType(contentType)) {
        response.status(415).json({
          error: { code: "UNSUPPORTED_IMAGE_TYPE", message: "Upload a PNG, JPEG, or WebP image." }
        });
        return;
      }
      if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
        response.status(400).json({ error: { code: "EMPTY_IMAGE", message: "The image upload is empty." } });
        return;
      }
      if (!hasImageSignature(request.body, contentType)) {
        response.status(415).json({
          error: { code: "INVALID_IMAGE", message: "The uploaded file does not match its declared image type." }
        });
        return;
      }
      const preference = parsedQuery.data.provider as ModelPreference;
      const decision = preference === "auto"
        ? routeModel({ message: parsedQuery.data.question, preference: "auto", hasImage: true }, {
            ollama: ollamaService.configured,
            openrouter: openRouterService.configured
          })
        : { provider: preference, modelMode: "manual" as const, reason: `${preference} was explicitly selected.` };
      const selectedProvider = getProviderService(decision.provider, openRouterService, ollamaService);
      if (!selectedProvider.analyzeImage) {
        response.status(503).json({
          error: { code: "AI_VISION_UNAVAILABLE", message: "The selected AI provider does not support image analysis." }
        });
        return;
      }

      try {
        const result = await selectedProvider.analyzeImage(request.body, contentType, parsedQuery.data.question, parsedQuery.data.sessionId);
        if (!result.analysis.trim()) {
          response.status(502).json({ error: { code: "OPENROUTER_VISION_EMPTY_RESPONSE", message: "OpenRouter returned no image analysis." } });
          return;
        }
        response.json({ analysis: result.analysis, model: result.model, provider: decision.provider, routing: { mode: decision.modelMode, reason: decision.reason } });
      } catch (error) {
        next(error);
      }
    }
  );

  const agentLimiter = rateLimit({
    windowMs: 60_000,
    limit: Math.min(config.chatRateLimit, 10),
    standardHeaders: true,
    legacyHeaders: false,
    handler(_request, response) {
      response.status(429).json({
        error: {
          code: "AGENT_RATE_LIMITED",
          message: "Too many agent tasks were started. Wait a moment before trying again."
        }
      });
    }
  });

  app.post("/api/agent/tasks", agentLimiter, async (request, response, next) => {
    const parsed = agentTaskRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: {
          code: "INVALID_AGENT_TASK",
          message: parsed.error.issues[0]?.message || "A non-empty task request is required."
        }
      });
      return;
    }

    try {
      const preference = parsed.data.provider as ModelPreference;
      const ollamaAvailable = preference === "auto"
        ? ollamaService.configured
          ? ollamaService.isAvailable
            ? await ollamaService.isAvailable().catch(() => false)
            : true
          : false
        : preference === "ollama" && ollamaService.configured;
      const decision = routeModel({
        message: parsed.data.message,
        preference,
        hasTools: true
      }, { ollama: ollamaAvailable, openrouter: openRouterService.configured });
      if (!openRouterService.configured && !ollamaAvailable) {
        throw providerNotConfigured(preference === "openrouter" ? "openrouter" : "ollama");
      }
      const selectedProvider = getProviderService(decision.provider, openRouterService, ollamaService);
      if (!selectedProvider.configured) throw providerNotConfigured(decision.provider);
      const task = await agentEngine.startTask(
        parsed.data.sessionId,
        parsed.data.message,
        parsed.data.previousInteractionId,
        parsed.data.requestId,
        decision.provider,
        parsed.data.conversationHistory
      );
      response.status(202).json({ task: { ...task, provider: decision.provider, routing: { mode: decision.modelMode, reason: decision.reason } } });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/agent/tasks", async (request, response, next) => {
    const parsed = sessionIdSchema.safeParse(request.query.sessionId);
    if (!parsed.success) {
      response.status(400).json({
        error: { code: "INVALID_SESSION_ID", message: "A valid sessionId query parameter is required." }
      });
      return;
    }
    try {
      response.json({ tasks: await agentEngine.listTasks(parsed.data) });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/agent/tasks/:taskId", async (request, response, next) => {
    const parsedSession = sessionIdSchema.safeParse(request.query.sessionId);
    const parsedTaskId = z.string().uuid().safeParse(request.params.taskId);
    if (!parsedSession.success || !parsedTaskId.success) {
      response.status(400).json({
        error: { code: "INVALID_AGENT_TASK_ID", message: "A valid taskId and sessionId are required." }
      });
      return;
    }
    try {
      const task = await agentEngine.getTask(parsedTaskId.data, parsedSession.data);
      if (!task) {
        response.status(404).json({ error: { code: "AGENT_TASK_NOT_FOUND", message: "This task was not found in the current session." } });
        return;
      }
      response.json({ task });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/agent/tasks/:taskId/control", async (request, response, next) => {
    const parsedTaskId = z.string().uuid().safeParse(request.params.taskId);
    const parsedControl = agentTaskControlSchema.safeParse(request.body);
    if (!parsedTaskId.success || !parsedControl.success) {
      response.status(400).json({
        error: { code: "INVALID_AGENT_TASK_CONTROL", message: "A valid task ID, session ID, and control action are required." }
      });
      return;
    }
    try {
      const task = await agentEngine.controlTask(
        parsedTaskId.data,
        parsedControl.data.sessionId,
        parsedControl.data.action
      );
      if (!task) {
        response.status(404).json({ error: { code: "AGENT_TASK_NOT_FOUND", message: "This task was not found in the current session." } });
        return;
      }
      response.json({ task });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/agent/tasks/:taskId/approval/:stepId", async (request, response, next) => {
    const parsedTaskId = z.string().uuid().safeParse(request.params.taskId);
    const parsedStepId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).safeParse(request.params.stepId);
    const parsedAction = approvalRequestSchema.safeParse(request.body);
    if (!parsedTaskId.success || !parsedStepId.success || !parsedAction.success) {
      response.status(400).json({
        error: { code: "INVALID_AGENT_APPROVAL", message: "A valid session, task step, and approval action are required." }
      });
      return;
    }
    try {
      const task = await agentEngine.resolveApproval(
        parsedTaskId.data,
        parsedAction.data.sessionId,
        parsedStepId.data,
        parsedAction.data.action
      );
      if (!task) {
        response.status(404).json({ error: { code: "AGENT_TASK_NOT_FOUND", message: "This task was not found in the current session." } });
        return;
      }
      response.json({ task });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/agent/artifacts/:artifactId", async (request, response) => {
    const parsed = artifactIdSchema.safeParse(request.params.artifactId);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_ARTIFACT_ID", message: "The artifact identifier is invalid." } });
      return;
    }
    const extension = parsed.data.endsWith(".pdf") ? "application/pdf" : "text/markdown; charset=utf-8";
    response.type(extension);
    if (parsed.data.endsWith(".pdf") && request.query.preview === "true") {
      response.setHeader("Content-Disposition", `inline; filename="${parsed.data}"`);
      response.sendFile(resolve(artifactDirectory, parsed.data), (error) => {
        if (error && !response.headersSent) {
          const statusCode = "status" in error && typeof error.status === "number"
            ? error.status
            : "code" in error && error.code === "ENOENT" ? 404 : 500;
          response.status(statusCode === 404 ? 404 : 500).json({
            error: { code: statusCode === 404 ? "ARTIFACT_NOT_FOUND" : "ARTIFACT_DOWNLOAD_FAILED", message: statusCode === 404 ? "The requested artifact was not found." : "The artifact could not be opened." }
          });
        }
      });
      return;
    }
    response.download(resolve(artifactDirectory, parsed.data), parsed.data, (error) => {
      if (error && !response.headersSent) {
        const statusCode = "status" in error && typeof error.status === "number"
          ? error.status
          : "code" in error && error.code === "ENOENT" ? 404 : 500;
        response.status(statusCode === 404 ? 404 : 500).json({
          error: {
            code: statusCode === 404 ? "ARTIFACT_NOT_FOUND" : "ARTIFACT_DOWNLOAD_FAILED",
            message: statusCode === 404 ? "This artifact no longer exists." : "The artifact could not be downloaded."
          }
        });
      }
    });
  });

  const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (error instanceof AccountStoreError) {
      response.status(error.httpStatus).json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof AgentEngineError) {
      response.status(error.httpStatus).json({ error: { code: error.code, message: error.message } });
      return;
    }

    if (error instanceof AIProviderError) {
      if (error.retryAt !== undefined) {
        response.setHeader("Retry-After", String(Math.max(0, Math.ceil((error.retryAt - Date.now()) / 1000))));
      }
      response.status(error.httpStatus).json({
        error: {
          code: error.code,
          message: error.message
        }
      });
      return;
    }

    if (error instanceof SyntaxError && "body" in error) {
      response.status(400).json({
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON."
        }
      });
      return;
    }
    if (error && typeof error === "object" && "status" in error && error.status === 413) {
      response.status(413).json({
        error: { code: "IMAGE_TOO_LARGE", message: "Image uploads are limited to 10 MB." }
      });
      return;
    }

    console.error("[api] Unhandled request error", {
      name: error instanceof Error ? error.name : "UnknownError",
      message: error instanceof Error ? error.message : undefined,
      code: error && typeof error === "object" && "code" in error ? String(error.code) : undefined
    });
    response.status(500).json({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "The server could not complete the request."
      }
    });
  };
  app.use(errorHandler);

  return app;
}

export { chatRequestSchema };

function readSessionCookie(cookieHeader: string | undefined) {
  return readCookie(cookieHeader, sessionCookieName());
}

function readCookie(cookieHeader: string | undefined, name: string) {
  if (!cookieHeader) return undefined;
  const match = cookieHeader.split(";").map((item) => item.trim()).find((item) => item.startsWith(`${name}=`));
  return match?.slice(match.indexOf("=") + 1);
}

function setSessionCookie(response: Response, sessionId: string) {
  response.setHeader("Set-Cookie", `${sessionCookieName()}=${sessionId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 60 * 60}${config.nodeEnv === "production" ? "; Secure" : ""}`);
}

function setPersonalAccessCookie(response: Response, token: string) {
  response.setHeader("Set-Cookie", `jarvis_personal_access=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=300${config.nodeEnv === "production" ? "; Secure" : ""}`);
}

function clearPersonalAccessCookie(response: Response) {
  response.setHeader("Set-Cookie", `jarvis_personal_access=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${config.nodeEnv === "production" ? "; Secure" : ""}`);
}

function clearSessionCookie(response: Response) {
  response.setHeader("Set-Cookie", `${sessionCookieName()}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${config.nodeEnv === "production" ? "; Secure" : ""}`);
}

function estimateEquivalentTokens(message: string) {
  const chars = message.trim().length;
  return Math.max(1, Math.ceil(chars / 4));
}

function publicMemory(memory: ApprovedMemory) {
  return {
    id: memory.id,
    content: memory.content,
    tags: memory.tags,
    kind: memory.kind,
    approved: memory.approved,
    createdAt: memory.createdAt,
    updatedAt: memory.updatedAt,
    ...(memory.sourceTaskId ? { sourceTaskId: memory.sourceTaskId } : {})
  };
}

function isSupportedImageType(contentType: string): contentType is "image/jpeg" | "image/png" | "image/webp" {
  return contentType === "image/jpeg" || contentType === "image/png" || contentType === "image/webp";
}

function hasImageSignature(image: Buffer, contentType: string) {
  if (contentType === "image/png") {
    return image.length >= 8 && image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (contentType === "image/jpeg") {
    return image.length >= 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
  }
  return contentType === "image/webp" &&
    image.length >= 12 &&
    image.toString("ascii", 0, 4) === "RIFF" &&
    image.toString("ascii", 8, 12) === "WEBP";
}

function getProviderService(
  provider: AIProviderId,
  openRouterService: AIProvider,
  ollamaService: AIProvider
) {
  return provider === "openrouter" ? openRouterService : ollamaService;
}

async function checkProviderHealth(service: AIProvider) {
  if (!service.configured) {
    return { status: "Disconnected", message: "Provider is not configured." };
  }
  if (!service.isAvailable) {
    return { status: "Disconnected", message: "Provider does not expose a connectivity check." };
  }
  try {
    if (!(await service.isAvailable())) {
      return { status: "Disconnected", message: "Provider endpoint is unreachable or rejected the configured credentials." };
    }
    if (service.isModelAvailable && !(await service.isModelAvailable())) {
      return { status: "Model unavailable", message: `Model "${service.model}" is not available from the provider.` };
    }
    return { status: "Connected" };
  } catch (error) {
    return {
      status: "Disconnected",
      message: error instanceof Error ? error.message.slice(0, 300) : "Provider health check failed."
    };
  }
}

function statusError(error: unknown) {
  return error instanceof Error && error.message.trim()
    ? error.message.slice(0, 300)
    : "The SQLite memory store could not be queried.";
}

function providerNotConfigured(provider: AIProviderId) {
  return new AIProviderError(
    provider === "openrouter" ? "OPENROUTER_NOT_CONFIGURED" : "OLLAMA_NOT_CONFIGURED",
    provider === "openrouter"
      ? "OpenRouter is not configured. Select Ollama or configure the backend OpenRouter key."
      : "Ollama is not configured. Start the local Ollama service and configure a model.",
    503
  );
}

function createAgentAIAdapter(openRouterProvider: () => AIProvider, ollamaProvider: () => AIProvider): AgentAI {
  const providerService = (provider: AIProviderId = "ollama") => getProviderService(provider, openRouterProvider(), ollamaProvider());
  const unsupported = (provider: AIProviderId, feature: string) => new AIProviderError(
    `${provider.toUpperCase()}_${feature.toUpperCase()}_UNAVAILABLE`,
    `${feature} is unavailable with ${provider}. Select OpenRouter before starting this task to use that capability.`,
    503
  );
  return {
    planTask(request, tools, previousInteractionId, requestScope, provider = "ollama", conversationHistory, validatePlan?: AgentPlanValidator) {
      const selected = providerService(provider);
      if (!selected.planTask) throw unsupported(provider, "task planning");
      const availableTools = provider === "ollama"
        ? tools.filter((tool) => tool.id !== "web_search" && tool.id !== "web_research")
        : tools;
      return selected.planTask(
        request,
        availableTools,
        provider === "openrouter" ? previousInteractionId : undefined,
        requestScope,
        provider,
        conversationHistory,
        validatePlan
      ).then((plan) => {
        const availableToolIds = new Set(availableTools.map((tool) => tool.id));
        if (plan.steps.some((step) => !availableToolIds.has(step.toolId))) {
          throw unsupported(provider, "one or more planned tools");
        }
        return plan;
      });
    },
    generateTaskResponse(request, results, previousInteractionId, requestScope, provider = "ollama", conversationHistory) {
      const selected = providerService(provider);
      if (!selected.generateTaskResponse) throw unsupported(provider, "task responses");
      return selected.generateTaskResponse(request, results, provider === "openrouter" ? previousInteractionId : undefined, requestScope, provider, conversationHistory);
    },
    generateArtifactContent(request, results, requestScope, provider = "ollama", conversationHistory) {
      const selected = providerService(provider);
      if (!selected.generateArtifactContent) throw unsupported(provider, "artifact generation");
      return selected.generateArtifactContent(request, results, requestScope, provider, conversationHistory);
    },
    searchWeb(query, maxResults, requestScope, provider = "ollama") {
      const selected = providerService(provider);
      if (!selected.searchWeb) throw unsupported(provider, "grounded web search");
      return selected.searchWeb(query, maxResults, requestScope, provider);
    },
    researchWeb(query, maxSources, requestScope, provider = "ollama") {
      const selected = providerService(provider);
      if (!selected.researchWeb) throw unsupported(provider, "verified webpage research");
      return selected.researchWeb(query, maxSources, requestScope, provider);
    }
  };
}
