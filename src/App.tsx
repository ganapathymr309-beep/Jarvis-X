import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { isLoopbackServiceUrl, loadVoiceSettings } from "./voice/config";
import type { VoiceSettings } from "./voice/config";
import { microphoneStatusFromError, microphoneStatusFromPermission } from "./voice/microphone";
import type { MicrophoneStatus } from "./voice/microphone";
import { readChatEventStream } from "./chat-stream";
import { ClockSettingsPanel, GlobalClock } from "./WorldClock";
import { DEFAULT_CLOCK_PREFERENCES, normalizeClockPreferences } from "./world-clock";
import type { ClockPreferences } from "./world-clock";
import { classifyRequestMode, detectJarvisMode, jarvisModeDescription, jarvisModeLabel } from "./jarvis-mode";
import type { JarvisMode } from "./jarvis-mode";
import { CameraPanel } from "./CameraPanel";
import type { CameraStatus } from "./camera";
import { DesktopPanel } from "./DesktopPanel";
import { transitionVoiceState } from "./voice/state";
import type { VoiceState } from "./voice/state";
import { SystemPermissionsPanel } from "./SystemPermissionsPanel";
import { ApplicationsPanel } from "./ApplicationsPanel";
import { FilesPanel } from "./FilesPanel";

type OrbState = "idle" | "listening" | "thinking" | "processing" | "executing" | "approval" | "paused" | "success" | "speaking" | "error";
type AIProviderId = "auto" | "ollama" | "openrouter";
type UserAccount = { id: string; name: string; email: string };
type PersonalPreferences = {
  theme: string;
  accentColor: string;
  fontSize: "small" | "medium" | "large";
  interfaceDensity: "compact" | "comfortable" | "expanded";
  assistantName: string;
  assistantPersonality: string;
  responseTone: "formal" | "friendly" | "professional" | "concise";
  modelPreference: AIProviderId;
  language: string;
  voiceURI: string;
  wakeWordEnabled: boolean;
  layoutConfiguration: Record<string, unknown>;
};
type JarvisInterfacePreferences = {
  adaptiveColors: boolean;
  animationIntensity: "low" | "balanced" | "high";
  coreStyle: "orbital" | "minimal";
  layout: "immersive" | "compact";
  showClock: boolean;
  showSidebar: boolean;
  ambientEffects: boolean;
  reducedMotion: boolean;
};
type Message = { id: string; role: "user" | "assistant"; content: string; at: string; taskId?: string; provider?: string; model?: string; modelReason?: string };
type Activity = { id?: string; title?: string; detail?: string; state?: string; at?: string };
type ToolRun = { id?: string; name?: string; toolId?: string; taskTitle?: string; status?: string; at?: string; result?: unknown; error?: string };
type ReminderItem = { id: string; title: string; note?: string; remindAt: string; state: "scheduled" | "due" };
type ManagedTaskItem = {
  id: string;
  title: string;
  description?: string;
  priority: "low" | "normal" | "high" | "urgent";
  dueAt?: string;
  status: "open" | "in_progress" | "completed";
  updatedAt: string;
};
type MemoryKind = "preference" | "project" | "conversation_summary" | "task_summary" | "context";
type SavedMemoryItem = {
  id: string;
  content: string;
  tags: string[];
  kind: MemoryKind;
  createdAt: string;
  updatedAt: string;
  sourceTaskId?: string;
};
type AgentMissionState = {
  id: string;
  name: string;
  description: string;
  toolIds: string[];
  status: string;
  initializationStatus?: "INITIALIZING" | "INITIALIZED";
  connectionStatus?: "CONNECTED" | "OFFLINE";
  executionStatus?: "IDLE" | "RUNNING" | "COMPLETED" | "FAILED";
  lastHeartbeat?: string;
  lastSuccessfulExecution?: string;
  lastError?: string;
  assignedTasks: Array<{ taskId: string; taskTitle: string; stepId: string; stepTitle: string; status: string }>;
  recentOutput?: string;
  recentError?: string;
  updatedAt?: string;
  completedCount: number;
  failedCount: number;
};
type Approval = { id: string; taskId: string; stepId: string; title?: string; detail?: string; preview?: string };
type AgentStep = {
  id: string;
  title: string;
  toolId: string;
  agentId?: string;
  input: Record<string, unknown>;
  status: string;
  attempts: number;
  result?: unknown;
  error?: string;
  approval?: Approval;
};
type AgentTask = {
  id: string;
  sessionId: string;
  provider?: AIProviderId;
  model?: string;
  request: string;
  title: string;
  status: string;
  steps: AgentStep[];
  currentStepId?: string;
  controlRequest?: "pause" | "cancel";
  progress: number;
  activity: Activity[];
  finalResponse?: string;
  interactionId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
};
type SystemMetrics = {
  capturedAt: string;
  platform: string;
  hostname: string;
  cpu: { usagePercent: number; cores: number; model: string };
  memory: { usedBytes: number; freeBytes: number; totalBytes: number; usagePercent: number };
  disk: { drive: string; usedBytes: number; freeBytes: number; totalBytes: number; usagePercent: number } | null;
  battery: { percent: number; pluggedIn: boolean; charging: boolean; statusCode: number } | null;
  gpu: { name: string; usedBytes: number; totalBytes: number; usagePercent: number; computePercent: number | null } | null;
  network: Array<{ name: string; address: string; family: string }>;
  uptimeSeconds: number;
};
type LocalModelItem = {
  name: string;
  sizeBytes: number;
  modifiedAt?: string;
  details?: { family?: string; parameterSize?: string; quantizationLevel?: string; contextLength?: number };
  capabilities?: string[];
  loaded?: boolean;
  sizeVramBytes?: number;
  lastUsedAt?: string;
};
type OllamaModelsPayload = {
  status: string;
  activeModel: string;
  activeModelAvailable: boolean;
  defaultModel: string;
  loadedModels: Array<{ name: string; sizeBytes: number; sizeVramBytes?: number; expiresAt?: string }>;
  models: LocalModelItem[];
  unavailableModels: Array<{ name: string; lastSeenAt: string }>;
  preferences: OllamaModelPreferences;
  recommendations: Array<{ model: string; type: string }>;
  benchmarks: Array<{ model: string; results: Record<string, unknown>; completedAt: string }>;
};
type OllamaModelPreferences = {
  defaultModel: string;
  automaticRouting: boolean;
  keepAlive: string;
  agentModels: Record<string, string>;
};
type ModelPreflight = {
  model: string;
  installed: boolean;
  estimatedSizeBytes: number;
  sizeSource: string;
  resources: {
    freeRamBytes: number;
    totalRamBytes: number;
    gpu: SystemMetrics["gpu"];
    freeVramBytes: number | null;
    diskDrive: string | null;
    diskSource: string | null;
    diskFreeBytes: number | null;
    estimatedRuntimeBytes: number;
    estimateNote: string;
  };
  canDownload: boolean;
  canLoad: boolean;
  cpuFallbackPossible: boolean;
  diskCheck: string;
};
type ModelBenchmarkJob = {
  jobId: string;
  model: string;
  status: "running" | "cancelling" | "completed" | "failed" | "cancelled";
  progress: { completed: number; total: number };
  result?: Record<string, unknown>;
  error?: string;
};
type ModelBenchmarkSummary = {
  passed: number;
  total: number;
  averageLatencyMs: number | null;
  averageTokensPerSecond: number | null;
  peakRamUsedBytes: number | null;
  peakGpuMemoryUsedBytes: number | null;
};
function summarizeModelBenchmark(value: unknown): ModelBenchmarkSummary | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = value as Record<string, unknown>;
  const tests = Array.isArray(result.tests) ? result.tests.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item))) : [];
  const resources = result.resources && typeof result.resources === "object" && !Array.isArray(result.resources)
    ? result.resources as Record<string, unknown>
    : {};
  const peak = resources.peak && typeof resources.peak === "object" && !Array.isArray(resources.peak)
    ? resources.peak as Record<string, unknown>
    : {};
  const average = (key: string) => {
    const values = tests.map((test) => test[key]).filter((item): item is number => typeof item === "number" && Number.isFinite(item));
    return values.length ? values.reduce((sum, item) => sum + item, 0) / values.length : null;
  };
  return {
    passed: typeof result.completed === "number" ? result.completed : tests.filter((test) => test.passed === true).length,
    total: typeof result.total === "number" ? result.total : tests.length,
    averageLatencyMs: average("latencyMs"),
    averageTokensPerSecond: average("tokensPerSecond"),
    peakRamUsedBytes: typeof peak.ramUsedBytes === "number" ? peak.ramUsedBytes : null,
    peakGpuMemoryUsedBytes: typeof peak.gpuMemoryUsedBytes === "number" ? peak.gpuMemoryUsedBytes : null
  };
}
function desktopResultDetails(step: AgentStep) {
  if (!["open_application", "close_application", "open_website"].includes(step.toolId) || typeof step.result !== "object" || step.result === null) return null;
  const result = step.result as Record<string, unknown>;
  return {
    succeeded: result.succeeded === true,
    message: typeof result.message === "string" ? result.message : undefined,
    applicationId: typeof step.input.applicationId === "string" ? step.input.applicationId : undefined,
    url: typeof step.input.url === "string" ? step.input.url : undefined,
    intent: step.toolId === "open_application" ? "OPEN APPLICATION" : step.toolId === "close_application" ? "CLOSE APPLICATION" : "OPEN WEBSITE"
  };
}
type Task = AgentTask;
type StatusPayload = {
  localModelIntelligence?: OllamaModelPreferences;
  providers?: {
    ollama?: { status?: string; model?: string; error?: string };
    openrouter?: { status?: string; model?: string; error?: string };
  };
  openrouter?: string | {
    status?: string;
    connected?: boolean;
    model?: string;
    visionModel?: string;
    usage?: {
      requestsPerDay: number;
      successfulRequests: number;
      failedRequests: number;
      rejectedRequests: number;
      requestsPerMinute: number;
      estimatedTokensPerMinute: number;
      remainingRequestsToday: number;
      remainingRequestsThisMinute: number;
      remainingTokensThisMinute: number;
      limits: { requestsPerMinute: number; requestsPerDay: number; tokensPerMinute: number };
    };
  };
  defaultProvider?: AIProviderId;
  memory?: string | { status?: string; connected?: boolean; scope?: string; error?: string; savedCount?: number };
  agent?: string | { status?: string; state?: string };
  currentTask?: string;
  currentStep?: string;
  progress?: number;
  activity?: Activity[];
  agents?: AgentMissionState[];
  tools?: ToolRun[];
  reminders?: ReminderItem[];
  managedTasks?: ManagedTaskItem[];
  memories?: SavedMemoryItem[];
  approvals?: Approval[];
  tasks?: Task[];
  voice?: {
    wakeEngine?: "browser" | "local" | "disabled";
    recognitionMode?: "browser" | "manual";
    fallback?: "manual" | "disabled";
    localWakeUrlConfigured?: boolean;
    localWakeReady?: boolean;
  };
};
type SpeechResultEvent = { results: ArrayLike<ArrayLike<{ transcript: string }>> };
type SpeechRecognizer = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
};

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognizer;
    webkitSpeechRecognition?: new () => SpeechRecognizer;
  }
}

const HISTORY_KEY = "jarvis.session.messages";
const SESSION_KEY = "jarvis.session.id";
const INTERACTION_PREFIX = "jarvis.openrouter.interaction";
const PROVIDER_KEY = "jarvis.ai.provider";
const API_KEY = "jarvis.api.base";
const VOICE_SETTINGS_KEY = "jarvis.voice.settings";
const CLOCK_SETTINGS_KEY = "jarvis.clock.settings";
const INTERFACE_SETTINGS_KEY = "jarvis.interface.settings";
const DEFAULT_INTERFACE_PREFERENCES: JarvisInterfacePreferences = {
  adaptiveColors: true,
  animationIntensity: "balanced",
  coreStyle: "orbital",
  layout: "immersive",
  showClock: true,
  showSidebar: true,
  ambientEffects: true,
  reducedMotion: false
};
function normalizeInterfacePreferences(value: unknown): JarvisInterfacePreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...DEFAULT_INTERFACE_PREFERENCES };
  const saved = value as Partial<JarvisInterfacePreferences>;
  return {
    adaptiveColors: typeof saved.adaptiveColors === "boolean" ? saved.adaptiveColors : DEFAULT_INTERFACE_PREFERENCES.adaptiveColors,
    animationIntensity: saved.animationIntensity === "low" || saved.animationIntensity === "high" ? saved.animationIntensity : "balanced",
    coreStyle: saved.coreStyle === "minimal" ? "minimal" : "orbital",
    layout: saved.layout === "compact" ? "compact" : "immersive",
    showClock: typeof saved.showClock === "boolean" ? saved.showClock : DEFAULT_INTERFACE_PREFERENCES.showClock,
    showSidebar: typeof saved.showSidebar === "boolean" ? saved.showSidebar : DEFAULT_INTERFACE_PREFERENCES.showSidebar,
    ambientEffects: typeof saved.ambientEffects === "boolean" ? saved.ambientEffects : DEFAULT_INTERFACE_PREFERENCES.ambientEffects,
    reducedMotion: typeof saved.reducedMotion === "boolean" ? saved.reducedMotion : DEFAULT_INTERFACE_PREFERENCES.reducedMotion
  };
}
function loadGuestInterfacePreferences(): JarvisInterfacePreferences {
  try {
    return normalizeInterfacePreferences(JSON.parse(localStorage.getItem(INTERFACE_SETTINGS_KEY) || "null"));
  } catch {
    return { ...DEFAULT_INTERFACE_PREFERENCES };
  }
}
function loadGuestClockPreferences(): ClockPreferences {
  try {
    return normalizeClockPreferences(JSON.parse(localStorage.getItem(CLOCK_SETTINGS_KEY) || "null"));
  } catch {
    return { ...DEFAULT_CLOCK_PREFERENCES };
  }
}
const initialMessages = (): Message[] => {
  try {
    const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]") as Message[];
    return Array.isArray(stored)
      ? stored.filter((item) => item && (item.role === "user" || item.role === "assistant") && typeof item.content === "string")
      : [];
  } catch {
    return [];
  }
};

function getSessionId() {
  const existing = localStorage.getItem(SESSION_KEY);
  if (existing) return existing;
  const id = crypto.randomUUID();
  localStorage.setItem(SESSION_KEY, id);
  return id;
}

const initialApiBase = () =>
  import.meta.env.VITE_API_BASE_URL ||
  localStorage.getItem(API_KEY) ||
  window.jarvisDesktop?.apiBase ||
  "";

const navigation = [
  { label: "Home", title: "Command Center", icon: "home", group: "Command" },
  { label: "AI Assistant", title: "AI Chat", icon: "chat", group: "Command" },
  { label: "Missions", title: "Mission Control", icon: "mission", group: "Command" },
  { label: "Vision", title: "Computer Vision", icon: "vision", group: "Intelligence" },
  { label: "Memory", title: "Memory Vault", icon: "memory", group: "Intelligence" },
  { label: "Offline Intelligence", title: "Offline Intelligence", icon: "offline", group: "Intelligence" },
  { label: "Task Manager", title: "Task Manager", icon: "tasks", group: "Operations" },
  { label: "Files", title: "Files", icon: "files", group: "Operations" },
  { label: "Applications", title: "Applications", icon: "settings", group: "Operations" },
  { label: "System Dashboard", title: "System Dashboard", icon: "dashboard", group: "System" },
  { label: "System Permissions", title: "System Permissions", icon: "settings", group: "System" },
  { label: "Settings", title: "System Settings", icon: "settings", group: "System" }
];

const pageMastheads: Record<string, { scope: string; index: string }> = {
  Home: { scope: "COMMAND DECK / LIVE SYSTEMS", index: "01" },
  "AI Assistant": { scope: "VOICE & TEXT / CURRENT SESSION", index: "02" },
  Missions: { scope: "ORCHESTRATION / EXECUTION LOG", index: "03" },
  Vision: { scope: "VISUAL ANALYSIS / SHARED FRAME", index: "05" },
  Memory: { scope: "MEMORY VAULT / CONSENT-GATED", index: "06" },
  "Offline Intelligence": { scope: "LOCAL AI / MODEL MANAGEMENT", index: "10" },
  "Task Manager": { scope: "PRODUCTIVITY / TASK LEDGER", index: "07" },
  Files: { scope: "DESKTOP / APPROVED FILES", index: "13" },
  Applications: { scope: "DESKTOP / APPROVED APPLICATIONS", index: "12" },
  "System Dashboard": { scope: "SYSTEM / LIVE TELEMETRY", index: "08" },
  "System Permissions": { scope: "SYSTEM / CONTROLLED ACCESS", index: "11" },
  Settings: { scope: "SYSTEM / LOCAL CONFIGURATION", index: "09" }
};

const navigationIconPaths: Record<string, string> = {
  home: "M3 10.5 12 3l9 7.5M5 9v11h14V9M9 20v-6h6v6",
  chat: "M4 5h16v11H8l-4 4zM8 9h8M8 12h5",
  mission: "M4 18h4l3-12 3 12 2-7h4",
  vision: "M2.5 12s3.4-6.2 9.5-6.2 9.5 6.2 9.5 6.2-3.4 6.2-9.5 6.2S2.5 12 2.5 12Zm6.5 0a3 3 0 1 0 6 0 3 3 0 0 0-6 0Z",
  memory: "M5 3.5h11l3 3v14H5zM16 3.5v4h3M8.5 12h7M8.5 15.5h7",
  tasks: "M5 5h15M5 12h15M5 19h15M2.5 5h.01M2.5 12h.01M2.5 19h.01",
  files: "M5 3h10l4 4v14H5zM15 3v5h4M8 12h8M8 16h6",
  dashboard: "M3 13h18M5 13V6h14v7M8 17h8M10 17v3M14 17v3",
  offline: "M12 3v3m0 12v3M3 12h3m12 0h3M5.64 5.64l2.12 2.12m8.48 8.48 2.12 2.12m0-12.72-2.12 2.12m-8.48 8.48-2.12 2.12M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
  settings: "M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M8 16v4"
};

function NavigationIcon({ name }: { name: string }) {
  return <svg className="nav-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={navigationIconPaths[name] ?? navigationIconPaths.home} /></svg>;
}

const suggestions = [
  { title: "Find a quick answer", prompt: "Give me a concise answer to: ", icon: "✳" },
  { title: "Plan my day", prompt: "Help me plan my day.", icon: "◷" }
];
const modeSuggestions: Record<JarvisMode, Array<{ title: string; prompt: string; icon: string }>> = {
  conversation: [
    { title: "Ask a follow-up", prompt: "Can you explain that another way?", icon: "↗" },
    { title: "Summarize a topic", prompt: "Give me a concise summary of ", icon: "≡" }
  ],
  analysis: [
    { title: "Compare approaches", prompt: "Compare these approaches: ", icon: "⇄" },
    { title: "Explain step by step", prompt: "Explain this step by step: ", icon: "01" }
  ],
  idle: suggestions,
  creative: [
    { title: "Brainstorm ideas", prompt: "Brainstorm ideas for ", icon: "✳" },
    { title: "Draft a concept", prompt: "Help me draft a concept for ", icon: "↗" }
  ],
  execution: [
    { title: "Check active task", prompt: "What is the status of my active task?", icon: "◷" },
    { title: "Plan next steps", prompt: "Help me plan the next steps for ", icon: "01" }
  ]
};

function serviceLabel(value: StatusPayload[keyof StatusPayload] | undefined) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "status" in value && typeof value.status === "string") return value.status;
  if (value && typeof value === "object" && "state" in value && typeof value.state === "string") return value.state;
  if (value && typeof value === "object" && "connected" in value && typeof value.connected === "boolean") {
    return value.connected ? "Connected" : "Disconnected";
  }
  return "Not reported";
}

function selectedProviderStatus(status: StatusPayload | null, provider: AIProviderId) {
  if (provider === "auto") return "Auto routing";
  return status?.providers?.[provider]?.status ?? "Not reported";
}

function selectedProviderModel(status: StatusPayload | null, provider: AIProviderId) {
  return provider === "auto" ? undefined : status?.providers?.[provider]?.model;
}

function stateClass(value: string) {
  const normalized = value.toLowerCase();
  if (normalized.includes("not configured")) return "bad";
  if (["connected", "online", "ready", "complete", "completed", "active", "idle", "success"].some((word) => normalized.includes(word))) return "good";
  if (["error", "failed", "disconnected", "offline", "denied"].some((word) => normalized.includes(word))) return "bad";
  if (["thinking", "processing", "running", "pending", "listening", "permission needed", "initializing"].some((word) => normalized.includes(word))) return "warm";
  return "unknown";
}

function isActiveTask(status: string) {
  return ["planning", "running", "waiting_for_approval", "paused"].includes(status);
}

function upsertTask(tasks: AgentTask[], task: AgentTask) {
  return [task, ...tasks.filter((item) => item.id !== task.id)]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, 20);
}

function artifactDownloadPath(value: unknown) {
  if (!value || typeof value !== "object" || !("downloadUrl" in value) || typeof value.downloadUrl !== "string") return null;
  return /^\/api\/agent\/artifacts\/[0-9a-f-]+\.(?:pdf|md)$/i.test(value.downloadUrl) ? value.downloadUrl : null;
}

function recognitionErrorMessage(code: string) {
  if (code === "not-allowed" || code === "service-not-allowed") {
    return "Microphone permission was denied. Allow microphone access in your browser, or type a message.";
  }
  if (code === "no-speech") return "No speech detected. Try again or type a message.";
  if (code === "network") return "Speech recognition could not reach its service. Check your connection or type a message.";
  if (code === "audio-capture") return "No microphone is available. Connect one or type a message.";
  return `Voice input failed (${code}). Try again or type a message.`;
}

function App() {
  const [activeNav, setActiveNav] = useState("Home");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [orbState, setOrbState] = useState<OrbState>("idle");
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [draft, setDraft] = useState("");
  const [apiBase, setApiBase] = useState(initialApiBase);
  const [apiDraft, setApiDraft] = useState(initialApiBase);
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [systemMetrics, setSystemMetrics] = useState<SystemMetrics | null>(null);
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);
  const [personalAccess, setPersonalAccess] = useState<"loading" | "setup" | "locked" | "unlocked">("loading");
  const [statusMessage, setStatusMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestMode, setRequestMode] = useState<JarvisMode>("conversation");
  const [errorMessage, setErrorMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [taskControlBusy, setTaskControlBusy] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isStartingVoice, setIsStartingVoice] = useState(false);
  const [micState, setMicState] = useState<MicrophoneStatus>(() =>
    navigator.mediaDevices ? "permission-needed" : "unavailable"
  );
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>("off");
  const [voiceActivationRequested, setVoiceActivationRequested] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceState>("INITIALIZING");
  const [localWakeActive, setLocalWakeActive] = useState(false);
  const [localWakeStatus, setLocalWakeStatus] = useState("off");
  const [pageVisible, setPageVisible] = useState(!document.hidden);
  const [voiceSettings, setVoiceSettings] = useState(() => loadVoiceSettings(VOICE_SETTINGS_KEY));
  const [speechVoices, setSpeechVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [microphoneDevices, setMicrophoneDevices] = useState<MediaDeviceInfo[]>([]);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [apiSaved, setApiSaved] = useState(false);
  const [account, setAccount] = useState<UserAccount | null>(null);
  const [preferences, setPreferences] = useState<PersonalPreferences | null>(null);
  const [clockPreferences, setClockPreferences] = useState<ClockPreferences>(loadGuestClockPreferences);
  const [clockSaveStatus, setClockSaveStatus] = useState("");
  const [interfacePreferences, setInterfacePreferences] = useState<JarvisInterfacePreferences>(loadGuestInterfacePreferences);
  const [interfaceSaveStatus, setInterfaceSaveStatus] = useState("");
  const clockSaveRevisionRef = useRef(0);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const recognizerRef = useRef<SpeechRecognizer | null>(null);
  const localWakeDetectorRef = useRef<{ stop: () => void } | null>(null);
  const listeningTimeoutRef = useRef<number | null>(null);
  const localRecorderRef = useRef<{ recorder: MediaRecorder; cancelled: boolean } | null>(null);
  const microphoneIntentRef = useRef(0);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const recognitionReceivedTextRef = useRef(false);
  const recognitionHadErrorRef = useRef(false);
  const recognitionStartingRef = useRef(false);
  const messageSubmissionInFlightRef = useRef(false);
  const pendingRequestRef = useRef<{ key: string; id: string } | null>(null);
  const streamControllerRef = useRef<AbortController | null>(null);
  const completedTaskIdsRef = useRef(new Set(messages.flatMap((message) => message.taskId ? [message.taskId] : [])));
  const voiceReplyTaskIdsRef = useRef(new Set<string>());
  const failedTaskIdsRef = useRef(new Set<string>());
  const [agentTasks, setAgentTasks] = useState<AgentTask[]>([]);
  const hasActiveAgentTask = agentTasks.some((task) => isActiveTask(task.status));
  const [selectedTask, setSelectedTask] = useState<AgentTask | null>(null);
  const [sessionId, setSessionId] = useState(getSessionId);
  const [selectedProvider, setSelectedProvider] = useState<AIProviderId>(() => {
    const stored = localStorage.getItem(PROVIDER_KEY);
    return stored === "openrouter" || stored === "auto" ? stored : "ollama";
  });
  const [selectedModel, setSelectedModel] = useState(() => localStorage.getItem(`jarvis.ai.selected-model.${getSessionId()}`) ?? "");
  const [availableLocalModels, setAvailableLocalModels] = useState<LocalModelItem[]>([]);
  const [interactionId, setInteractionId] = useState<string | null>(() => {
    const storedSessionId = localStorage.getItem(SESSION_KEY);
    if (!storedSessionId) return null;
    const storedProvider = localStorage.getItem(PROVIDER_KEY) === "openrouter" ? "openrouter" : "ollama";
    return localStorage.getItem(`${INTERACTION_PREFIX}.${storedSessionId}.${storedProvider}`) ??
      (storedProvider === "openrouter" ? localStorage.getItem(`${INTERACTION_PREFIX}.${storedSessionId}`) : null);
  });

  const apiUrl = useCallback((path: string) => `${apiBase.replace(/\/+$/, "")}${path}`, [apiBase]);
  useEffect(() => {
    if (account && preferences) {
      setClockPreferences(normalizeClockPreferences(preferences.layoutConfiguration.worldClock));
    } else if (!account) {
      setClockPreferences(loadGuestClockPreferences());
    }
  }, [account?.id, preferences?.layoutConfiguration]);
  useEffect(() => {
    if (account && preferences) {
      setInterfacePreferences(normalizeInterfacePreferences(preferences.layoutConfiguration.jarvisInterface));
      setInterfaceSaveStatus("");
    } else if (!account) {
      setInterfacePreferences(loadGuestInterfacePreferences());
      setInterfaceSaveStatus("");
    }
  }, [account?.id, preferences?.layoutConfiguration]);
  const updateInterfacePreferences = (update: Partial<JarvisInterfacePreferences>) => {
    const next = normalizeInterfacePreferences({ ...interfacePreferences, ...update });
    setInterfacePreferences(next);
    if (account) {
      setInterfaceSaveStatus("Unsaved appearance changes.");
      return;
    }
    try {
      localStorage.setItem(INTERFACE_SETTINGS_KEY, JSON.stringify(next));
      setInterfaceSaveStatus("Saved on this device.");
    } catch (error) {
      setInterfaceSaveStatus(error instanceof Error ? error.message : "Appearance preferences could not be saved.");
    }
  };
  const saveInterfacePreferences = async () => {
    if (!account) {
      try {
        localStorage.setItem(INTERFACE_SETTINGS_KEY, JSON.stringify(interfacePreferences));
        setInterfaceSaveStatus("Saved on this device.");
      } catch (error) {
        setInterfaceSaveStatus(error instanceof Error ? error.message : "Appearance preferences could not be saved.");
      }
      return;
    }
    if (!preferences) {
      setInterfaceSaveStatus("Account preferences are still loading; try again.");
      return;
    }
    const updated = {
      ...preferences,
      layoutConfiguration: { ...preferences.layoutConfiguration, jarvisInterface: interfacePreferences }
    };
    setInterfaceSaveStatus("Saving appearance preferences…");
    try {
      const response = await fetch(apiUrl("/api/auth/preferences"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updated)
      });
      const payload = await response.json() as { preferences?: PersonalPreferences; error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? `Appearance preferences returned ${response.status}.`);
      setPreferences(payload.preferences ?? updated);
      setInterfaceSaveStatus("Appearance preferences saved to your account.");
    } catch (error) {
      setInterfaceSaveStatus(error instanceof Error ? error.message : "Appearance preferences could not be saved.");
    }
  };
  const updateClockPreferences = (next: ClockPreferences) => {
    const normalized = normalizeClockPreferences(next);
    setClockPreferences(normalized);
    if (!account) {
      try {
        localStorage.setItem(CLOCK_SETTINGS_KEY, JSON.stringify(normalized));
        setClockSaveStatus("Saved on this device.");
      } catch {
        setClockSaveStatus("Could not save clock preferences in this browser.");
      }
      return;
    }
    if (!preferences) {
      setClockSaveStatus("Account preferences are still loading; try saving again.");
      return;
    }
    const revision = ++clockSaveRevisionRef.current;
    const updated = {
      ...preferences,
      layoutConfiguration: { ...preferences.layoutConfiguration, worldClock: normalized }
    };
    setPreferences(updated);
    setClockSaveStatus("Saving to your account…");
    void fetch(apiUrl("/api/auth/preferences"), {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updated)
    }).then(async (response) => {
      const payload = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? `Account preferences returned ${response.status}.`);
      if (revision === clockSaveRevisionRef.current) setClockSaveStatus("Saved to your account.");
    }).catch((error: unknown) => {
      if (revision === clockSaveRevisionRef.current) setClockSaveStatus(error instanceof Error ? error.message : "Could not save account clock preferences.");
    });
  };
  const changeProvider = (provider: AIProviderId) => {
    if (provider === selectedProvider) return;
    localStorage.setItem(PROVIDER_KEY, provider);
    localStorage.removeItem(`${INTERACTION_PREFIX}.${sessionId}.ollama`);
    localStorage.removeItem(`${INTERACTION_PREFIX}.${sessionId}.openrouter`);
    localStorage.removeItem(`${INTERACTION_PREFIX}.${sessionId}`);
    setSelectedProvider(provider);
    setInteractionId(null);
    setErrorMessage("");
  };
  const changeModel = (model: string) => {
    localStorage.setItem(`jarvis.ai.selected-model.${sessionId}`, model);
    setSelectedModel(model);
  };
  useEffect(() => {
    setSelectedModel(localStorage.getItem(`jarvis.ai.selected-model.${sessionId}`) ?? "");
  }, [sessionId]);

  const refreshStatus = useCallback(async () => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(`${apiUrl("/api/status")}?sessionId=${encodeURIComponent(sessionId)}`, {
        signal: controller.signal,
        credentials: "include"
      });
      if (response.status === 423) {
        setBackendOnline(true);
        setStatus(null);
        setStatusMessage("Unlock JARVIS to load agent status.");
        return;
      }
      if (!response.ok) throw new Error(`Backend returned ${response.status}`);
      const payload = (await response.json()) as StatusPayload;
      setStatus(payload);
      const tasks = payload.tasks ?? [];
      setAgentTasks(tasks);
      setSelectedTask((current) =>
        tasks.find((task) => task.id === current?.id) ??
        tasks.find((task) => isActiveTask(task.status)) ??
        tasks[0] ??
        null
      );
      setBackendOnline(true);
      setStatusMessage("");
    } catch (error) {
      setBackendOnline(false);
      setStatus(null);
      setStatusMessage(error instanceof Error ? error.message : "Unable to reach backend");
    } finally {
      window.clearTimeout(timeout);
    }
  }, [apiUrl, sessionId]);

  const agentIsRunning = ["planning", "running"].includes(serviceLabel(status?.agent).toLowerCase());
  const refreshPersonalAccess = useCallback(async () => {
    try {
      const response = await fetch(apiUrl("/api/personal-access/status"), { credentials: "include" });
      if (!response.ok) throw new Error("Personal access status unavailable.");
      const payload = (await response.json()) as { configured: boolean; unlocked: boolean };
      setPersonalAccess(payload.configured ? (payload.unlocked ? "unlocked" : "locked") : "setup");
    } catch {
      setPersonalAccess("locked");
    }
  }, [apiUrl]);

  useEffect(() => {
    void refreshPersonalAccess();
  }, [refreshPersonalAccess]);

  const lastPersonalTouchRef = useRef(0);
  const inactivityTimerRef = useRef<number | null>(null);
  const lockPersonalAccess = useCallback(async () => {
    try {
      await fetch(apiUrl("/api/personal-access/lock"), { method: "POST", credentials: "include" });
    } finally {
      setPersonalAccess("locked");
    }
  }, [apiUrl]);

  useEffect(() => {
    if (personalAccess !== "unlocked") return;
    const resetInactivity = () => {
      if (inactivityTimerRef.current !== null) window.clearTimeout(inactivityTimerRef.current);
      inactivityTimerRef.current = window.setTimeout(() => void lockPersonalAccess(), 5 * 60 * 1000);
      const now = Date.now();
      if (now - lastPersonalTouchRef.current > 30_000) {
        lastPersonalTouchRef.current = now;
        void fetch(apiUrl("/api/personal-access/touch"), { method: "POST", credentials: "include" });
      }
    };
    resetInactivity();
    const events = ["pointerdown", "keydown", "mousemove", "touchstart"] as const;
    events.forEach((event) => window.addEventListener(event, resetInactivity, { passive: true }));
    return () => {
      if (inactivityTimerRef.current !== null) window.clearTimeout(inactivityTimerRef.current);
      events.forEach((event) => window.removeEventListener(event, resetInactivity));
    };
  }, [personalAccess, apiUrl, lockPersonalAccess]);

  useEffect(() => {
    void refreshStatus();
    const timer = window.setInterval(() => void refreshStatus(), agentIsRunning ? 1000 : 15000);
    return () => window.clearInterval(timer);
  }, [refreshStatus, agentIsRunning]);

  useEffect(() => {
    if (backendOnline !== true || personalAccess !== "unlocked") return;
    let active = true;
    const refreshModels = async () => {
      try {
        const response = await fetch(apiUrl("/api/ollama/models"), { credentials: "include", cache: "no-store" });
        if (!response.ok) return;
        const payload = await response.json() as { models?: LocalModelItem[] };
        if (active && Array.isArray(payload.models)) setAvailableLocalModels(payload.models);
      } catch {
        if (active) setAvailableLocalModels([]);
      }
    };
    void refreshModels();
    const timer = window.setInterval(() => void refreshModels(), 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [apiUrl, backendOnline, personalAccess]);

  useEffect(() => {
    if (personalAccess === "unlocked") {
      void refreshStatus();
    }
  }, [personalAccess, refreshStatus]);

  useEffect(() => {
    let active = true;
    const refreshMetrics = async () => {
      try {
        const response = await fetch(apiUrl("/api/system/metrics"));
        if (!response.ok) throw new Error(`System metrics returned ${response.status}`);
        const payload = (await response.json()) as SystemMetrics;
        if (active) setSystemMetrics(payload);
      } catch {
        try {
          const fallback = await fetch("http://127.0.0.1:3000/api/system/metrics");
          if (!fallback.ok) throw new Error(`Fallback system metrics returned ${fallback.status}`);
          const payload = (await fallback.json()) as SystemMetrics;
          if (active) setSystemMetrics(payload);
        } catch {
          if (active) setSystemMetrics(null);
        }
      }
    };
    void refreshMetrics();
    const timer = window.setInterval(() => void refreshMetrics(), 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [apiUrl]);

  useEffect(() => {
    fetch(apiUrl("/api/auth/me"))
      .then(async (response) => response.ok ? (await response.json()) as { user: UserAccount; preferences: PersonalPreferences } : null)
      .then((payload) => {
        if (!payload) return;
        setAccount(payload.user);
        setPreferences(payload.preferences);
        document.documentElement.style.setProperty("--accent", payload.preferences.accentColor);
        if (payload.preferences.modelPreference) setSelectedProvider(payload.preferences.modelPreference);
      })
      .catch(() => undefined);
  }, [apiUrl]);

  useEffect(() => {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(messages));
    chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  useEffect(() => {
    localStorage.setItem(VOICE_SETTINGS_KEY, JSON.stringify(voiceSettings));
  }, [voiceSettings]);

  useEffect(() => {
    void window.jarvisDesktop?.setMicrophoneStatus(micState).catch(() => undefined);
  }, [micState]);

  useEffect(() => {
    void window.jarvisDesktop?.setCameraStatus(cameraStatus).catch(() => undefined);
  }, [cameraStatus]);

  useEffect(() => {
    void window.jarvisDesktop?.setWakeStatus(localWakeStatus).catch(() => undefined);
  }, [localWakeStatus]);

  useEffect(() => {
    let active = true;
    let permissionStatus: PermissionStatus | undefined;
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicState("unavailable");
      return;
    }
    navigator.permissions?.query({ name: "microphone" as PermissionName })
      .then((permission) => {
        if (!active) return;
        permissionStatus = permission;
        setMicState(microphoneStatusFromPermission(permission.state));
        permission.onchange = () => {
          setMicState(microphoneStatusFromPermission(permission.state));
          if (permission.state === "denied") {
            setVoiceActivationRequested(false);
            stopLocalWakeListening();
          }
        };
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (permissionStatus) permissionStatus.onchange = null;
    };
  }, []);

  useEffect(() => {
    const refreshDevices = () => {
      navigator.mediaDevices?.enumerateDevices()
        .then((devices) => {
          const inputs = devices.filter((device) => device.kind === "audioinput");
          setMicrophoneDevices(inputs);
          if (inputs.length === 0) setMicState((current) => current === "granted" ? "unavailable" : current);
        })
        .catch(() => setMicrophoneDevices([]));
    };
    refreshDevices();
    navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", refreshDevices);
  }, []);

  useEffect(() => {
    const configuredEngine = import.meta.env.VITE_VOICE_WAKE_ENGINE ?? status?.voice?.wakeEngine ?? "browser";
    const websocketUrl = import.meta.env.VITE_VOICE_LOCAL_WAKE_URL as string | undefined;
    const whisperUrl = import.meta.env.VITE_VOICE_WHISPER_URL as string | undefined;
    const voicePageVisible = Boolean(window.jarvisDesktop?.isDesktop) || pageVisible;
    const shouldListen = voiceActivationRequested &&
      voiceSettings.enabled &&
      voiceSettings.wakeWordEnabled &&
      voicePageVisible &&
      !busy &&
      !isListening &&
      !isStartingVoice &&
      !isSpeaking &&
      !hasActiveAgentTask;
    let cancelled = false;
    stopLocalWakeListening();
    if (shouldListen && configuredEngine === "local" &&
        websocketUrl && isLoopbackServiceUrl(websocketUrl, ["ws:", "wss:"]) &&
        whisperUrl && isLoopbackServiceUrl(whisperUrl, ["http:", "https:"])) {
      setLocalWakeStatus("starting");
      void import("./voice/localWake")
        .then(async ({ startLocalWakeDetector, localVoiceHealthUrl }) => {
          const healthResponse = await fetch(localVoiceHealthUrl(websocketUrl), { signal: AbortSignal.timeout(3000) });
          if (!healthResponse.ok) throw new Error(`Local voice service health check returned ${healthResponse.status}.`);
          const health = await healthResponse.json() as { wakeReady?: boolean; transcriptionReady?: boolean };
          if (!health.wakeReady) throw new Error("Local openWakeWord model is unavailable.");
          if (!health.transcriptionReady) throw new Error("Local speech recognition model is unavailable.");
          const detector = await startLocalWakeDetector(websocketUrl, voiceSettings.microphoneDeviceId, () => {
            if (cancelled) return;
            setVoiceState((current) => transitionVoiceState(current, "wake-detected"));
            stopLocalWakeListening();
            setLocalWakeStatus("capturing command");
            playActivationSound();
            void startListening();
          }, (error) => {
            if (cancelled) return;
            setVoiceState((current) => transitionVoiceState(current, "error"));
            if (error.message.startsWith("Microphone disconnected")) setMicState("unavailable");
            setLocalWakeStatus("unavailable");
            setVoiceActivationRequested(false);
            setErrorMessage(error.message);
          }, voiceSettings.wakeSensitivity);
          if (cancelled) {
            detector.stop();
            return;
          }
          localWakeDetectorRef.current = detector;
          setVoiceState((current) => transitionVoiceState(current, "wake-listening"));
          setLocalWakeActive(true);
          setLocalWakeStatus("openWakeWord active · faster-whisper ready");
        })
        .catch((error) => {
          if (cancelled) return;
          setVoiceState((current) => transitionVoiceState(current, "error"));
          setLocalWakeActive(false);
          setLocalWakeStatus("unavailable");
          setVoiceActivationRequested(false);
          setErrorMessage(error instanceof Error ? error.message : "Local wake-word detector could not start.");
        });
    } else {
      setLocalWakeActive(false);
      setLocalWakeStatus(!voiceActivationRequested || !voiceSettings.enabled || !voiceSettings.wakeWordEnabled
        ? "off"
        : !voicePageVisible
          ? "paused while browser tab is hidden"
          : configuredEngine !== "local" ||
            !websocketUrl || !isLoopbackServiceUrl(websocketUrl, ["ws:", "wss:"]) ||
            !whisperUrl || !isLoopbackServiceUrl(whisperUrl, ["http:", "https:"])
            ? "local wake service not configured"
            : isListening || isStartingVoice
              ? "capturing command"
              : isSpeaking || busy || hasActiveAgentTask
                ? "paused while JARVIS is active"
                : "starting");
    }
    const handleVisibility = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      stopLocalWakeListening();
    };
  }, [voiceActivationRequested, voiceSettings.enabled, voiceSettings.wakeWordEnabled, voiceSettings.microphoneDeviceId, voiceSettings.wakeSensitivity, pageVisible, busy, isListening, isStartingVoice, isSpeaking, hasActiveAgentTask, status?.voice?.wakeEngine]);

  useEffect(() => {
    const synthesis = Reflect.get(window, "speechSynthesis") as SpeechSynthesis | undefined;
    if (!synthesis) return;
    const loadVoices = () => setSpeechVoices(synthesis.getVoices());
    loadVoices();
    synthesis.addEventListener("voiceschanged", loadVoices);
    return () => synthesis.removeEventListener("voiceschanged", loadVoices);
  }, []);

  useEffect(() => () => {
    recognizerRef.current?.stop();
    if (listeningTimeoutRef.current !== null) window.clearTimeout(listeningTimeoutRef.current);
    utteranceRef.current = null;
    (Reflect.get(window, "speechSynthesis") as SpeechSynthesis | undefined)?.cancel();
  }, []);

  const addMessage = (role: Message["role"], content: string, taskId?: string, model?: string, provider?: string) => {
    setMessages((current) => [...current, {
      id: crypto.randomUUID(),
      role,
      content,
      at: new Date().toISOString(),
      ...(taskId ? { taskId } : {}),
      ...(model ? { model } : {}),
      ...(provider ? { provider } : {})
    }]);
  };

  const requestMicrophonePermission = async (): Promise<boolean> => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicState("unavailable");
      setErrorMessage("Microphone access is unavailable in this browser or page context.");
      return false;
    }
    const intent = microphoneIntentRef.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: voiceSettings.microphoneDeviceId
          ? { deviceId: { exact: voiceSettings.microphoneDeviceId } }
          : true
      });
      if (intent !== microphoneIntentRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      stream.getTracks().forEach((track) => track.stop());
      setMicState("granted");
      setVoiceActivationRequested(true);
      setErrorMessage("");
      void navigator.mediaDevices.enumerateDevices()
        .then((devices) => setMicrophoneDevices(devices.filter((device) => device.kind === "audioinput")))
        .catch(() => undefined);
      return true;
    } catch (error) {
      const nextState = microphoneStatusFromError(error);
      setMicState(nextState);
      setErrorMessage(nextState === "denied"
        ? "Microphone permission was denied. Allow microphone access in browser site settings, then retry."
        : nextState === "unavailable"
          ? "No microphone is available. Connect a microphone, then retry."
          : error instanceof Error ? error.message : "Microphone permission could not be checked.");
      return false;
    }
  };

  const sendMessage = async (content: string, speakReply = false) => {
    const text = content.trim();
    if (!text || busy || messageSubmissionInFlightRef.current) return;
    messageSubmissionInFlightRef.current = true;
    const requestKey = `${sessionId}:${selectedProvider}:${selectedModel}:${text.replace(/\s+/g, " ").toLowerCase()}`;
    const requestId = pendingRequestRef.current?.key === requestKey
      ? pendingRequestRef.current.id
      : crypto.randomUUID();
    pendingRequestRef.current = { key: requestKey, id: requestId };
    setErrorMessage("");
    setDraft("");
    addMessage("user", text);
    setRequestMode(classifyRequestMode(text));
    setBusy(true);
    setVoiceState((current) => transitionVoiceState(current, "process"));
    setOrbState("thinking");
    try {
      const agentRequestPattern = /\b(search|research|create|calculate|reminder|task|report|pdf|document|file|weather|screen|desktop|memory|web|open|launch|start|close|find)\b/i;
      if (!agentRequestPattern.test(text)) {
        const controller = new AbortController();
        streamControllerRef.current = controller;
        const response = await fetch(apiUrl("/api/chat/stream"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId,
            message: text,
            provider: selectedProvider,
            ...(selectedProvider !== "openrouter" && selectedModel ? { model: selectedModel } : {}),
            ...(selectedProvider === "openrouter" && interactionId ? { previousInteractionId: interactionId } : {}),
            conversationHistory: messages.slice(-12).map(({ role, content }) => ({ role, content: content.slice(-1000) }))
          }),
          signal: controller.signal
        });
        if (!response.ok) throw new Error(`Assistant request failed (${response.status})`);
        if (!response.body) throw new Error("The assistant stream was unavailable.");
        const assistantId = crypto.randomUUID();
        setMessages((current) => [...current, { id: assistantId, role: "assistant", content: "", at: new Date().toISOString() }]);
        let finalReply = "";
        await readChatEventStream(response.body, (chunk) => {
          finalReply += chunk;
          setMessages((current) => current.map((message) => message.id === assistantId ? { ...message, content: finalReply } : message));
        }, controller.signal, (event) => {
          setMessages((current) => current.map((message) => message.id === assistantId ? {
            ...message,
            provider: event.provider,
            model: event.model,
            modelReason: event.modelRouting?.reason
          } : message));
        });
        if (pendingRequestRef.current?.key === requestKey) pendingRequestRef.current = null;
        streamControllerRef.current = null;
        setOrbState("idle");
        if (speakReply && finalReply) speakMessage(finalReply);
        return;
      }
      const response = await fetch(apiUrl("/api/agent/tasks"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          message: text,
          provider: selectedProvider,
          ...(selectedProvider !== "openrouter" && selectedModel ? { model: selectedModel } : {}),
          requestId,
          ...(selectedProvider === "openrouter" && interactionId ? { previousInteractionId: interactionId } : {}),
          conversationHistory: messages.slice(-12).map(({ role, content }) => ({ role, content: content.slice(-1000) }))
        })
      });
      type AgentTaskResponse = { task?: AgentTask; error?: { message?: unknown } };
      let payload: AgentTaskResponse;
      try {
        payload = await response.json() as AgentTaskResponse;
      } catch {
        if (!response.ok) throw new Error(`Agent request failed (${response.status})`);
        throw new Error("The agent returned an invalid task.");
      }
      if (!response.ok) {
        throw new Error(typeof payload.error?.message === "string" ? payload.error.message : `Agent request failed (${response.status})`);
      }
      if (!payload.task?.id) throw new Error("The agent did not return a task identifier.");
      const task = payload.task;
      if (pendingRequestRef.current?.id === requestId) pendingRequestRef.current = null;
      if (speakReply) voiceReplyTaskIdsRef.current.add(task.id);
      setAgentTasks((current) => upsertTask(current, task));
      setSelectedTask(task);
      setStatus((current) => ({
        ...(current ?? {}),
        currentTask: task.title,
        progress: task.progress,
        tasks: upsertTask(current?.tasks ?? [], task)
      }));
      void refreshStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Assistant request could not be completed.";
      setErrorMessage(message);
      setVoiceState((current) => transitionVoiceState(current, "error"));
      setOrbState("error");
      window.setTimeout(() => setOrbState((current) => current === "error" ? "idle" : current), 3500);
    } finally {
      messageSubmissionInFlightRef.current = false;
      setBusy(false);
    }
  };

  const startListening = async () => {
    if (!voiceSettings.enabled || busy || isListening || recognitionStartingRef.current) return;
    setVoiceState((current) => transitionVoiceState(current, "recognize"));
    const microphoneIntent = microphoneIntentRef.current;
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const configuredEngine = import.meta.env.VITE_VOICE_WAKE_ENGINE ?? status?.voice?.wakeEngine ?? "browser";
    const whisperUrl = (import.meta.env.VITE_VOICE_WHISPER_URL as string | undefined)?.replace(/\/+$/, "");
    const localWhisperMode = configuredEngine === "local";
    if (localWhisperMode && (!whisperUrl || !isLoopbackServiceUrl(whisperUrl, ["http:", "https:"]))) {
      setErrorMessage("Local voice mode requires a Whisper service URL on this device. No audio was sent.");
      return;
    }
    if (localWhisperMode || !SpeechRecognition) {
      if (whisperUrl && isLoopbackServiceUrl(whisperUrl, ["http:", "https:"]) && typeof MediaRecorder !== "undefined") {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: voiceSettings.microphoneDeviceId ? { deviceId: { exact: voiceSettings.microphoneDeviceId } } : true
          });
          if (microphoneIntent !== microphoneIntentRef.current || !voiceSettings.enabled) {
            stream.getTracks().forEach((track) => track.stop());
            return;
          }
          const chunks: Blob[] = [];
          const recorder = new MediaRecorder(stream);
          const capture = { recorder, cancelled: false };
          localRecorderRef.current = capture;
          let captureFailed = false;
          for (const track of stream.getTracks()) {
            track.addEventListener("ended", () => {
              captureFailed = true;
              capture.cancelled = true;
              setMicState("unavailable");
              setErrorMessage("Microphone disconnected while voice input was active.");
              setIsListening(false);
              setOrbState("error");
              if (recorder.state !== "inactive") recorder.stop();
            }, { once: true });
          }
          recorder.ondataavailable = (event) => {
            if (event.data.size > 0) chunks.push(event.data);
          };
          recorder.onstop = async () => {
            if (localRecorderRef.current === capture) localRecorderRef.current = null;
            if (listeningTimeoutRef.current !== null) {
              window.clearTimeout(listeningTimeoutRef.current);
              listeningTimeoutRef.current = null;
            }
            stream.getTracks().forEach((track) => track.stop());
            setIsListening(false);
            if (captureFailed || capture.cancelled) return;
            try {
              const form = new FormData();
              form.append("file", new Blob(chunks, { type: recorder.mimeType || "audio/webm" }), "voice.webm");
              form.append("language", "en");
              const response = await fetch(`${whisperUrl}/v1/transcribe`, { method: "POST", body: form });
              const payload = await response.json() as { text?: string; error?: string };
              if (!response.ok || payload.error) throw new Error(payload.error || `Local transcription failed (${response.status})`);
              const transcript = payload.text?.trim();
              if (!transcript) throw new Error("No speech was recognized by local transcription.");
              setDraft(transcript);
              setOrbState("thinking");
              void sendMessage(transcript, voiceSettings.autoSpeakVoiceReplies);
            } catch (error) {
              setErrorMessage(error instanceof Error ? error.message : "Local transcription failed.");
              setOrbState("error");
            }
          };
          setIsListening(true);
          setMicState("granted");
          setOrbState("listening");
          recorder.start();
          listeningTimeoutRef.current = window.setTimeout(() => {
            if (recorder.state !== "inactive") recorder.stop();
          }, voiceSettings.listeningTimeoutMs);
          return;
        } catch (error) {
          setMicState(microphoneStatusFromError(error));
          setErrorMessage(error instanceof Error ? error.message : "Local speech fallback could not start.");
          setOrbState("error");
          return;
        }
      }
      if (localWhisperMode) {
        setErrorMessage("Local speech recording is unavailable in this browser. No audio was sent.");
        return;
      }
      await requestMicrophonePermission();
      setErrorMessage("Speech recognition is not supported in this browser. You can still type a message.");
      setOrbState("error");
      window.setTimeout(() => setOrbState((current) => current === "error" ? "idle" : current), 3500);
      return;
    }
    recognitionStartingRef.current = true;
    recognitionReceivedTextRef.current = false;
    recognitionHadErrorRef.current = false;
    setIsStartingVoice(true);
    setErrorMessage("");
    setOrbState("processing");
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        setMicState("unavailable");
        throw new Error("Microphone capture is unavailable in this browser. You can still type a message.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(voiceSettings.microphoneDeviceId ? { deviceId: { exact: voiceSettings.microphoneDeviceId } } : {}),
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      if (microphoneIntent !== microphoneIntentRef.current || !voiceSettings.enabled) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.getTracks().forEach((track) => track.stop());
      navigator.mediaDevices.enumerateDevices()
        .then((devices) => setMicrophoneDevices(devices.filter((device) => device.kind === "audioinput")))
        .catch(() => undefined);
      const recognizer = new SpeechRecognition();
      recognizer.lang = voiceSettings.language;
      recognizer.continuous = false;
      recognizer.interimResults = false;
      recognizer.onresult = (event) => {
        const transcript = event.results[0]?.[0]?.transcript?.trim();
        if (transcript && !recognitionReceivedTextRef.current) {
          recognitionReceivedTextRef.current = true;
          setDraft(transcript);
          setIsListening(false);
          setOrbState("thinking");
          void sendMessage(transcript, voiceSettings.autoSpeakVoiceReplies);
        }
      };
      recognizer.onerror = (event) => {
        if (recognitionHadErrorRef.current && event.error === "aborted") return;
        recognitionHadErrorRef.current = true;
        setErrorMessage(recognitionErrorMessage(event.error));
        if (["not-allowed", "service-not-allowed", "audio-capture"].includes(event.error)) {
          setMicState(microphoneStatusFromError(event.error));
        }
        setIsListening(false);
        setOrbState("error");
        window.setTimeout(() => setOrbState((current) => current === "error" ? "idle" : current), 3500);
      };
      recognizer.onstart = () => {
        setIsListening(true);
        setOrbState("listening");
        if (listeningTimeoutRef.current !== null) window.clearTimeout(listeningTimeoutRef.current);
        listeningTimeoutRef.current = window.setTimeout(() => {
          if (!recognitionReceivedTextRef.current) {
            recognitionHadErrorRef.current = true;
            recognizer.stop();
            setIsListening(false);
            setErrorMessage("Listening timed out. Try again or type a message.");
            setOrbState("idle");
          }
        }, voiceSettings.listeningTimeoutMs);
      };
      recognizer.onend = () => {
        if (listeningTimeoutRef.current !== null) {
          window.clearTimeout(listeningTimeoutRef.current);
          listeningTimeoutRef.current = null;
        }
        setIsListening(false);
        if (!recognitionReceivedTextRef.current && !recognitionHadErrorRef.current) {
          setErrorMessage("No speech detected. Try again or type a message.");
          setOrbState("idle");
        } else {
          setOrbState((current) => current === "listening" ? "idle" : current);
        }
      };
      recognizerRef.current = recognizer;
      recognizer.start();
      setMicState("granted");
      setIsListening(true);
      setOrbState("listening");
    } catch (error) {
      const errorName = error instanceof DOMException ? error.name : "";
      const nextMicState = microphoneStatusFromError(error);
      if (["NotAllowedError", "SecurityError", "NotFoundError", "DevicesNotFoundError"].includes(errorName)) {
        setMicState(nextMicState);
      }
      const message = errorName === "NotFoundError"
        ? "No microphone was found. Connect a microphone or type a message."
        : error instanceof Error && error.message.startsWith("Microphone capture")
          ? error.message
          : nextMicState === "denied"
            ? "Microphone permission was denied. Allow microphone access in your browser, or type a message."
            : "Could not start voice input. Check microphone permissions or type a message.";
      setErrorMessage(message);
      setVoiceState((current) => transitionVoiceState(current, "error"));
      setOrbState("error");
      window.setTimeout(() => setOrbState((current) => current === "error" ? "idle" : current), 3500);
    } finally {
      recognitionStartingRef.current = false;
      setIsStartingVoice(false);
    }
  };

  const stopListening = () => {
    if (listeningTimeoutRef.current !== null) {
      window.clearTimeout(listeningTimeoutRef.current);
      listeningTimeoutRef.current = null;
    }
    recognitionHadErrorRef.current = true;
    recognizerRef.current?.stop();
    if (localRecorderRef.current) {
      localRecorderRef.current.cancelled = true;
      if (localRecorderRef.current.recorder.state !== "inactive") localRecorderRef.current.recorder.stop();
    }
    setIsListening(false);
    setOrbState("idle");
  };

  const stopLocalWakeListening = () => {
    localWakeDetectorRef.current?.stop();
    localWakeDetectorRef.current = null;
    setLocalWakeActive(false);
  };

  const playActivationSound = () => {
    try {
      const AudioContextClass = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) return;
      const context = new AudioContextClass();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.setValueAtTime(660, context.currentTime);
      gain.gain.setValueAtTime(0.0001, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.08, context.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.16);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.17);
      oscillator.onended = () => void context.close();
    } catch {
      // Activation audio is optional.
    }
  };


  const speakMessage = (content: string) => {
    if (!voiceSettings.enabled) return;
    setVoiceState((current) => transitionVoiceState(current, "speak"));
    setErrorMessage("");
    const synthesis = Reflect.get(window, "speechSynthesis") as SpeechSynthesis | undefined;
    if (!synthesis || typeof SpeechSynthesisUtterance === "undefined") {
      setErrorMessage("Speech playback is not supported in this browser.");
      setOrbState("error");
      window.setTimeout(() => setOrbState((current) => current === "error" ? "idle" : current), 3500);
      return;
    }
    synthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(content);
    utterance.lang = voiceSettings.language;
    utterance.rate = voiceSettings.speechRate;
    utterance.volume = voiceSettings.muted ? 0 : voiceSettings.volume;
    const selectedVoice = speechVoices.find((voice) => voice.voiceURI === voiceSettings.voiceURI);
    if (selectedVoice) utterance.voice = selectedVoice;
    utteranceRef.current = utterance;
    utterance.onstart = () => {
      setIsSpeaking(true);
      setOrbState("speaking");
    };
    utterance.onend = () => {
      if (utteranceRef.current !== utterance) return;
      utteranceRef.current = null;
      setIsSpeaking(false);
      setOrbState((current) => current === "speaking" ? "idle" : current);
      setVoiceState((current) => transitionVoiceState(current, "follow-up"));
      if (voiceSettings.continuousConversation && (window.jarvisDesktop?.isDesktop || !document.hidden)) {
        window.setTimeout(() => void startListening(), 250);
      }
    };
    utterance.onerror = (event) => {
      if (utteranceRef.current !== utterance) return;
      utteranceRef.current = null;
      setIsSpeaking(false);
      if (event.error === "canceled" || event.error === "interrupted") {
        setOrbState((current) => current === "speaking" ? "idle" : current);
        return;
      }
      setErrorMessage(`Speech playback failed (${event.error}). You can read the reply or continue typing.`);
      setOrbState("error");
    };
    try {
      setIsSpeaking(true);
      setOrbState("speaking");
      synthesis.speak(utterance);
    } catch {
      utteranceRef.current = null;
      setIsSpeaking(false);
      setErrorMessage("Could not start speech playback. You can read the reply or continue typing.");
      setOrbState("error");
    }
  };

  const stopSpeaking = () => {
    utteranceRef.current = null;
    (Reflect.get(window, "speechSynthesis") as SpeechSynthesis | undefined)?.cancel();
    setIsSpeaking(false);
    setOrbState((current) => current === "speaking" ? "idle" : current);
  };

  useEffect(() => {
    for (const task of agentTasks) {
      if ((task.status === "completed" || task.status === "failed") && task.finalResponse && !completedTaskIdsRef.current.has(task.id)) {
        completedTaskIdsRef.current.add(task.id);
        addMessage("assistant", task.finalResponse, task.id, task.model, task.provider);
        if (task.interactionId) {
          const taskProvider = task.provider ?? "openrouter";
          localStorage.setItem(`${INTERACTION_PREFIX}.${sessionId}.${taskProvider}`, task.interactionId);
          if (selectedProvider === taskProvider) setInteractionId(task.interactionId);
        }
        if (voiceReplyTaskIdsRef.current.delete(task.id)) speakMessage(task.finalResponse);
      }
      if (task.status === "failed" && task.error && !task.finalResponse && !failedTaskIdsRef.current.has(task.id)) {
        failedTaskIdsRef.current.add(task.id);
        setErrorMessage("The requested action could not be completed. You can try another approach.");
        setOrbState("error");
      }
      if ((task.status === "completed" || task.status === "failed") && selectedTask?.id === task.id) {
        setOrbState((current) => current === "error" ? "idle" : current);
      }
    }
  }, [agentTasks, selectedTask, sessionId, selectedProvider]);

  const updateVoiceSettings = (update: Partial<VoiceSettings>) => {
    if (update.enabled === false || update.wakeWordEnabled === false) {
      microphoneIntentRef.current += 1;
      setVoiceActivationRequested(false);
      stopLocalWakeListening();
    }
    if (update.enabled === false) {
      stopListening();
      stopSpeaking();
    }
    setVoiceSettings((current) => ({ ...current, ...update }));
  };

  const enableLocalWake = async () => {
    const configuredEngine = import.meta.env.VITE_VOICE_WAKE_ENGINE ?? status?.voice?.wakeEngine ?? "browser";
    const websocketUrl = import.meta.env.VITE_VOICE_LOCAL_WAKE_URL as string | undefined;
    const whisperUrl = import.meta.env.VITE_VOICE_WHISPER_URL as string | undefined;
    if (configuredEngine !== "local" || !websocketUrl || !isLoopbackServiceUrl(websocketUrl, ["ws:", "wss:"]) ||
        !whisperUrl || !isLoopbackServiceUrl(whisperUrl, ["http:", "https:"])) {
      setLocalWakeStatus("local wake service not configured");
      setErrorMessage("Hands-free local voice requires loopback openWakeWord and transcription service URLs. Browser-based continuous wake is disabled.");
      return;
    }
    try {
      const { localVoiceHealthUrl } = await import("./voice/localWake");
      const response = await fetch(localVoiceHealthUrl(websocketUrl), { signal: AbortSignal.timeout(3000) });
      if (!response.ok) throw new Error(`Local voice service health check returned ${response.status}.`);
      const health = await response.json() as { wakeReady?: boolean; transcriptionReady?: boolean };
      if (!health.wakeReady) throw new Error("Local openWakeWord model is unavailable.");
      if (!health.transcriptionReady) throw new Error("Local speech recognition model is unavailable.");
      setVoiceSettings((current) => ({ ...current, enabled: true, wakeWordEnabled: true }));
      setLocalWakeStatus("requesting microphone permission");
      if (!(await requestMicrophonePermission())) setLocalWakeStatus("microphone unavailable");
    } catch (error) {
      setLocalWakeStatus("unavailable");
      setErrorMessage(error instanceof Error ? error.message : "The local voice service could not be verified.");
    }
  };

  const emergencyPrivacyShutdown = () => {
    microphoneIntentRef.current += 1;
    setVoiceActivationRequested(false);
    setVoiceSettings((current) => ({ ...current, enabled: false, wakeWordEnabled: false, continuousConversation: false }));
    stopLocalWakeListening();
    stopListening();
    stopSpeaking();
    setLocalWakeStatus("off");
    setVoiceState((current) => transitionVoiceState(current, "sleep"));
  };

  useEffect(() => {
    const desktop = window.jarvisDesktop;
    const unsubscribeStart = desktop?.onDesktopEvent("desktop:start-listening", () => void startListening());
    const unsubscribePause = desktop?.onDesktopEvent("desktop:pause-listening", () => {
      stopListening();
      updateVoiceSettings({ wakeWordEnabled: false });
    });
    const unsubscribeResume = desktop?.onDesktopEvent("desktop:resume-listening", () => void enableLocalWake());
    const unsubscribeEnableMic = desktop?.onDesktopEvent("desktop:enable-microphone", () => {
      updateVoiceSettings({ enabled: true });
      void requestMicrophonePermission();
    });
    const unsubscribeDisableMic = desktop?.onDesktopEvent("desktop:disable-microphone", emergencyPrivacyShutdown);
    const unsubscribeShowStatus = desktop?.onDesktopEvent("desktop:show-status", () =>
      setActiveNav("System Permissions"));
    return () => {
      unsubscribeStart?.();
      unsubscribePause?.();
      unsubscribeResume?.();
      unsubscribeEnableMic?.();
      unsubscribeDisableMic?.();
      unsubscribeShowStatus?.();
    };
  }, [enableLocalWake, emergencyPrivacyShutdown, requestMicrophonePermission, startListening, stopListening, updateVoiceSettings]);

  const saveApiBase = (event: FormEvent) => {
    event.preventDefault();
    const normalized = apiDraft.trim().replace(/\/+$/, "");
    setApiBase(normalized);
    localStorage.setItem(API_KEY, normalized);
    setApiSaved(true);
    window.setTimeout(() => setApiSaved(false), 2200);
  };

  const clearMemory = () => {
    if (!window.confirm("Clear this browser's conversation history and start a new provider conversation? Existing provider records remain subject to each provider's retention policy.")) return;
    setMessages([]);
    localStorage.removeItem(HISTORY_KEY);
    localStorage.removeItem(`${INTERACTION_PREFIX}.${sessionId}`);
    localStorage.removeItem(`${INTERACTION_PREFIX}.${sessionId}.ollama`);
    localStorage.removeItem(`${INTERACTION_PREFIX}.${sessionId}.openrouter`);
    const nextSessionId = crypto.randomUUID();
    localStorage.setItem(SESSION_KEY, nextSessionId);
    setSessionId(nextSessionId);
    setInteractionId(null);
  };

  const runApproval = async (approval: Approval, action: "approve" | "reject") => {
    setActionError("");
    try {
      const response = await fetch(apiUrl(`/api/agent/tasks/${encodeURIComponent(approval.taskId)}/approval/${encodeURIComponent(approval.stepId)}`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, action })
      });
      type ApprovalResponse = { task?: AgentTask; error?: { message?: unknown } };
      const payload = await response.json() as ApprovalResponse;
      if (!response.ok) {
        throw new Error(typeof payload.error?.message === "string" ? payload.error.message : `Approval action failed (${response.status})`);
      }
      const task = payload.task;
      if (!task) throw new Error("The agent did not return the updated task.");
      setAgentTasks((current) => upsertTask(current, task));
      setSelectedTask(task);
      setStatus((current) => ({
        ...(current ?? {}),
        agent: task.status,
        currentTask: task.title,
        progress: task.progress,
        tasks: upsertTask(current?.tasks ?? [], task)
      }));
      await refreshStatus();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not update approval.");
    }
  };

  const runTaskControl = async (task: AgentTask, action: "pause" | "resume" | "cancel") => {
    setActionError("");
    setTaskControlBusy(true);
    try {
      const response = await fetch(apiUrl(`/api/agent/tasks/${encodeURIComponent(task.id)}/control`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, action })
      });
      type TaskControlResponse = { task?: AgentTask; error?: { message?: unknown } };
      const payload = await response.json() as TaskControlResponse;
      if (!response.ok) {
        throw new Error(typeof payload.error?.message === "string" ? payload.error.message : `Mission control failed (${response.status})`);
      }
      const updatedTask = payload.task;
      if (!updatedTask) throw new Error("The agent did not return the updated task.");
      setAgentTasks((current) => upsertTask(current, updatedTask));
      setSelectedTask(updatedTask);
      setStatus((current) => ({
        ...(current ?? {}),
        currentTask: updatedTask.title,
        progress: updatedTask.progress,
        tasks: upsertTask(current?.tasks ?? [], updatedTask)
      }));
      await refreshStatus();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not update mission state.");
    } finally {
      setTaskControlBusy(false);
    }
  };

  const microphoneLabel = ({
    "permission-needed": "Permission needed",
    granted: "Granted",
    denied: "Denied",
    unavailable: "Unavailable"
  } as const)[micState];
  const memoryLabel = typeof status?.memory === "object" && status.memory?.scope
    ? `${status.memory.scope} · ${serviceLabel(status.memory)}`
    : serviceLabel(status?.memory);

  const latestAssistant = [...messages].reverse().find((message) => message.role === "assistant");
  const activity = status?.activity ?? [];
  const tools = status?.tools ?? [];
  const approvals = status?.approvals ?? [];
  const tasks = agentTasks;
  const statusReady = status !== null;
  const reportedState = reportedOrbState(selectedTask?.status ?? serviceLabel(status?.agent));
  const localOrbState = isStartingVoice
    ? "processing"
    : isListening
      ? "listening"
      : isSpeaking
        ? "speaking"
        : busy
          ? "thinking"
          : orbState === "error" ? "error" : null;
  const currentOrbState = localOrbState ?? reportedState ?? "idle";
  const jarvisMode = detectJarvisMode({
    listening: isStartingVoice || isListening,
    speaking: isSpeaking,
    busy,
    requestMode,
    executing: hasActiveAgentTask,
    activePage: activeNav
  });
  const themeMode = interfacePreferences.adaptiveColors ? jarvisMode : "conversation";
  const currentNavTitle = navigation.find((item) => item.label === activeNav)?.title ?? activeNav;
  const masthead = pageMastheads[activeNav] ?? pageMastheads.Home;
  const openrouterStatus = serviceLabel(status?.openrouter);
  const reportedAgents = status?.agents ?? [];
  const healthyAgentCount = reportedAgents.filter((agent) => agent.connectionStatus === "CONNECTED").length;
  const chatPanel = <ChatPanel
    messages={messages}
    draft={draft}
    setDraft={setDraft}
    sendMessage={sendMessage}
    busy={busy}
    isListening={isListening}
    isStartingVoice={isStartingVoice}
    startListening={startListening}
    stopListening={stopListening}
    speakMessage={speakMessage}
    errorMessage={errorMessage}
    endRef={chatEndRef}
    activeNav={activeNav}
    setActiveNav={setActiveNav}
    backendOnline={backendOnline}
    selectedProvider={selectedProvider}
    changeProvider={changeProvider}
    selectedModel={selectedModel}
    availableModels={availableLocalModels}
    changeModel={changeModel}
    providerStatus={selectedProviderStatus(status, selectedProvider)}
    providerLocked={busy || agentTasks.some((task) => isActiveTask(task.status))}
    voiceEnabled={voiceSettings.enabled}
    mode={jarvisMode}
  />;

  if (personalAccess !== "unlocked") {
    return <PersonalAccessLock
      mode={personalAccess}
      apiUrl={apiUrl}
      onUnlocked={() => setPersonalAccess("unlocked")}
      onSetup={() => setPersonalAccess("unlocked")}
    />;
  }

  return (
    <div
      className={`app-shell${sidebarCollapsed ? " nav-collapsed" : ""}${interfacePreferences.showSidebar ? "" : " sidebar-hidden"}`}
      data-mode={themeMode}
      data-state={currentOrbState}
      data-online={backendOnline === true ? "true" : backendOnline === false ? "false" : "checking"}
      data-animation={interfacePreferences.animationIntensity}
      data-core-style={interfacePreferences.coreStyle}
      data-layout={interfacePreferences.layout}
      data-ambient={interfacePreferences.ambientEffects}
      data-reduced-motion={interfacePreferences.reducedMotion}
    >
      {interfacePreferences.ambientEffects && <><div className="ambient ambient-one" /><div className="ambient ambient-two" /></>}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><span>J</span><i /></div>
          <div className="brand-copy"><strong>JARVIS <em>X</em></strong><small>PERSONAL INTELLIGENCE</small></div>
        </div>
        <div className="sidebar-rule" />
        {["Command", "Intelligence", "Operations", "System"].map((group) => (
          <div className="nav-group" key={group}>
            <p className="nav-heading">{group}</p>
            {navigation.filter((item) => item.group === group).map((item) => (
              <button key={item.label} className={`nav-item ${activeNav === item.label ? "selected" : ""}`} onClick={() => setActiveNav(item.label)} aria-label={item.title} aria-current={activeNav === item.label ? "page" : undefined} title={item.title}>
                <span className="nav-icon"><NavigationIcon name={item.icon} /></span>
                <span>{item.title}</span>
                {item.label === "Missions" && approvals.length > 0 && <span className="nav-count">{approvals.length}</span>}
              </button>
            ))}
          </div>
        ))}
        <div className="sidebar-bottom">
          <div className="profile-orbit">S</div>
          <div className="profile-copy"><strong>Operator</strong><span>Local session</span></div>
        </div>
      </aside>

      <main className="main-shell">
        <header className="topbar">
          <div className="topbar-start">
            <button
              className="nav-toggle"
              type="button"
              onClick={() => {
                if (!interfacePreferences.showSidebar) {
                  updateInterfacePreferences({ showSidebar: true });
                  setSidebarCollapsed(false);
                } else {
                  setSidebarCollapsed((collapsed) => !collapsed);
                }
              }}
              aria-label={!interfacePreferences.showSidebar || sidebarCollapsed ? "Expand navigation" : "Collapse navigation"}
              aria-expanded={interfacePreferences.showSidebar && !sidebarCollapsed}
              title={!interfacePreferences.showSidebar || sidebarCollapsed ? "Show navigation" : "Collapse navigation"}
            >
              <span /><span /><span />
            </button>
            <div className="breadcrumb"><span>JARVIS X</span><b>/</b><strong>{currentNavTitle}</strong></div>
          </div>
          <div className="topbar-right">
            <div className={`mode-pill mode-pill-${jarvisMode}`} role="status" aria-live="polite" aria-label={`Operating mode: ${jarvisModeLabel(jarvisMode)}`}><i />{jarvisModeLabel(jarvisMode)}</div>
            {interfacePreferences.showClock && <GlobalClock preferences={clockPreferences} />}
            <div className={`connection-pill ${backendOnline === true ? "connected" : backendOnline === false ? "disconnected" : ""}`}>
              <i /> {backendOnline === true ? "BACKEND CONNECTED" : backendOnline === false ? "BACKEND OFFLINE" : "CHECKING BACKEND"}
            </div>
            <div className={`device-activity-pill ${localWakeActive || isListening || isStartingVoice ? "device-active" : ""}`} role="status" aria-live="polite" title={localWakeStatus}>
              <i /> MIC {voiceState.replace(/_/g, " ")}
            </div>
            <div className={`device-activity-pill ${cameraStatus === "active" ? "device-active" : cameraStatus === "denied" || cameraStatus === "error" || cameraStatus === "in-use" ? "device-unavailable" : ""}`} title={`Camera status: ${cameraStatus}`}>
              <i /> CAMERA {cameraStatus.toUpperCase()}
            </div>
            {isSpeaking && <button className="stop-speech-control" onClick={stopSpeaking} aria-label="Stop speaking" title="Stop spoken response">■ <span>STOP SPEECH</span></button>}
            <button className="icon-button" title="Lock JARVIS" aria-label="Lock JARVIS" onClick={() => void lockPersonalAccess()}>▣</button>
            <button className="icon-button" title="Refresh system status" aria-label="Refresh system status" onClick={() => void refreshStatus()}>↻</button>
            <div className="top-avatar">S</div>
          </div>
        </header>
        <SystemTaskbar metrics={systemMetrics} />

        <div className={`page-content page-${activeNav.toLowerCase().replace(/\s+/g, "-")}`}>
          <section className="welcome-row">
            <div>
              <p className="eyebrow"><span className="eyebrow-line" /> {masthead.scope} <span className="eyebrow-id">JX / {masthead.index}</span></p>
              <h1>{activeNav === "Home" ? <>At your command, <em>Operator.</em></> : currentNavTitle}</h1>
              <p className="subheading">{getSubtitle(activeNav, backendOnline, openrouterStatus)}</p>
            </div>
          </section>

          <div className="route-surface" key={activeNav}>
          {activeNav === "Home" && <section className="telemetry-strip" aria-label="Live command telemetry">
            <article className="telemetry-cell">
              <span className="telemetry-label"><i>01</i> BACKEND LINK</span>
              <strong className={backendOnline === true ? "telemetry-good" : backendOnline === false ? "telemetry-bad" : ""}>
                <b className="telemetry-lamp" />{backendOnline === true ? "CONNECTED" : backendOnline === false ? "OFFLINE" : "CHECKING"}
              </strong>
              <small>{backendOnline === false ? "Check API connection settings" : "Local API health response"}</small>
            </article>
            <article className="telemetry-cell">
              <span className="telemetry-label"><i>02</i> AGENT NETWORK</span>
              <strong>{status ? `${healthyAgentCount} / ${reportedAgents.length}` : "—"}</strong>
              <small>{status ? `${reportedAgents.length} specialists reported` : "Awaiting backend telemetry"}</small>
            </article>
            <article className="telemetry-cell">
              <span className="telemetry-label"><i>03</i> REVIEW QUEUE</span>
              <strong>{status ? approvals.length.toString().padStart(2, "0") : "—"}</strong>
              <small>{status ? "Actions awaiting your approval" : "Awaiting backend telemetry"}</small>
            </article>
            <article className="telemetry-cell telemetry-mission">
              <span className="telemetry-label"><i>04</i> CURRENT MISSION</span>
              <strong title={selectedTask?.title || status?.currentTask || ""}>{selectedTask?.title || status?.currentTask || (backendOnline === true ? "No active mission" : "Mission status unavailable")}</strong>
              <small>{selectedTask ? `${selectedTask.progress}% · ${selectedTask.status.replace(/_/g, " ")}` : status ? serviceLabel(status.agent) : "Awaiting backend telemetry"}</small>
            </article>
          </section>}

          {activeNav === "Home" && <section className={`mode-readout ${jarvisMode}`} aria-live="polite">
            <i aria-hidden="true" />
            <div><span>LIVE OPERATING MODE</span><strong>{jarvisModeLabel(jarvisMode)}</strong><small>{jarvisModeDescription(jarvisMode)}</small></div>
            <b>{hasActiveAgentTask ? "AGENT ACTIVE" : busy ? "REQUEST ACTIVE" : backendOnline === true ? "BACKEND CONNECTED" : backendOnline === false ? "BACKEND OFFLINE" : "CHECKING BACKEND"}</b>
          </section>}

          {activeNav === "Offline Intelligence" ? (
            <LocalModelManagerPanel
              apiUrl={apiUrl}
              metrics={systemMetrics}
              status={status}
              selectedProvider={selectedProvider}
              providerStatus={selectedProviderStatus(status, selectedProvider)}
              microphone={microphoneLabel}
              backendOnline={backendOnline}
            />
          ) : activeNav === "System Dashboard" ? (
            <SystemDashboardPanel metrics={systemMetrics} />
          ) : activeNav === "System Permissions" ? (
            <SystemPermissionsPanel
              microphone={microphoneLabel}
              localWakeStatus={localWakeStatus}
              localWakeActive={localWakeActive}
              voiceEnabled={voiceSettings.enabled}
              wakeWordEnabled={voiceSettings.wakeWordEnabled}
              cameraStatus={cameraStatus}
              requestMicrophonePermission={requestMicrophonePermission}
              enableLocalWake={enableLocalWake}
              updateVoiceSettings={updateVoiceSettings}
              startListening={startListening}
              stopListening={stopListening}
              onCameraStatusChange={setCameraStatus}
            />
          ) : activeNav === "Applications" ? (
            <ApplicationsPanel />
          ) : activeNav === "Files" ? (
            <FilesPanel />
          ) : activeNav === "Settings" ? (
            <SettingsPanel
              apiDraft={apiDraft}
              setApiDraft={setApiDraft}
              saveApiBase={saveApiBase}
              apiSaved={apiSaved}
              apiBase={apiBase}
              voiceSettings={voiceSettings}
              updateVoiceSettings={updateVoiceSettings}
              enableLocalWake={enableLocalWake}
              emergencyPrivacyShutdown={emergencyPrivacyShutdown}
              localWakeActive={localWakeActive}
              localWakeStatus={localWakeStatus}
              voices={speechVoices}
              microphoneDevices={microphoneDevices}
              speakMessage={speakMessage}
              isSpeaking={isSpeaking}
              stopSpeaking={stopSpeaking}
              microphone={microphoneLabel}
              apiUrl={apiUrl}
              account={account}
              setAccount={setAccount}
              preferences={preferences}
              setPreferences={setPreferences}
              lockPersonalAccess={lockPersonalAccess}
              clockPreferences={clockPreferences}
              updateClockPreferences={updateClockPreferences}
              clockSaveStatus={clockSaveStatus}
              interfacePreferences={interfacePreferences}
              updateInterfacePreferences={updateInterfacePreferences}
              saveInterfacePreferences={saveInterfacePreferences}
              interfaceSaveStatus={interfaceSaveStatus}
              onCameraStatusChange={setCameraStatus}
            />
          ) : activeNav === "Memory" ? (
            <MemoryPanel
              messages={messages}
              memories={status?.memories ?? []}
              tasks={agentTasks}
              backendOnline={backendOnline}
              memory={serviceLabel(status?.memory)}
              savedCount={typeof status?.memory === "object" ? status.memory.savedCount : undefined}
              apiUrl={apiUrl}
              sessionId={sessionId}
              clearMemory={clearMemory}
              refreshStatus={refreshStatus}
            />
          ) : activeNav === "AI Assistant" ? (
            <section className="chat-studio">
              <div className="chat-studio-header">
                <div><span className="heading-kicker">INTERACTION CHANNEL / 02</span><strong>Conversation stream</strong></div>
                <span className={`chat-state-chip ${currentOrbState}`}><i />{stateTitle(currentOrbState)}</span>
                <span className="chat-turn-count">{messages.length.toString().padStart(2, "0")} MESSAGES</span>
              </div>
              <div className="chat-studio-grid">
                {chatPanel}
                <aside className="right-column">
                  <AgentPanel status={status} task={selectedTask} backendOnline={backendOnline} activity={activity} tools={tools} approvals={approvals} onApproval={runApproval} artifactUrl={apiUrl} errorMessage={actionError} />
                  <SystemPanel
                    backendOnline={backendOnline}
                    provider={selectedProvider}
                    providerStatus={selectedProviderStatus(status, selectedProvider)}
                    providerModel={selectedProviderModel(status, selectedProvider)}
                    openrouterUsage={typeof status?.openrouter === "object" ? status.openrouter.usage : undefined}
                    memory={memoryLabel}
                    agent={serviceLabel(status?.agent)}
                    microphone={microphoneLabel}
                    microphoneListening={isListening}
                    activateMicrophone={() => void requestMicrophonePermission()}
                    statusMessage={statusMessage}
                    refreshStatus={() => void refreshStatus()}
                  />
                </aside>
              </div>
            </section>
          ) : activeNav === "Missions" ? (
            <MissionsPanel tasks={tasks} agents={status?.agents ?? []} approvals={approvals} activity={activity} onApproval={runApproval} onControl={runTaskControl} controlBusy={taskControlBusy} onCreateMission={() => { setActiveNav("AI Assistant"); setDraft("Plan and execute this mission: "); }} onSelect={(task) => { setSelectedTask(task); setActiveNav("Home"); }} errorMessage={actionError} backendOnline={backendOnline} statusReady={statusReady} />
          ) : activeNav === "Task Manager" ? (
            <TaskManagerPanel
              tasks={status?.managedTasks ?? []}
              reminders={status?.reminders ?? []}
              backendOnline={backendOnline}
              statusReady={statusReady}
              onPrompt={(prompt) => { setActiveNav("AI Assistant"); setDraft(prompt); }}
            />
          ) : activeNav === "Vision" ? (
            <VisionPanel
              apiUrl={apiUrl}
              sessionId={sessionId}
              backendOnline={backendOnline}
              provider={selectedProvider}
              providerStatus={selectedProviderStatus(status, selectedProvider)}
            />
          ) : (
            <div className="dashboard-grid">
              <div className="primary-column">
                <section className={`core-card ${currentOrbState} mode-${jarvisMode}`} aria-label={`JARVIS Core, ${jarvisModeLabel(jarvisMode)}`}>
                  <div className="core-meta">
                    <span><i className="tiny-pulse" /> JARVIS CORE</span>
                    <span className="mono core-mode-token">{jarvisModeLabel(jarvisMode)}</span>
                  </div>
                  <div className="orb-zone">
                    <div className="orb-rings ring-outer" />
                    <div className="orb-rings ring-mid" />
                    <div className="orb-rings ring-inner" />
                    <div className="orb-ticks" />
                    <div className="orb-particles" aria-hidden="true">
                      {Array.from({ length: 10 }, (_, index) => <i key={index} style={{ "--angle": `${index * 36}deg` } as CSSProperties & { "--angle": string }} />)}
                    </div>
                    <div className="orb-glow" />
                    <div className="orb">
                      <div className="orb-core"><span /></div>
                    </div>
                    <div className="orb-scanline" />
                    <div className="orb-label label-left"><span>LAST / SELECTED</span><b>{latestAssistant?.provider?.toUpperCase() ?? selectedProvider.toUpperCase()}</b></div>
                    <div className="orb-label label-right"><span>MICROPHONE</span><b>{isStartingVoice ? "REQUESTING" : isListening ? "LISTENING" : isSpeaking ? "SPEAKING" : microphoneLabel.toUpperCase()}</b></div>
                    <div className="orb-crosshair crosshair-top" />
                    <div className="orb-crosshair crosshair-bottom" />
                  </div>
                  <div className="core-state">
                    <div className={`state-indicator ${currentOrbState}`}><i /></div>
                    <div><strong>{jarvisModeLabel(jarvisMode)}</strong><span>{hasActiveAgentTask ? selectedTask?.title ?? status?.currentTask ?? "An agent task is active." : currentOrbState === "error" ? stateDescription(currentOrbState) : busy ? "A request is in progress." : jarvisModeDescription(jarvisMode)}</span></div>
                    <div className="waveform" aria-label={`Core animation reflecting ${currentOrbState}`}>
                      {Array.from({ length: 19 }, (_, index) => <i key={index} style={{ "--bar": index } as CSSProperties & { "--bar": number }} />)}
                    </div>
                  </div>
                  <div className="core-actions">
                    <button className="core-voice-button" type="button" onClick={isListening ? stopListening : () => void startListening()} disabled={!voiceSettings.enabled || isStartingVoice || busy} aria-pressed={isListening}>
                      <span aria-hidden="true">{isListening ? "■" : "◖"}</span>{isListening ? "Stop listening" : "Start voice"}
                    </button>
                    <button className="core-chat-button" type="button" onClick={() => {
                      setActiveNav("AI Assistant");
                      window.setTimeout(() => document.getElementById("chat-input")?.focus(), 0);
                    }}>Open conversation <span aria-hidden="true">↗</span></button>
                  </div>
                </section>

                {chatPanel}
              </div>
              <aside className="right-column">
                <AgentPanel status={status} task={selectedTask} backendOnline={backendOnline} activity={activity} tools={tools} approvals={approvals} onApproval={runApproval} artifactUrl={apiUrl} errorMessage={actionError} />
                <SystemPanel
                  backendOnline={backendOnline}
                  provider={selectedProvider}
                  providerStatus={selectedProviderStatus(status, selectedProvider)}
                  providerModel={selectedProviderModel(status, selectedProvider)}
                  openrouterUsage={typeof status?.openrouter === "object" ? status.openrouter.usage : undefined}
                  memory={memoryLabel}
                  agent={serviceLabel(status?.agent)}
                  microphone={microphoneLabel}
                  microphoneListening={isListening}
                  activateMicrophone={() => void requestMicrophonePermission()}
                  statusMessage={statusMessage}
                  refreshStatus={() => void refreshStatus()}
                />
                {latestAssistant && <div className="last-response-note"><span className="note-mark">↗</span><span>Latest response ready</span><button onClick={() => speakMessage(latestAssistant.content)} aria-label="Speak latest response">▶</button></div>}
              </aside>
            </div>
          )}
          </div>
        </div>
        <footer className="footer-line"><span>JARVIS PERSONAL INTELLIGENCE</span><span>LOCAL BROWSER SESSION <i /> {new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span></footer>
      </main>
    </div>
  );
}

function getSubtitle(page: string, connected: boolean | null, openrouterStatus: string) {
  if (page === "Home") {
    if (connected === false) return "The interface is ready. Connect the backend to begin.";
    if (connected === null) return "Checking the backend and AI service before your session begins.";
    if (/not configured|disconnected|offline|unavailable|error/i.test(openrouterStatus)) return `Backend connected; OpenRouter is ${openrouterStatus.toLowerCase()}. Configure the server to enable AI replies.`;
    return "Backend and AI readiness are reported by your connected JARVIS service.";
  }
  if (page === "AI Assistant") return "Send a request to the current session; AI replies require a configured OpenRouter service.";
  if (page === "Missions") return "Inspect mission plans, approvals and tool execution reported by the agent.";
  if (page === "Task Manager") return "Review personal tasks and reminders saved for this session.";
  if (page === "Vision") return "Upload an image and ask JARVIS to analyze what is actually visible.";
  if (page === "Memory") return "Review this browser's saved conversation and backend memory status.";
  return "Configure the connection between this interface and your JARVIS backend.";
}

function stateTitle(state: OrbState) {
  return ({ idle: "Systems standing by", listening: "Listening", thinking: "Thinking", processing: "Processing task", executing: "Mission executing", approval: "Awaiting approval", paused: "Mission paused", success: "Task verified", speaking: "Speaking", error: "System alert" })[state];
}

function stateDescription(state: OrbState) {
  return ({ idle: "Awaiting your instruction", listening: "Voice input active", thinking: "Interpreting your request", processing: "Preparing an approved action", executing: "Registered tools are running", approval: "Review the pending action to continue", paused: "Resume the mission when you are ready", success: "The latest task completed", speaking: "Voice output active", error: "Review the reported issue or permission" })[state];
}

function reportedOrbState(value: string): OrbState | null {
  const normalized = value.toLowerCase();
  if (normalized.includes("error") || normalized.includes("fail")) return "error";
  if (normalized.includes("listen")) return "listening";
  if (normalized.includes("process")) return "processing";
  if (normalized.includes("waiting") || normalized.includes("approval")) return "approval";
  if (normalized.includes("paus")) return "paused";
  if (normalized.includes("running") || normalized.includes("execut")) return "executing";
  if (normalized.includes("think") || normalized.includes("plan")) return "thinking";
  if (normalized.includes("speak") || normalized.includes("respond")) return "speaking";
  if (normalized.includes("complete") || normalized.includes("success")) return "success";
  if (normalized.includes("idle") || normalized.includes("standby")) return "idle";
  return null;
}

function InlineText({ text }: { text: string }) {
  return <>{text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={index}>{part.slice(1, -1)}</code>;
    return part;
  })}</>;
}

function PersonalAccessLock({ mode, apiUrl, onUnlocked, onSetup }: {
  mode: "loading" | "setup" | "locked";
  apiUrl: (path: string) => string;
  onUnlocked: () => void;
  onSetup: () => void;
}) {
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(apiUrl("/api/personal-access/unlock"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin })
      });
      const payload = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? "Unlock failed.");
      onUnlocked();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unlock failed.");
    } finally {
      setBusy(false);
    }
  };

  const setup = async (event: FormEvent) => {
    event.preventDefault();
    if (pin !== confirmPin) {
      setMessage("PIN entries do not match.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(apiUrl("/api/personal-access/setup"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin, confirmPin })
      });
      const payload = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? "PIN setup failed.");
      onSetup();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "PIN setup failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="personal-lock-screen">
      <div className="personal-lock-ambient" />
      <section className="personal-lock-card">
        <div className="brand-mark personal-lock-mark"><span>J</span><i /></div>
        <span className="heading-kicker">PERSONAL ACCESS CONTROL</span>
        <h1>{mode === "setup" ? "Create your PIN" : mode === "loading" ? "Initializing" : "JARVIS is locked"}</h1>
        <p>{mode === "setup" ? "Protect this JARVIS session with a private 4 to 8 digit PIN." : mode === "loading" ? "Checking personal access…" : "Enter your PIN to continue."}</p>
        {mode !== "loading" && <form onSubmit={mode === "setup" ? setup : unlock}>
          <label><span>{mode === "setup" ? "New PIN" : "PIN"}</span><input type="password" inputMode="numeric" pattern="[0-9]{4,8}" minLength={4} maxLength={8} value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))} autoComplete={mode === "setup" ? "new-password" : "current-password"} autoFocus disabled={busy} /></label>
          {mode === "setup" && <label><span>Confirm PIN</span><input type="password" inputMode="numeric" pattern="[0-9]{4,8}" minLength={4} maxLength={8} value={confirmPin} onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, ""))} autoComplete="new-password" disabled={busy} /></label>}
          {message && <div className="personal-lock-message">{message}</div>}
          <button className="primary-button" type="submit" disabled={busy || pin.length < 4 || (mode === "setup" && confirmPin.length < 4)}>{busy ? "Processing…" : mode === "setup" ? "Create and unlock" : "Unlock JARVIS"}</button>
        </form>}
      </section>
    </main>
  );
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    window.setTimeout(() => setCopyState("idle"), 1800);
  };
  const caption = copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : label;
  return <button type="button" className={`copy-button copy-${copyState}`} onClick={() => void copy()} aria-label={copyState === "idle" ? `${label} to clipboard` : caption} title={`${label} to clipboard`}>
    <span aria-hidden="true">{copyState === "copied" ? "✓" : "⧉"}</span><span>{caption}</span>
    <span className="sr-only" role="status">{copyState === "idle" ? "" : caption}</span>
  </button>;
}

const HASH_COMMENT_LANGUAGES = new Set(["py", "python", "sh", "bash", "shell", "zsh", "yaml", "yml", "toml", "rb", "ruby", "ps1", "powershell"]);
const CODE_KEYWORDS = "const|let|var|function|return|if|else|elif|for|while|import|from|export|default|class|new|async|await|def|try|catch|except|finally|throw|raise|true|false|null|undefined|None|True|False|type|interface|extends|implements|in|of|with|as|lambda|yield|public|private|static|void|int|string|bool";

function highlightCode(code: string, language: string) {
  const hashComments = HASH_COMMENT_LANGUAGES.has(language.toLowerCase());
  const pattern = new RegExp(`(${hashComments ? "#.*$|" : ""}\\/\\/.*$|\\/\\*[\\s\\S]*?\\*\\/|"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`|\\b(?:${CODE_KEYWORDS})\\b|\\b\\d+(?:\\.\\d+)?\\b)`, "gm");
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  for (const match of code.matchAll(pattern)) {
    const token = match[0];
    const start = match.index ?? 0;
    if (start > cursor) nodes.push(code.slice(cursor, start));
    const kind = token.startsWith("//") || token.startsWith("/*") || token.startsWith("#") ? "comment" : /^["'`]/.test(token) ? "string" : /^\d/.test(token) ? "number" : "keyword";
    nodes.push(<span className={`tok-${kind}`} key={start}>{token}</span>);
    cursor = start + token.length;
  }
  if (cursor < code.length) nodes.push(code.slice(cursor));
  return nodes;
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  return <figure className="code-block">
    <figcaption><span>{language || "code"}</span><CopyButton text={code} label="Copy code" /></figcaption>
    <pre><code>{highlightCode(code, language)}</code></pre>
  </figure>;
}

function FormattedText({ text }: { text: string }) {
  const lines = text.split(/\n/);
  const blocks: React.ReactNode[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fence = /^\s*```\s*([\w#+.-]*)\s*$/.exec(line);
    if (fence) {
      const codeLines: string[] = [];
      let cursor = index + 1;
      while (cursor < lines.length && !/^\s*```\s*$/.test(lines[cursor])) {
        codeLines.push(lines[cursor]);
        cursor += 1;
      }
      blocks.push(<CodeBlock key={index} code={codeLines.join("\n")} language={fence[1]} />);
      index = cursor;
      continue;
    }
    if (!line.trim()) blocks.push(<div className="formatted-spacer" key={index} />);
    else if (/^\s*[-*]\s+/.test(line)) blocks.push(<div className="formatted-list" key={index}><i /><span><InlineText text={line.replace(/^\s*[-*]\s+/, "")} /></span></div>);
    else if (/^#{1,3}\s+/.test(line)) blocks.push(<strong className="formatted-heading" key={index}><InlineText text={line.replace(/^#{1,3}\s+/, "")} /></strong>);
    else blocks.push(<p key={index}><InlineText text={line} /></p>);
  }
  return <div className="formatted-text">{blocks}</div>;
}

function ChatPanel({
  messages, draft, setDraft, sendMessage, busy, isListening, isStartingVoice, startListening, stopListening, speakMessage, errorMessage, endRef, activeNav, setActiveNav, backendOnline, selectedProvider, changeProvider, selectedModel, availableModels, changeModel, providerStatus, providerLocked, voiceEnabled, mode
}: {
  messages: Message[];
  draft: string;
  setDraft: (value: string) => void;
  sendMessage: (value: string, speakReply?: boolean) => Promise<void>;
  busy: boolean;
  isListening: boolean;
  isStartingVoice: boolean;
  startListening: () => Promise<void>;
  stopListening: () => void;
  speakMessage: (value: string) => void;
  errorMessage: string;
  endRef: React.RefObject<HTMLDivElement>;
  activeNav: string;
  setActiveNav: (value: string) => void;
  backendOnline: boolean | null;
  selectedProvider: AIProviderId;
  changeProvider: (provider: AIProviderId) => void;
  selectedModel: string;
  availableModels: LocalModelItem[];
  changeModel: (model: string) => void;
  providerStatus: string;
  providerLocked: boolean;
  voiceEnabled: boolean;
  mode: JarvisMode;
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void sendMessage(draft);
  };
  const chooseSuggestion = (prompt: string) => {
    setActiveNav("AI Assistant");
    setDraft(prompt);
    window.setTimeout(() => document.getElementById("chat-input")?.focus(), 0);
  };
  return (
    <section className={`chat-card ${activeNav === "AI Assistant" ? "chat-focused" : ""} mode-${mode}`}>
      <div className="section-heading chat-heading">
        <div><span className="heading-kicker">INTERFACE / 01</span><h2>Conversation</h2><small className="chat-mode-label">{jarvisModeLabel(mode)}</small></div>
        <label className="provider-picker"><span>AI PROVIDER</span><select className="provider-select" value={selectedProvider} onChange={(event) => changeProvider(event.target.value as AIProviderId)} disabled={providerLocked} aria-label="AI provider" title={providerLocked ? "The selected provider is pinned until the active task finishes." : "Choose the AI provider for new requests."}>
          <option value="auto">Auto · cost-aware</option>
          <option value="ollama">Ollama · local</option>
          <option value="openrouter">OpenRouter · quota-limited</option>
        </select></label>
        {selectedProvider !== "openrouter" && <label className="provider-picker"><span>LOCAL MODEL</span><select className="provider-select" value={selectedModel} onChange={(event) => changeModel(event.target.value)} disabled={providerLocked} aria-label="Local model for this conversation">
          <option value="">AUTO / SAVED DEFAULT</option>
          {availableModels.map((model) => <option key={model.name} value={model.name}>{model.name}</option>)}
        </select></label>}
        <span className="encrypted-label"><i /> SESSION ACTIVE</span>
      </div>
      <div className="message-stream">
        {messages.length === 0 ? (
          <div className="empty-conversation">
            <div className="empty-symbol">✳</div>
            <p>Start a conversation</p>
            <span>{backendOnline === false ? "Backend offline. Check the connection in System Settings." : backendOnline === null ? "Checking backend availability…" : /not configured|disconnected|offline|unavailable|error/i.test(providerStatus) ? `${selectedProvider === "ollama" ? "Ollama" : "OpenRouter"} is ${providerStatus.toLowerCase()}. Check its backend configuration.` : "Send a message to begin this JARVIS session."}</span>
          </div>
        ) : messages.slice(-7).map((message) => (
          <article className={`message ${message.role}`} key={message.id}>
            <div className="message-avatar">{message.role === "assistant" ? "J" : "S"}</div>
            <div className="message-body">
              <div className="message-meta"><strong>{message.role === "assistant" ? "JARVIS" : "OPERATOR"}</strong><time>{new Date(message.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time></div>
              {message.role === "assistant" && message.model && <small className="message-model" title={message.modelReason}>{message.provider === "openrouter" ? "OPENROUTER" : "OLLAMA"} · {message.model}</small>}
              <FormattedText text={message.content} />
              {message.role === "assistant" && <div className="message-actions">
                <button className="message-speak" onClick={() => speakMessage(message.content)} title="Speak response">▶ <span>Listen</span></button>
                <CopyButton text={message.content} label="Copy response" />
              </div>}
            </div>
          </article>
        ))}
        {busy && <div className="thinking-row"><span className="thinking-dots"><i /><i /><i /></span><span>JARVIS is thinking</span></div>}
        <div ref={endRef} />
      </div>
      {errorMessage && <div className="inline-error"><span>!</span>{errorMessage}</div>}
      {messages.length === 0 && (
        <div className="suggestion-row">
          {modeSuggestions[mode].map((item) => <button key={item.title} onClick={() => chooseSuggestion(item.prompt)}><span>{item.icon}</span>{item.title}<b>↗</b></button>)}
        </div>
      )}
      <form className="composer" onSubmit={submit}>
        <button type="button" className={`mic-button ${isListening ? "mic-active" : ""}`} onClick={isListening ? stopListening : () => void startListening()} aria-label={isListening ? "Stop voice input" : isStartingVoice ? "Requesting microphone permission" : "Start voice input"} aria-pressed={isListening} title={!voiceEnabled ? "Voice assistant disabled" : isListening ? "Stop listening" : isStartingVoice ? "Waiting for microphone permission" : "Voice input"} disabled={!voiceEnabled || isStartingVoice || busy}>{isListening ? "■" : "◖"}</button>
        <input id="chat-input" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={isStartingVoice ? "Waiting for microphone permission…" : isListening ? "Listening for your command…" : mode === "analysis" ? "Describe what you would like me to analyze…" : mode === "creative" ? "What would you like to imagine or create?" : mode === "execution" ? "Ask about the active task…" : "How can I assist you?"} aria-label="Message JARVIS" disabled={busy} />
        <span className="composer-shortcut">↵</span>
        <button className="send-button" type="submit" disabled={!draft.trim() || busy} aria-label="Send message" title="Send message">↑</button>
      </form>
      <div className="composer-note"><span>AI GENERATED CONTENT MAY NEED VERIFICATION</span><span>{jarvisModeLabel(mode)} · VOICE {isStartingVoice ? "REQUESTING" : isListening ? "ACTIVE" : "STANDBY"} · {isListening ? "●" : "○"}</span></div>
    </section>
  );
}

function AgentPanel({ status, task, backendOnline, activity, tools, approvals, onApproval, artifactUrl, errorMessage }: {
  status: StatusPayload | null;
  task: AgentTask | null;
  backendOnline: boolean | null;
  activity: Activity[];
  tools: ToolRun[];
  approvals: Approval[];
  onApproval: (approval: Approval, action: "approve" | "reject") => Promise<void>;
  artifactUrl: (path: string) => string;
  errorMessage: string;
}) {
  const progress = task?.progress ?? (typeof status?.progress === "number" ? Math.min(100, Math.max(0, status.progress)) : null);
  const state = task?.status ? task.status.replace(/_/g, " ") : serviceLabel(status?.agent);
  const currentStep = task?.steps.find((step) => step.id === task.currentStepId);
  return (
    <section className="panel agent-panel">
      <div className="panel-header"><div><span className="heading-kicker">AUTONOMY / 02</span><h2>Agent control</h2></div><span className={`mini-status ${stateClass(state)}`}><i />{state}</span></div>
      <div className="task-focus">
        <div className="task-topline"><span>CURRENT TASK</span><span className="mono">{backendOnline === true ? "CONNECTED" : backendOnline === false ? "OFFLINE" : "CHECKING"}</span></div>
        <strong>{backendOnline === false ? "Backend not connected" : task?.title || status?.currentTask || "No active mission"}</strong>
        {currentStep && <div className="current-step-label">CURRENT STEP <b>{currentStep.title}</b></div>}
        <div className="progress-track"><span style={{ width: progress === null ? "0%" : `${progress}%` }} /></div>
        <div className="progress-label"><span>{progress === null ? "Progress not reported" : `${progress}% complete`}</span><span>{progress === null ? "—" : `${progress}%`}</span></div>
      </div>
      {errorMessage && <div className="inline-error"><span>!</span>{errorMessage}</div>}
      {task?.error && <div className="inline-error"><span>!</span>{task.error}</div>}
      {task?.steps.length ? <div className="execution-plan">
        <div className="subsection-title"><span>EXECUTION PLAN</span><span>{task.steps.filter((step) => step.status === "completed").length}/{task.steps.length} COMPLETE</span></div>
        {task.steps.map((step, index) => {
          const downloadPath = artifactDownloadPath(step.result);
          const desktopResult = desktopResultDetails(step);
          return (
          <div className={`plan-step ${step.status}`} key={step.id}>
            <span className="plan-step-number">{String(index + 1).padStart(2, "0")}</span>
            <div className="plan-step-content">
              <div className="plan-step-title"><strong>{step.title}</strong><span className={`tool-state ${stateClass(step.status)}`}>{step.status.replace(/_/g, " ")}</span></div>
              <span className="plan-tool">AGENT / {(step.agentId || "unassigned").toUpperCase()} · TOOL / {step.toolId}</span>
              {desktopResult && <div className="desktop-action-details">
                <span>DETECTED ACTION / {desktopResult.intent}</span>
                <span>{desktopResult.intent === "OPEN WEBSITE" ? "REQUESTED URL" : "REQUESTED APPLICATION"} / {(desktopResult.applicationId || desktopResult.url || "UNKNOWN").replace(/_/g, " ").toUpperCase()}</span>
                <span>EXECUTION STATUS / {step.status === "failed" ? "FAILED" : desktopResult.succeeded ? "SUCCESS" : "FAILED"}</span>
                {desktopResult.message && <span>{desktopResult.message}</span>}
              </div>}
              {downloadPath && <a className="artifact-download" href={artifactUrl(downloadPath)} target="_blank" rel="noreferrer">Download generated artifact</a>}
              {step.error && <div className="plan-step-error">This step could not be completed.</div>}
            </div>
          </div>
          );
        })}
      </div> : task?.status === "planning" ? <div className="activity-empty">The agent is creating a plan from this request.</div> : null}
      {approvals.length > 0 && <div className="approval-block">
        <div className="subsection-title"><span>AWAITING APPROVAL</span><b>{approvals.length}</b></div>
        {approvals.slice(0, 2).map((approval) => <div className="approval-item" key={approval.id}>
          <strong>{approval.title || "Action requires approval"}</strong><span>{approval.detail || "Review this action before it proceeds."}</span>
          {approval.preview && <details className="approval-preview"><summary>Review prepared content</summary><pre>{approval.preview}</pre></details>}
          <div><button onClick={() => void onApproval(approval, "reject")}>Reject</button><button className="approve-button" onClick={() => void onApproval(approval, "approve")}>Approve</button></div>
        </div>)}
      </div>}
      <div className="activity-section">
        <div className="subsection-title"><span>AGENT ACTIVITY</span><span className={`live-tag ${backendOnline === false ? "offline" : backendOnline === null ? "checking" : ""}`}><i />{backendOnline === true ? "REPORTED" : backendOnline === false ? "OFFLINE" : "CHECKING"}</span></div>
        {activity.length === 0 ? (
          <div className="activity-empty">{backendOnline === false ? "Activity unavailable until the backend connects." : "No activity reported by the agent."}</div>
        ) : activity.slice(0, 4).map((item, index) => <div className="activity-item" key={item.id || `${item.title}-${index}`}>
          <span className={`activity-node ${stateClass(item.state || "")}`} />
          <div><strong>{item.title || "Agent event"}</strong><span>{item.state || "Status update"}</span></div>
          <time>{item.at ? new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</time>
        </div>)}
      </div>
      <div className="tool-section">
        <div className="subsection-title"><span>TOOL EXECUTIONS</span><span className="tool-count">{tools.length.toString().padStart(2, "0")}</span></div>
        {tools.length === 0 ? <div className="tool-empty">No tool runs reported.</div> : tools.slice(0, 8).map((tool, index) => <div className="tool-item" key={tool.id || `${tool.name}-${index}`}>
          <span className="tool-glyph">⌘</span><div className="tool-item-copy"><strong>{tool.name || tool.toolId || "Tool"}</strong><small>{tool.taskTitle || tool.toolId || "Agent task"}{tool.at ? ` · ${new Date(tool.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}</small>
            {tool.status === "failed" && <span className="tool-error">This tool could not complete the action.</span>}
          </div><span className={`tool-state ${stateClass(tool.status || "")}`}>{tool.status || "Unknown"}</span>
        </div>)}
      </div>
      <div className="reminder-section">
        <div className="subsection-title"><span>SESSION REMINDERS</span><span className="tool-count">{(status?.reminders ?? []).length.toString().padStart(2, "0")}</span></div>
        <div className="managed-task-section">
          <div className="subsection-title"><span>PERSONAL TASKS</span><span className="tool-count">{(status?.managedTasks ?? []).length.toString().padStart(2, "0")}</span></div>
          {(status?.managedTasks ?? []).length === 0 ? <div className="tool-empty">{backendOnline === false ? "Task list is unavailable offline." : "No personal tasks saved for this session."}</div> : (status?.managedTasks ?? []).slice(0, 5).map((managedTask) => <div className="managed-task-item" key={managedTask.id}>
            <span className={`activity-node ${stateClass(managedTask.status)}`} />
            <div><strong>{managedTask.title} <em className={`task-priority ${managedTask.priority}`}>{managedTask.priority}</em></strong><span>{managedTask.status.replace(/_/g, " ").toUpperCase()} · UPDATED {new Date(managedTask.updatedAt).toLocaleString()}{managedTask.dueAt ? ` · DUE ${new Date(managedTask.dueAt).toLocaleString()}` : ""}{managedTask.dueAt && Date.parse(managedTask.dueAt) < Date.now() && managedTask.status !== "completed" ? " · OVERDUE" : ""}</span>{managedTask.description && <small>{managedTask.description}</small>}</div>
          </div>)}
        </div>
        {(status?.reminders ?? []).length === 0 ? <div className="tool-empty">{backendOnline === false ? "Reminder status is unavailable offline." : "No reminders saved for this session."}</div> : (status?.reminders ?? []).slice(0, 5).map((reminder) => <div className="reminder-item" key={reminder.id}>
          <span className={`activity-node ${reminder.state === "due" ? "warm" : ""}`} />
          <div><strong>{reminder.title}</strong><span>{reminder.state.toUpperCase()} · {new Date(reminder.remindAt).toLocaleString()}</span>{reminder.note && <small>{reminder.note}</small>}</div>
        </div>)}
      </div>
    </section>
  );
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
}

function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${days ? `${days}d ` : ""}${hours}h ${minutes}m`;
}

function SystemTaskbar({ metrics }: { metrics: SystemMetrics | null }) {
  return (
    <section className="system-taskbar" aria-label="Live system dashboard">
      <div className="system-taskbar-label"><i /> LIVE SYSTEM</div>
      {metrics ? <>
        <div><span>CPU</span><b>{metrics.cpu.usagePercent.toFixed(0)}%</b></div>
        <div><span>RAM</span><b>{metrics.memory.usagePercent.toFixed(0)}%</b></div>
        <div><span>DISK</span><b>{metrics.disk ? `${metrics.disk.usagePercent.toFixed(0)}%` : "—"}</b></div>
        {metrics.battery && <div><span>BATTERY</span><b>{metrics.battery.percent}% · {metrics.battery.pluggedIn ? (metrics.battery.charging ? "CHARGING" : "PLUGGED IN") : "ON BATTERY"}</b></div>}
        <div><span>NET IF</span><b>{metrics.network.length ? "PRESENT" : "NONE"}</b></div>
        <time>{new Date(metrics.capturedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>
      </> : <div className="system-taskbar-loading">Awaiting local telemetry</div>}
    </section>
  );
}

function SystemDashboardPanel({ metrics }: { metrics: SystemMetrics | null }) {
  if (!metrics) return <section className="wide-panel system-dashboard"><div className="section-heading"><div><span className="heading-kicker">SYSTEM / LIVE TELEMETRY</span><h2>System Dashboard</h2></div></div><div className="system-dashboard-empty">Local system telemetry is unavailable. Confirm that JARVIS is connected to the local backend.</div></section>;
  const cards = [
    { label: "CPU", value: `${metrics.cpu.usagePercent.toFixed(1)}%`, detail: `${metrics.cpu.cores} cores · ${metrics.cpu.model}`, percent: metrics.cpu.usagePercent },
    { label: "Memory", value: `${metrics.memory.usagePercent.toFixed(1)}%`, detail: `${formatBytes(metrics.memory.usedBytes)} used · ${formatBytes(metrics.memory.totalBytes)} total`, percent: metrics.memory.usagePercent },
    { label: "Disk", value: metrics.disk ? `${metrics.disk.usagePercent.toFixed(1)}%` : "Unavailable", detail: metrics.disk ? `${formatBytes(metrics.disk.freeBytes)} free · ${metrics.disk.drive}` : "No fixed disk reported", percent: metrics.disk?.usagePercent ?? 0 },
    { label: "Battery", value: metrics.battery ? `${metrics.battery.percent}%` : "Unavailable", detail: metrics.battery ? `${metrics.battery.pluggedIn ? (metrics.battery.charging ? "Charging · plugged in" : "Plugged in · not charging") : "On battery"}` : "No battery telemetry reported", percent: metrics.battery?.percent ?? 0 },
    { label: "GPU VRAM", value: metrics.gpu ? `${metrics.gpu.usagePercent.toFixed(1)}%` : "Unavailable", detail: metrics.gpu ? `${formatBytes(metrics.gpu.usedBytes)} used · ${formatBytes(metrics.gpu.totalBytes)} total · ${metrics.gpu.name}` : "NVIDIA telemetry unavailable", percent: metrics.gpu?.usagePercent ?? 0 }
  ];
  return (
    <section className="wide-panel system-dashboard">
      <div className="section-heading"><div><span className="heading-kicker">SYSTEM / LIVE TELEMETRY</span><h2>System Dashboard</h2></div><span className="settings-chip">REFRESH 3 SEC</span></div>
      <div className="system-dashboard-grid">
        {cards.map((card) => {
          const available = card.value !== "Unavailable";
          const percent = available ? Math.max(0, Math.min(100, card.percent)) : 0;
          return <article className={`system-meter-card${available ? "" : " meter-unavailable"}${percent >= 85 ? " meter-high" : ""}`} key={card.label}>
            <div className="system-gauge" style={{ "--value": percent } as CSSProperties & { "--value": number }} role="img" aria-label={`${card.label}: ${card.value}`}>
              <strong>{available ? `${Math.round(percent)}%` : "—"}</strong>
            </div>
            <div className="system-meter-copy"><span>{card.label}</span><b>{card.value}</b><small>{card.detail}</small></div>
          </article>;
        })}
      </div>
      <div className="system-info-grid">
        <article><span>HOST</span><strong>{metrics.hostname}</strong></article>
        <article><span>PLATFORM</span><strong>{metrics.platform}</strong></article>
        <article><span>UPTIME</span><strong>{formatUptime(metrics.uptimeSeconds)}</strong></article>
        <article><span>NETWORK</span><strong>{metrics.network.map((item) => `${item.name}: ${item.address}`).join(" · ") || "No active external interface"}</strong></article>
      </div>
    </section>
  );
}

function LocalModelManagerPanel({
  apiUrl, metrics, status, selectedProvider, providerStatus, microphone, backendOnline
}: {
  apiUrl: (path: string) => string;
  metrics: SystemMetrics | null;
  status: StatusPayload | null;
  selectedProvider: AIProviderId;
  providerStatus: string;
  microphone: string;
  backendOnline: boolean | null;
}) {
  const [inventory, setInventory] = useState<OllamaModelsPayload | null>(null);
  const [inventoryError, setInventoryError] = useState("");
  const [loading, setLoading] = useState(false);
  const [modelName, setModelName] = useState("llama3.2:3b");
  const [preflight, setPreflight] = useState<ModelPreflight | null>(null);
  const [preflighting, setPreflighting] = useState(false);
  const [pullJob, setPullJob] = useState<{ jobId: string; model: string; status: string; progress?: { status?: string; completed?: number; total?: number }; error?: string } | null>(null);
  const [actionMessage, setActionMessage] = useState("");
  const [busyAction, setBusyAction] = useState("");
  const [modelInfo, setModelInfo] = useState<{ name: string; value: unknown } | null>(null);
  const [benchmark, setBenchmark] = useState<Record<string, unknown> | null>(null);
  const [benchmarkJob, setBenchmarkJob] = useState<ModelBenchmarkJob | null>(null);
  const [showComparison, setShowComparison] = useState(false);
  const [preferenceDraft, setPreferenceDraft] = useState<OllamaModelPreferences | null>(null);

  const refreshModels = useCallback(async () => {
    setLoading(true);
    setInventoryError("");
    try {
      const response = await fetch(apiUrl("/api/ollama/models"), { credentials: "include", cache: "no-store" });
      const payload = await response.json() as OllamaModelsPayload | { error?: { message?: string } };
      if (!response.ok) throw new Error("error" in payload ? payload.error?.message ?? `Inventory returned ${response.status}.` : `Inventory returned ${response.status}.`);
      if (!("models" in payload) || !Array.isArray(payload.models)) throw new Error("Ollama returned an invalid inventory.");
      setInventory(payload);
      setPreferenceDraft((current) => current ?? payload.preferences);
    } catch (error) {
      setInventory(null);
      setInventoryError(error instanceof Error ? error.message : "Ollama inventory is unavailable.");
    } finally {
      setLoading(false);
    }
  }, [apiUrl]);

  useEffect(() => {
    void refreshModels();
    const timer = window.setInterval(() => void refreshModels(), 20_000);
    return () => window.clearInterval(timer);
  }, [refreshModels]);

  useEffect(() => {
    if (!pullJob?.jobId || pullJob.status !== "running") return;
    let active = true;
    const poll = async () => {
      try {
        const response = await fetch(apiUrl(`/api/ollama/models/pull/${encodeURIComponent(pullJob.jobId)}`), { credentials: "include", cache: "no-store" });
        const payload = await response.json() as typeof pullJob & { error?: { message?: string } };
        if (!response.ok) throw new Error(payload.error?.message ?? `Pull status returned ${response.status}.`);
        if (!active) return;
        setPullJob((current) => current?.jobId === pullJob.jobId ? payload : current);
        if (payload.status === "completed") {
          setActionMessage(`${payload.model} installation completed.`);
          void refreshModels();
        }
        if (payload.status === "failed") setActionMessage(payload.error ?? `${pullJob.model} failed.`);
      } catch (error) {
        if (active) setActionMessage(error instanceof Error ? error.message : "Could not read Ollama pull status.");
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [apiUrl, pullJob?.jobId, pullJob?.model, pullJob?.status, refreshModels]);

  useEffect(() => {
    if (!benchmarkJob?.jobId || !["running", "cancelling"].includes(benchmarkJob.status)) return;
    let active = true;
    const poll = async () => {
      try {
        const response = await fetch(apiUrl(`/api/ollama/benchmarks/${encodeURIComponent(benchmarkJob.jobId)}`), {
          credentials: "include",
          cache: "no-store"
        });
        const payload = await response.json() as ModelBenchmarkJob & { error?: { message?: string } };
        if (!response.ok) throw new Error(payload.error?.message ?? `Benchmark status returned ${response.status}.`);
        if (!active) return;
        if (payload.jobId !== benchmarkJob.jobId) throw new Error("Ollama returned a mismatched benchmark job ID.");
        setBenchmarkJob(payload);
        if (payload.status === "completed" && payload.result) {
          setBenchmark(payload.result);
          setActionMessage(`${payload.model} benchmark finished: ${String(payload.result.completed ?? 0)} / ${String(payload.result.total ?? 0)} deterministic checks passed.`);
          void refreshModels();
        } else if (payload.status === "failed" || payload.status === "cancelled") {
          setActionMessage(payload.error ?? `${payload.model} benchmark ${payload.status}.`);
          if (payload.result) setBenchmark(payload.result);
          void refreshModels();
        }
      } catch (error) {
        if (active) setActionMessage(error instanceof Error ? error.message : "Could not read benchmark status.");
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [apiUrl, benchmarkJob?.jobId, benchmarkJob?.status, refreshModels]);

  const checkRequirements = async (event?: FormEvent) => {
    event?.preventDefault();
    const model = modelName.trim();
    if (!model || preflighting) return;
    setPreflighting(true);
    setPreflight(null);
    try {
      const response = await fetch(apiUrl("/api/ollama/models/preflight"), {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ model })
      });
      const payload = await response.json() as ModelPreflight | { error?: { message?: string } };
      if (!response.ok) throw new Error("error" in payload ? payload.error?.message ?? `Preflight returned ${response.status}.` : `Preflight returned ${response.status}.`);
      if (!("estimatedSizeBytes" in payload)) throw new Error("The Ollama preflight response was invalid.");
      setPreflight(payload);
      setActionMessage(payload.installed ? `${model} is already installed.` : payload.canDownload ? "Preflight completed; review the estimate before confirming." : payload.diskCheck);
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : "Model requirements could not be verified.");
    } finally {
      setPreflighting(false);
    }
  };

  const startPull = async () => {
    if (!preflight || preflight.model !== modelName.trim() || preflight.installed || !preflight.canDownload) return;
    const memoryNote = preflight.canLoad ? "Estimated resources may permit loading." : "Current memory estimate may not support loading this model.";
    const confirmation = `Download ${preflight.model}?\nEstimated size: ${formatBytes(preflight.estimatedSizeBytes)} (${preflight.sizeSource}).\n${preflight.diskCheck}\n${memoryNote}\n${preflight.resources.gpu?.name ?? "GPU not reported"} · free VRAM ${preflight.resources.freeVramBytes === null ? "unknown" : formatBytes(preflight.resources.freeVramBytes)}.\nProceed only if you approve this download.`;
    if (!window.confirm(confirmation)) return;
    try {
      const response = await fetch(apiUrl("/api/ollama/models/pull"), {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ model: preflight.model, confirmedEstimateBytes: preflight.estimatedSizeBytes, confirmed: true })
      });
      const payload = await response.json() as { jobId?: string; model?: string; error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? `Pull returned ${response.status}.`);
      if (!payload.jobId || payload.model !== preflight.model) throw new Error("Ollama did not return a valid pull job.");
      setPullJob({ jobId: payload.jobId, model: payload.model, status: "running", progress: { status: "Starting" } });
      setPreflight(null);
      setActionMessage("Ollama pull started; progress is read from its live stream.");
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : "The model download could not be started.");
    }
  };

  const savePreferences = async (next: OllamaModelPreferences) => {
    setBusyAction("preferences");
    try {
      const response = await fetch(apiUrl("/api/ollama/preferences"), {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify(next)
      });
      const payload = await response.json() as { preferences?: OllamaModelPreferences; error?: { message?: string } };
      if (!response.ok || !payload.preferences) throw new Error(payload.error?.message ?? `Preferences returned ${response.status}.`);
      setPreferenceDraft(payload.preferences);
      setActionMessage("Model preferences saved locally.");
      await refreshModels();
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : "Model preferences could not be saved.");
    } finally {
      setBusyAction("");
    }
  };

  const modelAction = async (model: string, action: "load" | "unload" | "delete") => {
    if (busyAction) return;
    if (action === "delete" && !window.confirm(`Permanently remove ${model}? Llama 3.2 3B and the current default are protected.`)) return;
    setBusyAction(`${model}:${action}`);
    try {
      const response = await fetch(apiUrl(`/api/ollama/models/${encodeURIComponent(model)}/${action}`), { method: "POST", credentials: "include" });
      const payload = await response.json() as { status?: string; verified?: boolean; error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? `${action} returned ${response.status}.`);
      if (action !== "delete" && payload.verified !== true) throw new Error(`Ollama did not verify ${action}.`);
      setActionMessage(`${model}: ${payload.status}.`);
      await refreshModels();
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : `${action} failed.`);
    } finally {
      setBusyAction("");
    }
  };

  const showModelInfo = async (model: string) => {
    setBusyAction(`${model}:info`);
    try {
      const response = await fetch(apiUrl(`/api/ollama/models/${encodeURIComponent(model)}/info`), { credentials: "include", cache: "no-store" });
      const payload = await response.json() as unknown;
      if (!response.ok) throw new Error(`Model information returned ${response.status}.`);
      setModelInfo({ name: model, value: payload });
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : "Model information unavailable.");
    } finally {
      setBusyAction("");
    }
  };

  const testModel = async (model: string) => {
    if (benchmarkJob && ["running", "cancelling"].includes(benchmarkJob.status)) return;
    const item = inventory?.models.find((candidate) => candidate.name === model || candidate.name === `${model}:latest`);
    if (item?.capabilities?.includes("embedding")) {
      setActionMessage(`${model} is an embedding model and cannot be tested with chat prompts.`);
      return;
    }
    if (!window.confirm(`Run nine genuine sequential Ollama tests for ${model}? This loads the model, measures system resources, and unloads it afterward if it was not already loaded. You can cancel during the tests.`)) return;
    setBusyAction(`${model}:benchmark`);
    setBenchmark(null);
    try {
      const response = await fetch(apiUrl(`/api/ollama/models/${encodeURIComponent(model)}/benchmark`), {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ confirmed: true })
      });
      const payload = await response.json() as { jobId?: string; model?: string; status?: string; progress?: { completed: number; total: number }; error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? `Benchmark returned ${response.status}.`);
      if (!payload.jobId || payload.model !== model || payload.status !== "running" || !payload.progress) {
        throw new Error("Ollama did not return a valid benchmark job.");
      }
      setBenchmarkJob({ jobId: payload.jobId, model, status: "running", progress: payload.progress });
      setActionMessage(`${model} benchmark running with live progress and resource sampling.`);
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : "Model benchmark failed.");
    } finally {
      setBusyAction("");
    }
  };

  const cancelBenchmark = async () => {
    if (!benchmarkJob || benchmarkJob.status !== "running") return;
    setBenchmarkJob({ ...benchmarkJob, status: "cancelling" });
    try {
      const response = await fetch(apiUrl(`/api/ollama/benchmarks/${encodeURIComponent(benchmarkJob.jobId)}/cancel`), {
        method: "POST",
        credentials: "include"
      });
      const payload = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? `Benchmark cancellation returned ${response.status}.`);
      setActionMessage(`Cancelling ${benchmarkJob.model} after the current Ollama request stops.`);
    } catch (error) {
      setBenchmarkJob({ ...benchmarkJob, status: "running" });
      setActionMessage(error instanceof Error ? error.message : "Benchmark cancellation failed.");
    }
  };

  const providerName = selectedProvider === "auto" ? "Auto routing" : selectedProvider === "ollama" ? "Ollama" : "OpenRouter";
  const providerModel = selectedProvider === "openrouter" ? status?.providers?.openrouter?.model : status?.providers?.ollama?.model;
  const inventoryCards = [
    { label: "Configured model", value: inventory ? `${inventory.activeModel}${inventory.activeModelAvailable ? " · installed" : " · unavailable"}` : inventoryError || (loading ? "Checking…" : "Not reported"), detail: "Ollama service configuration; loaded processes are separately verified via /api/ps." },
    { label: "Default model", value: inventory?.defaultModel ?? "Not reported", detail: "Saved model preference for new local requests." },
    { label: "Loaded processes", value: inventory ? inventory.loadedModels.map((model) => model.name).join(", ") || "None reported" : "Unavailable", detail: "Ollama /api/ps response; keep-alive may retain a runner." },
    { label: "Selected provider", value: `${providerName} · ${providerModel ?? providerStatus}`, detail: "Provider preference is not changed automatically." },
    { label: "Installed models", value: inventory ? String(inventory.models.length) : "Unavailable", detail: "Live /api/tags inventory." },
    { label: "Local voice", value: status?.voice ? `${status.voice.recognitionMode ?? "Not reported"} · ${status.voice.wakeEngine ?? "Not reported"}` : "Not reported", detail: `Microphone: ${microphone}` },
    { label: "Embedding model", value: inventory?.models.find((model) => model.capabilities?.includes("embedding"))?.name ?? "Not installed", detail: "Actual Ollama capability metadata; no vector index is configured." },
    { label: "System RAM", value: metrics ? `${metrics.memory.usagePercent.toFixed(1)}% used` : "Unavailable", detail: metrics ? `${formatBytes(metrics.memory.freeBytes)} free / ${formatBytes(metrics.memory.totalBytes)}` : "System telemetry unavailable" },
    { label: "GPU / VRAM", value: metrics?.gpu?.name ?? "Not reported", detail: metrics?.gpu ? `${formatBytes(metrics.gpu.usedBytes)} / ${formatBytes(metrics.gpu.totalBytes)} · actual nvidia-smi reading` : "No NVIDIA telemetry available" }
  ];
  const roles = [
    ["assistant", "General Assistant"], ["research", "Research Agent"], ["programming", "Programming requests"],
    ["knowledge_retrieval", "Knowledge / embedding"], ["task_planning", "Task Planning Agent"],
    ["productivity", "Productivity Agent"], ["document", "Document Agent"], ["system", "System Agent"], ["memory", "Memory Agent"]
  ] as const;
  const pct = pullJob?.progress?.completed !== undefined && pullJob.progress.total
    ? Math.min(100, Math.round(pullJob.progress.completed / pullJob.progress.total * 100))
    : undefined;

  return <section className="wide-panel offline-intelligence">
    <div className="section-heading">
      <div><span className="heading-kicker">SYSTEM SETTINGS / LOCAL MODEL INTELLIGENCE</span><h2>Ollama Model Command</h2></div>
      <div className="model-manager-actions">
        <button className="offline-configure-model" type="button" onClick={() => setShowComparison(!showComparison)}>{showComparison ? "Hide comparison" : "Compare Models"}</button>
        <button className="secondary-button" type="button" onClick={() => void refreshModels()} disabled={loading}>{loading ? "Discovering…" : "Refresh / discover"}</button>
      </div>
    </div>
    <p className="offline-intelligence-note">Inventory and running processes are read from Ollama. Registry checks contact the public Ollama Registry only when requested. Actions and downloads require explicit confirmation.</p>
    {benchmarkJob && ["running", "cancelling"].includes(benchmarkJob.status) && <div className="model-download-progress benchmark-job-progress" role="status">
      <div><strong>Testing {benchmarkJob.model}</strong><span>{benchmarkJob.status === "cancelling" ? "Cancelling…" : `${benchmarkJob.progress.completed} / ${benchmarkJob.progress.total} tests`}</span></div>
      {benchmarkJob.progress.total > 0 && <div className="system-meter-track"><i style={{ width: `${Math.min(100, Math.round(benchmarkJob.progress.completed / benchmarkJob.progress.total * 100))}%` }} /></div>}
      <small>Genuine Ollama responses · system-wide RAM/GPU samples · no fabricated progress</small>
      {benchmarkJob.status === "running" && <button className="offline-configure-model" type="button" onClick={() => void cancelBenchmark()}>Cancel test</button>}
    </div>}
    {benchmarkJob?.status === "failed" && benchmarkJob.error && <p className="offline-intelligence-error" role="alert">{benchmarkJob.error}</p>}
    {inventoryError && <p className="offline-intelligence-error" role="status">{inventoryError}</p>}
    {backendOnline === false && <p className="offline-intelligence-error">The local JARVIS API is unavailable; model status and controls cannot be verified.</p>}
    <div className="offline-status-grid">{inventoryCards.map((card) => <article className="offline-status-card" key={card.label}><span>{card.label}</span><strong>{card.value}</strong><small>{card.detail}</small></article>)}</div>
    <div className="offline-model-section">
      <div className="offline-model-heading"><div><span className="heading-kicker">OLLAMA /api/tags + /api/ps</span><h3>Installed Models</h3></div><span className={`settings-chip ${inventory ? "offline-connected" : "offline-unavailable"}`}>{inventory?.status ?? (loading ? "CHECKING" : "UNAVAILABLE")}</span></div>
      {inventory?.models.length ? <div className="offline-model-list">{inventory.models.map((model) => {
        const protectedModel = model.name === "llama3.2:3b" || model.name === "llama3.2:latest" || model.name === inventory.defaultModel || model.loaded;
        const benchmarkRow = inventory.benchmarks.find((item) => item.model === model.name);
        const summary = summarizeModelBenchmark(benchmarkRow?.results);
        const benchmarkBusy = Boolean(benchmarkJob && ["running", "cancelling"].includes(benchmarkJob.status));
        const isEmbedding = model.capabilities?.includes("embedding") ?? false;
        return <article className="offline-model-row model-manager-row" key={model.name}>
          <div className="model-manager-identity"><strong>{model.name}</strong>{model.name === inventory.defaultModel && <span className="offline-active-model">DEFAULT</span>}{model.loaded && <span className="model-loaded-chip">LOADED</span>}</div>
          <span>{formatBytes(model.sizeBytes)}</span>
          <small>{model.details?.family ?? "Type not reported"} · {model.details?.parameterSize ?? "size not reported"}{model.details?.quantizationLevel ? ` · ${model.details.quantizationLevel}` : ""}{model.capabilities?.length ? ` · ${model.capabilities.join(", ")}` : ""}</small>
          <small>{model.loaded ? `Loaded · VRAM ${model.sizeVramBytes === undefined ? "not reported" : formatBytes(model.sizeVramBytes)}` : "Unloaded"} · {model.lastUsedAt ? `Last used ${new Date(model.lastUsedAt).toLocaleString()}` : "Last used not recorded"}{benchmarkRow ? ` · Tested ${new Date(benchmarkRow.completedAt).toLocaleString()}` : ""}</small>
          {summary && <small className="model-benchmark-summary">Last genuine test: {summary.passed}/{summary.total} passed{summary.averageLatencyMs === null ? "" : ` · average ${Math.round(summary.averageLatencyMs)} ms`}{summary.averageTokensPerSecond === null ? "" : ` · ${summary.averageTokensPerSecond.toFixed(1)} tokens/s`}</small>}
          <div className="model-manager-actions">
            {!model.loaded ? <button className="offline-configure-model" type="button" onClick={() => void modelAction(model.name, "load")} disabled={Boolean(busyAction) || benchmarkBusy}>Load</button> : <button className="offline-configure-model" type="button" onClick={() => void modelAction(model.name, "unload")} disabled={Boolean(busyAction) || benchmarkBusy}>Unload</button>}
            {model.name !== inventory.defaultModel && <button className="offline-configure-model" type="button" onClick={() => preferenceDraft && void savePreferences({ ...preferenceDraft, defaultModel: model.name, agentModels: { ...preferenceDraft.agentModels, assistant: model.name } })} disabled={Boolean(busyAction) || benchmarkBusy}>Set Default</button>}
            <button className="offline-configure-model" type="button" onClick={() => void showModelInfo(model.name)} disabled={Boolean(busyAction) || benchmarkBusy}>Info</button>
            <button className="offline-configure-model" type="button" onClick={() => void testModel(model.name)} disabled={Boolean(busyAction) || benchmarkBusy || isEmbedding} title={isEmbedding ? "Embedding models cannot be benchmarked with chat prompts" : undefined}>Test Model</button>
            <button className="offline-configure-model model-remove-button" type="button" onClick={() => void modelAction(model.name, "delete")} disabled={Boolean(busyAction) || benchmarkBusy || protectedModel}>Remove</button>
          </div>
        </article>;
      })}</div> : <p className="system-dashboard-empty">{inventory ? "Ollama reported no installed models." : "Model inventory is unavailable."}</p>}
      {showComparison && <ModelComparison models={inventory?.benchmarks ?? []} />}
      {inventory && (inventory.unavailableModels?.length ?? 0) > 0 && <div className="model-recommendations model-unavailable-list"><span className="heading-kicker">PREVIOUSLY SEEN · CURRENTLY UNAVAILABLE</span>
       <div>{inventory.unavailableModels?.map((item) => <span key={item.name}>{item.name} · last seen {new Date(item.lastSeenAt).toLocaleDateString()}</span>)}</div>
      </div>}
      <div className="model-recommendations"><span className="heading-kicker">OPTIONAL RECOMMENDATIONS · NOT AUTO-INSTALLED</span><div>{inventory?.recommendations.map((item) => {
       const installed = inventory?.models.some((model) => model.name === item.model || model.name === `${item.model}:latest`) ?? false;
        return <button key={item.model} type="button" title={`${item.type} · ${installed ? "installed" : "not installed; verify registry tag"}`} onClick={() => { setModelName(item.model); setPreflight(null); }}>{item.model} · {installed ? "installed" : "not installed"}</button>;
      })}</div></div>
      <form className="offline-model-download" onSubmit={(event) => void checkRequirements(event)}>
        <label htmlFor="offline-model-name">Manual model discovery</label>
        <div><input id="offline-model-name" value={modelName} onChange={(event) => { setModelName(event.target.value); setPreflight(null); }} maxLength={200} disabled={pullJob?.status === "running"} />
          <button className="secondary-button" type="submit" disabled={preflighting || !modelName.trim() || backendOnline !== true}>{preflighting ? "Checking…" : "Check requirements"}</button>
          {preflight && !preflight.installed && <button className="primary-button" type="button" onClick={() => void startPull()} disabled={!preflight.canDownload || preflight.model !== modelName.trim() || pullJob?.status === "running"}>Confirm download</button>}</div>
        {preflight && <div className="model-preflight">
          <strong>{preflight.model} · estimated download {formatBytes(preflight.estimatedSizeBytes)}</strong>
          <span>Size source: {preflight.sizeSource}</span>
          <span>RAM {formatBytes(preflight.resources.freeRamBytes)} free / {formatBytes(preflight.resources.totalRamBytes)} · runtime estimate {formatBytes(preflight.resources.estimatedRuntimeBytes)}</span>
          <span>GPU {preflight.resources.gpu?.name ?? "not reported"} · VRAM free {preflight.resources.freeVramBytes === null ? "unknown" : formatBytes(preflight.resources.freeVramBytes)}</span>
          <span>Model storage {preflight.resources.diskDrive ?? "unknown"}: {preflight.resources.diskFreeBytes === null ? "unavailable" : `${formatBytes(preflight.resources.diskFreeBytes)} free`} · {preflight.diskCheck} {preflight.resources.diskSource ? `(${preflight.resources.diskSource})` : ""}</span>
          <span>{preflight.canLoad ? "Current estimates may permit loading." : preflight.cpuFallbackPossible ? "CPU-only fallback may be possible, not guaranteed." : "Available RAM and VRAM are below the conservative runtime estimate."}</span>
          <small>{preflight.resources.estimateNote} Ollama's model directory may be on a different drive than the reported system disk.</small>
        </div>}
        <p>Downloads are opt-in. Registry size is an estimate; cached layers can reduce transfer size. Downloading does not load a model.</p>
        {actionMessage && <p className="offline-model-action" role="status">{actionMessage}</p>}
        {pullJob && <div className="model-download-progress" role="status"><div><strong>{pullJob.model}</strong><span>{pullJob.progress?.status ?? pullJob.status}</span></div>
          {pct !== undefined && <div className="system-meter-track"><i style={{ width: `${pct}%` }} /></div>}
          {pullJob.progress?.completed !== undefined && pullJob.progress.total !== undefined
            ? <small>{formatBytes(pullJob.progress.completed)} / {formatBytes(pullJob.progress.total)} · {pct}% reported by Ollama</small>
            : <small>Ollama has not reported byte totals; no estimated percentage is shown.</small>}
          {pullJob.error && <p className="offline-intelligence-error">{pullJob.error}</p>}</div>}
      </form>
    </div>
    {preferenceDraft && <div className="offline-model-section">
      <div className="offline-model-heading"><div><span className="heading-kicker">PERSISTED LOCAL ROUTER SETTINGS</span><h3>Model Routing & Agent Preferences</h3></div></div>
      <div className="model-preferences-grid">
        <label className="voice-setting"><span>Default model</span><select value={preferenceDraft.defaultModel} onChange={(event) => setPreferenceDraft({ ...preferenceDraft, defaultModel: event.target.value })}>
          {!inventory?.models.some((item) => item.name === preferenceDraft.defaultModel) && <option value={preferenceDraft.defaultModel}>{preferenceDraft.defaultModel} · unavailable</option>}
          {inventory?.models.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select></label>
        <label className="voice-setting"><span>Model keep-alive</span><select value={preferenceDraft.keepAlive} onChange={(event) => setPreferenceDraft({ ...preferenceDraft, keepAlive: event.target.value })}>
          {["0", "30s", "1m", "5m", "10m", "30m", "1h", "24h"].map((item) => <option key={item} value={item}>{item === "0" ? "Unload after request" : item}</option>)}
        </select></label>
        <label className="model-routing-toggle"><input type="checkbox" checked={preferenceDraft.automaticRouting} onChange={(event) => setPreferenceDraft({ ...preferenceDraft, automaticRouting: event.target.checked })} /><span>Automatic model routing</span></label>
      </div>
      <div className="model-agent-assignments">{roles.map(([role, label]) => <label className="voice-setting" key={role}><span>{label}</span><select value={preferenceDraft.agentModels[role] ?? preferenceDraft.defaultModel} onChange={(event) => setPreferenceDraft({
        ...preferenceDraft, agentModels: { ...preferenceDraft.agentModels, [role]: event.target.value }
      })}>{inventory?.models.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}</select></label>)}</div>
      <div className="model-manager-actions"><button className="primary-button" type="button" onClick={() => void savePreferences(preferenceDraft)} disabled={Boolean(busyAction)}>Save routing preferences</button>
        <small>Model assignments are saved locally. Existing five agents remain tool-specialized; they do not each launch an independent LLM process.</small></div>
    </div>}
    {(modelInfo || benchmark) && <div className="offline-model-section model-results-panel">
      <div className="offline-model-heading"><div><span className="heading-kicker">OLLAMA-REPORTED RESULTS</span><h3>{modelInfo ? `Model Information · ${modelInfo.name}` : `Benchmark · ${String(benchmark?.model ?? "")}`}</h3></div><button className="offline-configure-model" type="button" onClick={() => { setModelInfo(null); setBenchmark(null); }}>Close</button></div>
      {modelInfo && <pre>{JSON.stringify(modelInfo.value, null, 2)}</pre>}
      {benchmark && <BenchmarkResults result={benchmark} />}
    </div>}
  </section>;
}

function BenchmarkResults({ result }: { result: Record<string, unknown> }) {
  const tests = Array.isArray(result.tests) ? result.tests as Array<Record<string, unknown>> : [];
  return <div className="benchmark-result-list"><p>{String(result.completed ?? "—")} / {String(result.total ?? "—")} checks passed. Throughput appears only when Ollama reports token counts and duration.</p>
    {tests.map((item) => <article key={String(item.id)}><strong>{String(item.id).replace(/_/g, " ")}</strong>
      <span className={item.passed === true ? "benchmark-pass" : "benchmark-fail"}>{item.passed === true ? "PASSED" : "FAILED"}</span>
      <small>{String(item.latencyMs ?? "—")} ms{typeof item.tokensPerSecond === "number" ? ` · ${item.tokensPerSecond} tokens/s` : " · tokens/s unavailable"}</small>
      {typeof item.error === "string" && <small>{item.error}</small>}
      {typeof item.responsePreview === "string" && <p>{item.responsePreview}</p>}</article>)}
    {typeof result.consistency === "boolean" && <small>Exact repeated-answer consistency: {result.consistency ? "match" : "did not match"}</small>}
  </div>;
}

function ModelComparison({ models }: { models: Array<{ model: string; results: Record<string, unknown>; completedAt: string }> }) {
  const rows = models.map((item) => ({ ...item, summary: summarizeModelBenchmark(item.results) }))
    .filter((item): item is typeof item & { summary: ModelBenchmarkSummary } => item.summary !== null)
    .sort((left, right) => {
      const reliability = right.summary.passed / Math.max(1, right.summary.total) - left.summary.passed / Math.max(1, left.summary.total);
      if (reliability !== 0) return reliability;
      return (left.summary.averageLatencyMs ?? Number.POSITIVE_INFINITY) - (right.summary.averageLatencyMs ?? Number.POSITIVE_INFINITY);
    });
  if (!rows.length) return <div className="model-comparison"><h4>Measured model comparison</h4><p>No completed benchmark results are stored yet. Run a genuine Test Model benchmark to populate this comparison.</p></div>;
  const recommended = rows[0];
  return <div className="model-comparison">
    <h4>Measured model comparison</h4>
    <p>Sorted by passed-test ratio, then average response latency. This is a comparison of recorded tests, not a claim that one model is universally better. RAM and VRAM are system-wide peaks, not model-attributed usage.</p>
    <div className="model-comparison-table-wrap"><table className="model-comparison-table">
      <thead><tr><th>Model</th><th>Reliability</th><th>Avg latency</th><th>Avg throughput</th><th>Peak system RAM</th><th>Peak GPU memory</th><th>Last tested</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.model}>
        <th scope="row">{row.model}{row.model === recommended.model && <span className="offline-active-model"> BEST MEASURED</span>}</th>
        <td>{row.summary.passed}/{row.summary.total}</td>
        <td>{row.summary.averageLatencyMs === null ? "Not reported" : `${Math.round(row.summary.averageLatencyMs)} ms`}</td>
        <td>{row.summary.averageTokensPerSecond === null ? "Not reported by Ollama" : `${row.summary.averageTokensPerSecond.toFixed(1)} tokens/s`}</td>
        <td>{row.summary.peakRamUsedBytes === null ? "Not reported" : formatBytes(row.summary.peakRamUsedBytes)}</td>
        <td>{row.summary.peakGpuMemoryUsedBytes === null ? "Not reported" : formatBytes(row.summary.peakGpuMemoryUsedBytes)}</td>
        <td>{new Date(row.completedAt).toLocaleString()}</td>
      </tr>)}</tbody>
    </table></div>
  </div>;
}

function SystemPanel({ backendOnline, provider, providerStatus, providerModel, openrouterUsage, memory, agent, microphone, microphoneListening, activateMicrophone, statusMessage, refreshStatus }: {
  backendOnline: boolean | null;
  provider: AIProviderId;
  providerStatus: string;
  providerModel?: string;
  openrouterUsage?: NonNullable<Extract<StatusPayload["openrouter"], object>["usage"]>;
  memory: string;
  agent: string;
  microphone: string;
  microphoneListening: boolean;
  activateMicrophone: () => void;
  statusMessage: string;
  refreshStatus: () => void;
}) {
  const rows = [
    { label: "Backend", value: backendOnline === true ? "Connected" : backendOnline === false ? "Disconnected" : "Unavailable", state: backendOnline === true ? "good" : backendOnline === false ? "bad" : "unknown", icon: "◈" },
    { label: "AI Provider", value: `${provider === "ollama" ? "Ollama" : "OpenRouter"} · ${providerModel ? `${providerModel} · ` : ""}${providerStatus}`, state: stateClass(providerStatus), icon: "✳" },
    ...(provider === "openrouter" && openrouterUsage ? [{
      label: "OpenRouter quota",
      value: `${openrouterUsage.requestsPerDay}/${openrouterUsage.limits.requestsPerDay} today · ${openrouterUsage.requestsPerMinute}/${openrouterUsage.limits.requestsPerMinute} rolling RPM`,
      state: openrouterUsage.remainingRequestsToday > 0 && openrouterUsage.remainingRequestsThisMinute > 0 ? "good" : "warm",
      icon: "◷"
    }] : []),
    { label: "Microphone", value: microphone, state: stateClass(microphone), icon: "◖" },
    { label: "Memory", value: backendOnline === false ? "Unavailable" : memory, state: backendOnline === false ? "bad" : stateClass(memory), icon: "▤" },
    { label: "Agent", value: backendOnline === false ? "Unavailable" : agent, state: backendOnline === false ? "bad" : stateClass(agent), icon: "⌁" }
  ];
  return (
    <section className="panel system-panel">
      <div className="panel-header"><div><span className="heading-kicker">DIAGNOSTICS / 03</span><h2>System status</h2></div><button className="small-refresh" onClick={refreshStatus} aria-label="Refresh statuses">↻</button></div>
      <div className="system-list">{rows.map((row) => <div className="system-row" key={row.label}>
        <span className={`system-icon ${row.state}`}>{row.icon}</span>
        <span className="system-name">{row.label}</span>
        <span className={`system-value ${row.state}`}><i />{row.value}</span>
      </div>)}</div>
      {backendOnline === false && <div className="system-notice" title={statusMessage}>{statusMessage || "Backend is disconnected. Check the API connection or server logs."}</div>}
      <div className="microphone-activation">
        <span aria-live="polite">{microphoneListening ? "Microphone is actively listening." : "Microphone access is only requested when you activate voice."}</span>
        <button type="button" onClick={activateMicrophone}>
          {microphone === "Denied" ? "Retry permission" : microphone === "Granted" ? "Check microphone" : "Enable microphone"}
        </button>
      </div>
      <div className="system-foot"><span>STATUS POLL</span><span>EVERY 15 SEC</span></div>
    </section>
  );
}

function SettingsPanel({
  apiDraft, setApiDraft, saveApiBase, apiSaved, apiBase,
  voiceSettings, updateVoiceSettings, enableLocalWake, emergencyPrivacyShutdown, localWakeActive, localWakeStatus,
  voices, microphoneDevices, speakMessage, isSpeaking, stopSpeaking, microphone,
  apiUrl, account, setAccount, preferences, setPreferences, lockPersonalAccess,
  clockPreferences, updateClockPreferences, clockSaveStatus,
  interfacePreferences, updateInterfacePreferences, saveInterfacePreferences, interfaceSaveStatus,
  onCameraStatusChange
}: {
  apiDraft: string;
  setApiDraft: (value: string) => void;
  saveApiBase: (event: FormEvent) => void;
  apiSaved: boolean;
  apiBase: string;
  voiceSettings: VoiceSettings;
  updateVoiceSettings: (update: Partial<VoiceSettings>) => void;
  enableLocalWake: () => Promise<void>;
  emergencyPrivacyShutdown: () => void;
  localWakeActive: boolean;
  localWakeStatus: string;
  voices: SpeechSynthesisVoice[];
  microphoneDevices: MediaDeviceInfo[];
  speakMessage: (value: string) => void;
  isSpeaking: boolean;
  stopSpeaking: () => void;
  microphone: string;
  apiUrl: (path: string) => string;
  account: UserAccount | null;
  setAccount: (account: UserAccount | null) => void;
  preferences: PersonalPreferences | null;
  setPreferences: (preferences: PersonalPreferences) => void;
  lockPersonalAccess: () => Promise<void>;
  clockPreferences: ClockPreferences;
  updateClockPreferences: (preferences: ClockPreferences) => void;
  clockSaveStatus: string;
  interfacePreferences: JarvisInterfacePreferences;
  updateInterfacePreferences: (update: Partial<JarvisInterfacePreferences>) => void;
  saveInterfacePreferences: () => Promise<void>;
  interfaceSaveStatus: string;
  onCameraStatusChange: (status: CameraStatus) => void;
}) {
  const [provider, setProvider] = useState<"ollama" | "openrouter">(() => localStorage.getItem("jarvis.ai.settings.provider") === "openrouter" ? "openrouter" : "ollama");
  const [providerModel, setProviderModel] = useState(() => localStorage.getItem("jarvis.ai.settings.model") ?? "");
  const [visionModel, setVisionModel] = useState(() => localStorage.getItem("jarvis.ai.settings.visionModel") ?? "llava:7b");
  const [providerBaseUrl, setProviderBaseUrl] = useState(() => localStorage.getItem("jarvis.ai.settings.baseUrl") ?? "http://127.0.0.1:11434");
  const [providerKey, setProviderKey] = useState("");
  const [providerTest, setProviderTest] = useState("");
  const [pinChange, setPinChange] = useState({ current: "", next: "", confirm: "" });
  const [pinChangeStatus, setPinChangeStatus] = useState("");
  const changePersonalPin = async (event: FormEvent) => {
    event.preventDefault();
    setPinChangeStatus("Updating…");
    try {
      const response = await fetch(apiUrl("/api/personal-access/change"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPin: pinChange.current, newPin: pinChange.next, confirmPin: pinChange.confirm })
      });
      const payload = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message ?? "PIN change failed.");
      setPinChange({ current: "", next: "", confirm: "" });
      setPinChangeStatus("PIN changed successfully.");
    } catch (error) {
      setPinChangeStatus(error instanceof Error ? error.message : "PIN change failed.");
    }
  };
  const configureProvider = (next: "ollama" | "openrouter") => {
    setProvider(next);
    setProviderBaseUrl(next === "ollama" ? "http://127.0.0.1:11434" : "https://openrouter.ai/api/v1");
  };
  const saveProvider = async (test = false) => {
    setProviderTest(test ? "Testing…" : "Saving…");
    const body = { provider, model: providerModel.trim(), baseUrl: providerBaseUrl.trim(), ...(provider === "ollama" && visionModel.trim() ? { visionModel: visionModel.trim() } : {}), ...(provider === "openrouter" && providerKey ? { apiKey: providerKey } : {}) };
    try {
      const response = await fetch(apiUrl(test ? "/api/providers/test" : "/api/providers/settings"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      const payload = await response.json() as {
        status?: string;
        message?: string;
        reply?: string;
        latencyMs?: number;
        tokenUsage?: { totalTokens?: number };
        error?: { message?: string };
      };
      setProviderTest(!response.ok
        ? `${payload.status ?? "Connection failed"} · ${payload.message ?? payload.error?.message ?? "No further details."}`
        : test
          ? `${payload.status ?? "Connected"}${payload.latencyMs !== undefined ? ` · ${payload.latencyMs} ms` : ""}${payload.tokenUsage?.totalTokens !== undefined ? ` · ${payload.tokenUsage.totalTokens} tokens` : ""}${payload.reply ? ` · ${payload.reply.slice(0, 80)}` : ""}`
          : "Saved");
      if (response.ok && !test) {
        localStorage.setItem("jarvis.ai.settings.provider", provider);
        localStorage.setItem("jarvis.ai.settings.model", providerModel.trim());
        localStorage.setItem("jarvis.ai.settings.baseUrl", providerBaseUrl.trim());
        if (provider === "ollama") localStorage.setItem("jarvis.ai.settings.visionModel", visionModel.trim());
      }
    } catch (error) {
      setProviderTest(error instanceof Error ? error.message : "The provider verification request failed.");
    }
  };
  return <section className="wide-panel settings-panel">
    <div className="section-heading"><div><span className="heading-kicker">CONFIGURATION / 04</span><h2>Connection settings</h2></div><span className="settings-chip">LOCAL TO THIS BROWSER</span></div>
    <form onSubmit={saveApiBase} className="settings-form">
      <label htmlFor="api-base">Backend API base URL</label>
      <p>Leave blank to use the current origin and Vite's <code>/api</code> proxy (default target: <code>http://127.0.0.1:3000</code>).</p>
      <div className="settings-input-row"><input id="api-base" value={apiDraft} onChange={(event) => setApiDraft(event.target.value)} placeholder="http://127.0.0.1:3000" /><button className="primary-button" type="submit">{apiSaved ? "Saved" : "Save connection"}</button></div>
      <div className="settings-current"><span>ACTIVE BASE</span><code>{apiBase || "Same origin /api"}</code></div>
    </form>
    <div className="voice-settings">
      <div className="voice-settings-heading"><div><span className="heading-kicker">AI PROVIDERS / 05</span><h3>Provider configuration</h3></div></div>
      <div className="voice-settings-grid">
        <label className="voice-setting"><span>Provider</span><select value={provider} onChange={(event) => configureProvider(event.target.value as "ollama" | "openrouter")}><option value="ollama">Ollama</option><option value="openrouter">OpenRouter</option></select></label>
        <label className="voice-setting"><span>Model</span><input value={providerModel} onChange={(event) => setProviderModel(event.target.value)} placeholder={provider === "ollama" ? "llama3.2:3b" : "provider/model"} /></label>
        <label className="voice-setting"><span>Base URL</span><input value={providerBaseUrl} onChange={(event) => setProviderBaseUrl(event.target.value)} /></label>
        {provider === "ollama" && <label className="voice-setting"><span>Ollama vision model</span><input value={visionModel} onChange={(event) => setVisionModel(event.target.value)} placeholder="llava:7b" /></label>}
        {provider === "openrouter" && <label className="voice-setting"><span>OpenRouter API key</span><input type="password" value={providerKey} onChange={(event) => setProviderKey(event.target.value)} autoComplete="off" placeholder="Sent only to the backend" /></label>}
      </div>
      <div className="settings-input-row"><button className="secondary-button" type="button" onClick={() => void saveProvider(false)} disabled={!providerModel.trim()}>Save provider</button><button className="primary-button" type="button" onClick={() => void saveProvider(true)} disabled={!providerModel.trim()}>Test connection</button></div>
      {providerTest && <div className="settings-current"><span>PROVIDER STATUS</span><code>{providerTest}</code></div>}
      <div className="settings-note"><span>KEY SECURITY</span><p>OpenRouter credentials are sent only to the JARVIS backend and are never included in provider status responses or browser storage.</p></div>
    </div>
    <ClockSettingsPanel preferences={clockPreferences} onChange={updateClockPreferences} saveStatus={clockSaveStatus} />
    <div className="settings-note">
      <span>ACCOUNT / PERSONALIZATION</span>
      {account ? <p>Signed in as <strong>{account.name}</strong> ({account.email}).</p> : <p>Sign in to save preferences across devices.</p>}
      {account ? <button className="secondary-button" type="button" onClick={async () => {
        await fetch(apiUrl("/api/auth/logout"), { method: "POST" });
        await lockPersonalAccess();
        setAccount(null);
      }}>Sign out</button> : <form onSubmit={async (event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const response = await fetch(apiUrl("/api/auth/login"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: data.get("email"), password: data.get("password") })
        });
        if (response.ok) {
          const payload = await response.json() as { user: UserAccount; preferences: PersonalPreferences };
          setAccount(payload.user);
          setPreferences(payload.preferences);
          document.documentElement.style.setProperty("--accent", payload.preferences.accentColor);
        }
      }}>
        <input name="email" type="email" required placeholder="Email" />
        <input name="password" type="password" required minLength={12} placeholder="Password" />
        <button className="primary-button" type="submit">Sign in</button>
      </form>}
    </div>
    <div className="voice-settings interface-preferences-panel">
      <div className="voice-settings-heading"><div><span className="heading-kicker">LIVE INTERFACE / MODE ENGINE</span><h3>Appearance and interaction</h3></div><span className="voice-capability good">ADAPTIVE DISPLAY</span></div>
      <p className="interface-preferences-copy">JARVIS changes its visual tone from active voice, request, and agent-task state. Display preferences do not change provider or assistant behavior.</p>
      <div className="voice-settings-grid">
        <label className="voice-setting"><span>Animation intensity</span><select value={interfacePreferences.animationIntensity} onChange={(event) => updateInterfacePreferences({ animationIntensity: event.target.value as JarvisInterfacePreferences["animationIntensity"] })}><option value="low">Quiet</option><option value="balanced">Balanced</option><option value="high">Expressive</option></select></label>
        <label className="voice-setting"><span>AI core style</span><select value={interfacePreferences.coreStyle} onChange={(event) => updateInterfacePreferences({ coreStyle: event.target.value as JarvisInterfacePreferences["coreStyle"] })}><option value="orbital">Orbital</option><option value="minimal">Minimal</option></select></label>
        <label className="voice-setting"><span>Layout density</span><select value={interfacePreferences.layout} onChange={(event) => updateInterfacePreferences({ layout: event.target.value as JarvisInterfacePreferences["layout"] })}><option value="immersive">Immersive</option><option value="compact">Compact</option></select></label>
        <label className="voice-checkbox"><input type="checkbox" checked={interfacePreferences.adaptiveColors} onChange={(event) => updateInterfacePreferences({ adaptiveColors: event.target.checked })} /><span><strong>Adaptive mode colours</strong><small>Use a distinct theme for conversation, analysis, idle, creative, and execution states.</small></span></label>
        <label className="voice-checkbox"><input type="checkbox" checked={interfacePreferences.showClock} onChange={(event) => updateInterfacePreferences({ showClock: event.target.checked })} /><span><strong>Show clock</strong><small>Display your configured local clock in the top bar.</small></span></label>
        <label className="voice-checkbox"><input type="checkbox" checked={interfacePreferences.showSidebar} onChange={(event) => updateInterfacePreferences({ showSidebar: event.target.checked })} /><span><strong>Show navigation</strong><small>The top-bar menu can restore the sidebar when hidden.</small></span></label>
        <label className="voice-checkbox"><input type="checkbox" checked={interfacePreferences.ambientEffects} onChange={(event) => updateInterfacePreferences({ ambientEffects: event.target.checked })} /><span><strong>Ambient lighting</strong><small>Use subtle background lighting; disable for lower visual activity.</small></span></label>
        <label className="voice-checkbox"><input type="checkbox" checked={interfacePreferences.reducedMotion} onChange={(event) => updateInterfacePreferences({ reducedMotion: event.target.checked })} /><span><strong>Reduce motion</strong><small>Reduce animated transitions and core movement.</small></span></label>
      </div>
      <div className="voice-actions"><button className="primary-button" type="button" onClick={() => void saveInterfacePreferences()}>{account ? "Save preferences to account" : "Save preferences on device"}</button><span className="interface-save-status" role="status">{interfaceSaveStatus || (account ? "Changes are saved only after confirmation." : "Changes save automatically on this device.")}</span></div>
    </div>
    <form className="personal-pin-settings" onSubmit={changePersonalPin}>
      <div className="voice-settings-heading"><div><span className="heading-kicker">PERSONAL ACCESS / 07</span><h3>Change JARVIS PIN</h3></div></div>
      <div className="voice-settings-grid">
        <label className="voice-setting"><span>Current PIN</span><input type="password" inputMode="numeric" pattern="[0-9]{4,8}" value={pinChange.current} onChange={(event) => setPinChange((current) => ({ ...current, current: event.target.value.replace(/\D/g, "") }))} /></label>
        <label className="voice-setting"><span>New PIN</span><input type="password" inputMode="numeric" pattern="[0-9]{4,8}" value={pinChange.next} onChange={(event) => setPinChange((current) => ({ ...current, next: event.target.value.replace(/\D/g, "") }))} /></label>
        <label className="voice-setting"><span>Confirm new PIN</span><input type="password" inputMode="numeric" pattern="[0-9]{4,8}" value={pinChange.confirm} onChange={(event) => setPinChange((current) => ({ ...current, confirm: event.target.value.replace(/\D/g, "") }))} /></label>
      </div>
      <div className="settings-input-row"><button className="primary-button" type="submit" disabled={pinChange.current.length < 4 || pinChange.next.length < 4 || pinChange.next !== pinChange.confirm}>Change PIN</button></div>
      {pinChangeStatus && <div className="settings-current"><span>PIN STATUS</span><code>{pinChangeStatus}</code></div>}
    </form>
    {account && <div className="voice-settings">
      <div className="voice-settings-heading"><div><span className="heading-kicker">APPEARANCE / 06</span><h3>Workspace personalization</h3></div></div>
      <div className="voice-settings-grid">
        <label className="voice-setting"><span>Accent color</span><input type="color" value={preferences?.accentColor || "#5ce1e6"} onChange={(event) => {
          const accentColor = event.target.value;
          document.documentElement.style.setProperty("--accent", accentColor);
          if (preferences) setPreferences({ ...preferences, accentColor });
        }} /></label>
        <label className="voice-setting"><span>Font size</span><select value={preferences?.fontSize || "medium"} onChange={(event) => preferences && setPreferences({ ...preferences, fontSize: event.target.value as PersonalPreferences["fontSize"] })}>
          <option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option>
        </select></label>
        <button className="primary-button" type="button" onClick={async () => {
          if (!preferences) return;
          await fetch(apiUrl("/api/auth/preferences"), {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(preferences)
          });
        }}>Save personalization</button>
      </div>
    </div>}
    <div className="voice-settings">
      <div className="voice-settings-heading"><div><span className="heading-kicker">VOICE & VISION / LOCAL DEVICE CONTROLS</span><h3>Voice and vision</h3></div><span className={`voice-capability ${stateClass(microphone)}`}>{microphone.toUpperCase()}</span></div>
      <div className="voice-settings-grid">
        <label className="voice-setting" htmlFor="voice-language">
          <span>Speech language</span>
          <select id="voice-language" value={voiceSettings.language} onChange={(event) => updateVoiceSettings({ language: event.target.value })}>
            <option value="en-US">English (United States)</option>
            <option value="en-GB">English (United Kingdom)</option>
            <option value="en-IN">English (India)</option>
            <option value="fr-FR">French</option>
            <option value="de-DE">German</option>
            <option value="es-ES">Spanish</option>
            <option value="ja-JP">Japanese</option>
          </select>
        </label>
        <label className="voice-setting" htmlFor="voice-output">
          <span>Spoken voice</span>
          <select id="voice-output" value={voiceSettings.voiceURI} onChange={(event) => updateVoiceSettings({ voiceURI: event.target.value })}>
            <option value="">System default</option>
            {voices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} · {voice.lang}</option>)}
          </select>
          {voices.length === 0 && <small>Browser voices have not been reported.</small>}
        </label>
        <label className="voice-checkbox">
          <input type="checkbox" checked={voiceSettings.autoSpeakVoiceReplies} onChange={(event) => updateVoiceSettings({ autoSpeakVoiceReplies: event.target.checked })} />
          <span><strong>Speak voice-request replies</strong><small>Automatically read responses to microphone-submitted requests.</small></span>
        </label>
        <label className="voice-checkbox">
          <input type="checkbox" checked={voiceSettings.enabled} onChange={(event) => updateVoiceSettings({ enabled: event.target.checked })} />
          <span><strong>Voice assistant</strong><small>Enable microphone activation and voice output.</small></span>
        </label>
        <label className="voice-checkbox">
          <input type="checkbox" checked={voiceSettings.wakeWordEnabled} onChange={(event) => updateVoiceSettings({ wakeWordEnabled: event.target.checked })} />
          <span><strong>Wake phrase listening</strong><small>Continuous wake requires the local openWakeWord service and an explicit microphone permission grant.</small></span>
        </label>
        <label className="voice-checkbox">
          <input type="checkbox" checked={voiceSettings.continuousConversation} onChange={(event) => updateVoiceSettings({ continuousConversation: event.target.checked })} />
          <span><strong>Continuous conversation</strong><small>Automatically resume listening after JARVIS finishes speaking.</small></span>
        </label>
        <label className="voice-checkbox">
          <input type="checkbox" checked={voiceSettings.muted} onChange={(event) => updateVoiceSettings({ muted: event.target.checked })} />
          <span><strong>Mute spoken output</strong><small>Suppress speech synthesis while keeping text replies.</small></span>
        </label>
        <label className="voice-setting" htmlFor="speech-rate">
          <span>Speech speed: {voiceSettings.speechRate.toFixed(1)}x</span>
          <input id="speech-rate" type="range" min="0.5" max="2" step="0.1" value={voiceSettings.speechRate} onChange={(event) => updateVoiceSettings({ speechRate: Number(event.target.value) })} />
        </label>
        <label className="voice-setting" htmlFor="speech-volume">
          <span>Speech volume: {Math.round(voiceSettings.volume * 100)}%</span>
          <input id="speech-volume" type="range" min="0" max="1" step="0.05" value={voiceSettings.volume} onChange={(event) => updateVoiceSettings({ volume: Number(event.target.value) })} />
        </label>
        <label className="voice-setting" htmlFor="microphone-device">
          <span>Microphone</span>
          <select id="microphone-device" value={voiceSettings.microphoneDeviceId} onChange={(event) => updateVoiceSettings({ microphoneDeviceId: event.target.value })}>
            <option value="">System default</option>
            {microphoneDevices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Microphone ${index + 1}`}</option>)}
          </select>
        </label>
        <label className="voice-setting" htmlFor="listening-timeout">
          <span>Listening timeout: {Math.round(voiceSettings.listeningTimeoutMs / 1000)} seconds</span>
          <input id="listening-timeout" type="range" min="3000" max="60000" step="1000" value={voiceSettings.listeningTimeoutMs} onChange={(event) => updateVoiceSettings({ listeningTimeoutMs: Number(event.target.value) })} />
        </label>
        <div className="voice-setting wake-phrase-setting">
          <span>Wake phrase</span>
          <strong>Hey JARVIS</strong>
        </div>
        <label className="voice-setting" htmlFor="wake-sensitivity">
          <span>Wake sensitivity: {Math.round(voiceSettings.wakeSensitivity * 100)}%</span>
          <input id="wake-sensitivity" type="range" min="0" max="1" step="0.05" value={voiceSettings.wakeSensitivity} onChange={(event) => updateVoiceSettings({ wakeSensitivity: Number(event.target.value) })} />
        </label>
      </div>
      <div className="wake-word-notice"><span>WAKE WORD STATUS: {localWakeStatus.toUpperCase()}</span><p>{localWakeActive ? "Microphone audio is being processed by the verified loopback openWakeWord service." : "Continuous browser-based wake recognition is disabled to avoid sending continuous microphone audio to a browser/cloud service."} Background operation is not guaranteed: this browser stops wake listening while the tab is hidden.</p></div>
      <CameraPanel onStatusChange={onCameraStatusChange} />
      <DesktopPanel />
      <div className="wake-word-notice">
        <span>VOICE CAPABILITY CHECK</span>
        <p>
          Recognition: {(window.SpeechRecognition || window.webkitSpeechRecognition) ? "available in this browser" : "unavailable; manual text input is the fallback"}.
          {" "}Speech synthesis: {(Reflect.get(window, "speechSynthesis") as SpeechSynthesis | undefined) ? "available" : "unavailable"}.
          {" "}Local wake-word service: {localWakeStatus}.
        </p>
      </div>
      <div className="voice-actions">
        <button className="primary-button" type="button" onClick={() => void enableLocalWake()} disabled={localWakeActive}>{localWakeActive ? "Wake listening active" : "Enable local hands-free wake"}</button>
        <button className="primary-button" type="button" onClick={() => speakMessage("This is a preview of the selected JARVIS voice.")}>Preview voice</button>
        {isSpeaking && <button className="voice-stop-button" type="button" onClick={stopSpeaking}>Stop speaking</button>}
        <button className="voice-stop-button" type="button" onClick={emergencyPrivacyShutdown}>Emergency microphone shutdown</button>
      </div>
    </div>
  </section>;
}

function VisionPanel({ apiUrl, sessionId, backendOnline, provider, providerStatus }: {
  apiUrl: (path: string) => string;
  sessionId: string;
  backendOnline: boolean | null;
  provider: AIProviderId;
  providerStatus: string;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [imageSource, setImageSource] = useState<"upload" | "screen" | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [question, setQuestion] = useState("");
  const [analysis, setAnalysis] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState("");
  const analysisUnavailable = backendOnline !== true || /not configured|disconnected|offline|unavailable|error|not reported/i.test(providerStatus);

  useEffect(() => {
    if (!file) {
      setPreviewUrl("");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const chooseImage = (selected: File | undefined, source: "upload" | "screen" = "upload") => {
    setError("");
    setAnalysis("");
    setModel("");
    if (!selected) {
      setFile(null);
      setImageSource(null);
      return;
    }
    if (!["image/jpeg", "image/png", "image/webp"].includes(selected.type)) {
      setFile(null);
      setImageSource(null);
      setError("Choose a PNG, JPEG, or WebP image.");
      return;
    }
    if (selected.size > 10 * 1024 * 1024) {
      setFile(null);
      setImageSource(null);
      setError("The image must be 10 MB or smaller.");
      return;
    }
    setFile(selected);
    setImageSource(source);
  };

  const captureScreen = async () => {
    if (busy || capturing) return;
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError("Screen capture is unavailable in this browser. You can upload an image instead.");
      return;
    }

    setCapturing(true);
    setError("");
    let stream: MediaStream | undefined;
    let video: HTMLVideoElement | undefined;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      if (!video.videoWidth || !video.videoHeight) {
        throw new Error("The shared screen did not provide a video frame. Try sharing again or upload an image.");
      }

      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("The browser could not prepare a screen-capture image.");
      context.drawImage(video, 0, 0);
      const image = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("The browser could not encode the screen capture."));
        }, "image/jpeg", 0.88);
      });
      chooseImage(new File([image], "jarvis-screen-capture.jpg", { type: "image/jpeg" }), "screen");
    } catch (captureError) {
      const message = captureError instanceof Error ? captureError.message : "The screen could not be captured.";
      setError(captureError instanceof Error && captureError.name === "NotAllowedError"
        ? "Screen sharing was canceled or not permitted. Upload an image instead."
        : message);
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
      if (video) video.srcObject = null;
      setCapturing(false);
    }
  };

  const analyze = async (event: FormEvent) => {
    event.preventDefault();
    if (!file || !question.trim() || busy) return;
    setBusy(true);
    setError("");
    setAnalysis("");
    const query = new URLSearchParams({ sessionId, question: question.trim(), provider });
    try {
      const response = await fetch(apiUrl(`/api/vision/analyze?${query.toString()}`), {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file
      });
      type VisionResponse = { analysis?: string; model?: string; error?: { message?: unknown } };
      let payload: VisionResponse;
      try {
        payload = await response.json() as VisionResponse;
      } catch {
        throw new Error(`Vision request failed (${response.status}).`);
      }
      if (!response.ok) {
        throw new Error(typeof payload.error?.message === "string" ? payload.error.message : `Vision request failed (${response.status}).`);
      }
      if (typeof payload.analysis !== "string" || !payload.analysis.trim() || typeof payload.model !== "string") {
        throw new Error("The vision service returned an invalid response.");
      }
      setAnalysis(payload.analysis);
      setModel(payload.model);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "The image could not be analyzed.");
    } finally {
      setBusy(false);
    }
  };

  return <section className="wide-panel vision-panel">
    <div className="vision-page-heading"><div><span className="heading-kicker">VISUAL INTELLIGENCE / USER-SHARED FRAME</span><h2>JARVIS Vision</h2></div><div className="vision-service-status"><span className={backendOnline === true ? "connected" : backendOnline === false ? "offline" : "checking"}><i />API {backendOnline === true ? "CONNECTED" : backendOnline === false ? "OFFLINE" : "CHECKING"}</span><span className={analysisUnavailable ? "unavailable" : "available"}><i />{provider.toUpperCase()} {providerStatus.toUpperCase()}</span></div></div>
    <div className="vision-intro"><span className="vision-mark">◫</span><div><span className="heading-kicker">IMAGE UNDERSTANDING</span><h3>Show JARVIS what you see.</h3><p>Upload a screenshot or image, then ask a question about its visible contents.</p></div></div>
    <form className="vision-form" onSubmit={(event) => void analyze(event)}>
      <label className="vision-upload" htmlFor="vision-image">
        <input id="vision-image" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => chooseImage(event.currentTarget.files?.[0])} disabled={busy || capturing} />
        <span className="vision-upload-icon">＋</span>
        <strong>{file ? file.name : "Choose an image"}</strong>
        <small>PNG, JPEG or WebP · up to 10 MB</small>
      </label>
      <div className="vision-source-actions">
        <button type="button" className="secondary-button vision-capture" onClick={() => void captureScreen()} disabled={busy || capturing}>
          {capturing ? "Capturing one frame…" : "Capture shared screen"}
        </button>
        <small>Browser permission required · one frame only</small>
      </div>
      {previewUrl && file && <div className="vision-preview">
        <img src={previewUrl} alt={`Preview of ${file.name}`} />
        <div><strong>{imageSource === "screen" ? "SCREEN CAPTURE PREVIEW" : "UPLOAD PREVIEW"}</strong><span>{file.name} · {(file.size / (1024 * 1024)).toFixed(2)} MB</span><button type="button" className="danger-outline" onClick={() => chooseImage(undefined)} disabled={busy || capturing}>Remove image</button></div>
      </div>}
      <label className="vision-question-label" htmlFor="vision-question">What should JARVIS look for?</label>
      <textarea id="vision-question" value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={2000} placeholder="Identify the error in this screenshot and explain likely causes…" />
      {error && <div className="inline-error"><span>!</span>{error}</div>}
      <button className="primary-button vision-submit" type="submit" disabled={!file || !question.trim() || busy || capturing || analysisUnavailable}>
        {busy ? "Analyzing image…" : "Analyze image"} <span>{busy ? "◌" : "↗"}</span>
      </button>
      {analysisUnavailable && <p className="vision-service-note">{backendOnline === false ? "Connect the backend to analyze images." : backendOnline === null ? "Waiting for backend status." : `${provider} is ${providerStatus.toLowerCase()}. Configure the selected AI service to analyze images.`}</p>}
    </form>
    {analysis && <section className="vision-result">
      <div className="subsection-title"><span>{provider.toUpperCase()} VISION ANALYSIS</span><span>{model}</span></div>
      <FormattedText text={analysis} />
      <p className="vision-result-note">This is an interpretation of the uploaded image. JARVIS did not change your files or operate your device.</p>
    </section>}
    <div className="vision-privacy"><span>IMAGE PRIVACY</span><p>{provider === "openrouter" ? "The image is sent to the configured OpenRouter vision model for this request only. JARVIS does not save the image. Google API processing and retention follow Google's OpenRouter API terms." : "The image is sent to the configured local Ollama service for this request only. JARVIS does not save the image."}</p></div>
  </section>;
}

function MemoryPanel({ messages, memories: initialMemories, tasks, backendOnline, memory, savedCount, apiUrl, sessionId, clearMemory, refreshStatus }: {
  messages: Message[];
  memories: SavedMemoryItem[];
  tasks: AgentTask[];
  backendOnline: boolean | null;
  memory: string;
  savedCount?: number;
  apiUrl: (path: string) => string;
  sessionId: string;
  clearMemory: () => void;
  refreshStatus: () => Promise<void>;
}) {
  const [memories, setMemories] = useState(initialMemories);
  const [content, setContent] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [kind, setKind] = useState<MemoryKind>("context");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [sourceTaskId, setSourceTaskId] = useState<string | undefined>();
  const [consent, setConsent] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [searchResults, setSearchResults] = useState<SavedMemoryItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const userMessages = messages.filter((message) => message.role === "user").length;
  const completedTasks = tasks.filter((task) => task.status === "completed" && task.finalResponse);

  const loadMemories = useCallback(async () => {
    const query = new URLSearchParams({ sessionId });
    const response = await fetch(apiUrl(`/api/memories?${query.toString()}`));
    type MemoryListResponse = { memories?: SavedMemoryItem[]; error?: { message?: unknown } };
    const payload = await response.json() as MemoryListResponse;
    if (!response.ok || !Array.isArray(payload.memories)) {
      throw new Error(typeof payload.error?.message === "string" ? payload.error.message : `Memory list request failed (${response.status}).`);
    }
    setMemories(payload.memories);
  }, [apiUrl, sessionId]);

  useEffect(() => {
    void loadMemories().catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : "Memories could not be loaded."));
  }, [loadMemories]);

  const clearForm = () => {
    setContent("");
    setTagsText("");
    setKind("context");
    setEditingId(null);
    setSourceTaskId(undefined);
    setConsent(false);
  };

  const saveMemory = async (event: FormEvent) => {
    event.preventDefault();
    if (!consent || busy) return;
    setBusy(true);
    setError("");
    try {
      const payload = {
        sessionId,
        content: content.trim(),
        tags: Array.from(new Set(tagsText.split(",").map((tag) => tag.trim()).filter(Boolean))),
        kind,
        consent: true,
        ...(!editingId && sourceTaskId ? { sourceTaskId } : {})
      };
      const response = await fetch(apiUrl(editingId ? `/api/memories/${encodeURIComponent(editingId)}` : "/api/memories"), {
        method: editingId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      type MemoryWriteResponse = { error?: { message?: unknown } };
      const result = await response.json() as MemoryWriteResponse;
      if (!response.ok) {
        throw new Error(typeof result.error?.message === "string" ? result.error.message : `Memory save failed (${response.status}).`);
      }
      clearForm();
      setSearchResults(null);
      await Promise.all([loadMemories(), refreshStatus()]);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Memory could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const editMemory = (item: SavedMemoryItem) => {
    setEditingId(item.id);
    setContent(item.content);
    setTagsText(item.tags.join(", "));
    setKind(item.kind);
    setSourceTaskId(undefined);
    setConsent(false);
    setError("");
  };

  const deleteMemory = async (item: SavedMemoryItem) => {
    if (!window.confirm("Permanently delete this saved memory? This cannot be undone.")) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(apiUrl(`/api/memories/${encodeURIComponent(item.id)}`), {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, consent: true })
      });
      if (!response.ok) {
        const result = await response.json() as { error?: { message?: unknown } };
        throw new Error(typeof result.error?.message === "string" ? result.error.message : `Memory deletion failed (${response.status}).`);
      }
      if (editingId === item.id) clearForm();
      await Promise.all([loadMemories(), refreshStatus()]);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Memory could not be deleted.");
    } finally {
      setBusy(false);
    }
  };

  const searchMemories = async (event: FormEvent) => {
    event.preventDefault();
    const query = searchText.trim();
    if (query.length < 2) {
      setError("Enter at least two characters to search saved memories.");
      return;
    }
    setError("");
    try {
      const parameters = new URLSearchParams({ sessionId, query, limit: "50" });
      const response = await fetch(apiUrl(`/api/memories/search?${parameters.toString()}`));
      const result = await response.json() as { memories?: SavedMemoryItem[]; error?: { message?: unknown } };
      if (!response.ok || !Array.isArray(result.memories)) {
        throw new Error(typeof result.error?.message === "string" ? result.error.message : `Memory search failed (${response.status}).`);
      }
      setSearchResults(result.memories);
    } catch (searchError) {
      setError(searchError instanceof Error ? searchError.message : "Memories could not be searched.");
    }
  };

  const useTaskSummary = (task: AgentTask) => {
    setEditingId(null);
    setSourceTaskId(task.id);
    setKind("task_summary");
    setContent(`Task: ${task.title}\n\n${(task.finalResponse ?? "").slice(0, 1800)}`.slice(0, 2000));
    setTagsText("task summary");
    setConsent(false);
    setError("");
  };

  const displayedMemories = searchResults ?? memories;

  return <section className="wide-panel memory-panel">
    <div className="section-heading"><div><span className="heading-kicker">CONTEXT / 05</span><h2>Memory</h2></div><span className="settings-chip">SESSION SCOPE · SQLITE</span></div>
    <div className="memory-grid">
      <div className="memory-stat"><span>LOCAL CONVERSATION</span><strong>{messages.length}</strong><small>messages saved in this browser</small></div>
      <div className="memory-stat"><span>USER INPUTS</span><strong>{userMessages}</strong><small>across the current session</small></div>
      <div className="memory-stat"><span>PERSISTENT MEMORY</span><strong className="memory-state">{backendOnline === false ? "Offline" : memory}</strong><small>{backendOnline === false ? "Connect the backend to check memory." : `${savedCount ?? memories.length} records in SQLite`}</small></div>
    </div>
    <div className="memory-info"><div className="memory-icon">▤</div><div><strong>Explicit, editable long-term memory</strong><p>Nothing is stored automatically. Memory is saved to this server's SQLite database only after you confirm. Do not store credentials or sensitive personal information.</p></div><button className="danger-outline" onClick={clearMemory} disabled={messages.length === 0}>Clear browser history</button></div>

    <form className="memory-editor" onSubmit={(event) => void saveMemory(event)}>
      <div className="subsection-title"><span>{editingId ? "EDIT SAVED MEMORY" : "CREATE A MEMORY"}</span><span>EXPLICIT CONSENT REQUIRED</span></div>
      <label htmlFor="memory-content">Fact, preference, project detail, or your conversation summary</label>
      <textarea id="memory-content" value={content} maxLength={2000} onChange={(event) => setContent(event.target.value)} placeholder="Example: My project is AgroRover AI, an autonomous agriculture rover focused on crop monitoring." required />
      <div className="memory-editor-grid">
        <label htmlFor="memory-kind">Memory type<select id="memory-kind" value={kind} onChange={(event) => setKind(event.target.value as MemoryKind)}>
          <option value="context">Relevant context</option>
          <option value="preference">Preference</option>
          <option value="project">Project information</option>
          <option value="conversation_summary">Conversation summary</option>
          <option value="task_summary">Previous task summary</option>
        </select></label>
        <label htmlFor="memory-tags">Tags <small>comma-separated</small><input id="memory-tags" value={tagsText} maxLength={320} onChange={(event) => setTagsText(event.target.value)} placeholder="project, agriculture" /></label>
      </div>
      <label className="memory-consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} required /><span>I approve storing this information persistently in JARVIS memory.</span></label>
      {error && <div className="inline-error"><span>!</span>{error}</div>}
      <div className="memory-form-actions"><button className="primary-button" type="submit" disabled={!content.trim() || !consent || busy || backendOnline === false}>{busy ? "Saving…" : editingId ? "Save changes" : "Save memory"}</button>{editingId && <button className="danger-outline" type="button" onClick={clearForm} disabled={busy}>Cancel edit</button>}</div>
    </form>

    <div className="memory-list">
      <div className="subsection-title"><span>APPROVED PERSISTENT MEMORIES</span><span>{memories.length} SHOWN / {savedCount ?? memories.length} TOTAL</span></div>
      <form className="memory-search" onSubmit={(event) => void searchMemories(event)}>
        <input value={searchText} onChange={(event) => setSearchText(event.target.value)} minLength={2} placeholder="Search saved preferences, projects or summaries…" aria-label="Search persistent memories" />
        <button className="secondary-button" type="submit">Search</button>
        {searchResults && <button className="danger-outline" type="button" onClick={() => setSearchResults(null)}>Show all</button>}
      </form>
      {displayedMemories.length === 0 ? <div className="activity-empty">{searchResults ? "No saved memories matched that search." : "No persistent memories saved. You remain in control of every memory write."}</div> : displayedMemories.map((item) => <article className="approved-memory" key={item.id}>
        <div className="approved-memory-heading"><span className="memory-kind">{item.kind.replace(/_/g, " ")}</span><div><button type="button" className="memory-action" onClick={() => editMemory(item)} disabled={busy}>Edit</button><button type="button" className="memory-action delete" onClick={() => void deleteMemory(item)} disabled={busy}>Delete</button></div></div>
        <p>{item.content}</p>
        <div>{item.tags.map((tag) => <span className="memory-tag" key={`${item.id}-${tag}`}>{tag}</span>)}</div>
        <time>Saved {new Date(item.createdAt).toLocaleString()} · Updated {new Date(item.updatedAt).toLocaleString()}</time>
      </article>)}
    </div>
    <div className="memory-list">
      <div className="subsection-title"><span>PREVIOUS TASK SUMMARIES</span><span>{completedTasks.length} COMPLETED</span></div>
      {completedTasks.length === 0 ? <div className="activity-empty">Completed task summaries can be saved here after you choose a task and approve the memory.</div> : completedTasks.slice(0, 8).map((task) => <div className="memory-entry task-memory-entry" key={task.id}>
        <span className="memory-role">J</span>
        <span><strong>{task.title}</strong><small>{task.finalResponse?.slice(0, 180)}</small></span>
        <button className="memory-action" type="button" onClick={() => useTaskSummary(task)}>Prepare memory</button>
      </div>)}
    </div>
    <div className="memory-list">
      <div className="subsection-title"><span>RECENT SESSION MESSAGES</span><span>{messages.length} TOTAL</span></div>
      {messages.length === 0 ? <div className="activity-empty">No saved conversation yet.</div> : messages.slice(-6).reverse().map((message) => <div className="memory-entry" key={message.id}>
        <span className={`memory-role ${message.role}`}>{message.role === "assistant" ? "J" : "S"}</span>
        <span><strong>{message.role === "assistant" ? "JARVIS" : "YOU"}</strong><small>{message.content.slice(0, 180)}{message.content.length > 180 ? "…" : ""}</small></span>
        <time>{new Date(message.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time>
      </div>)}
    </div>
  </section>;
}

function TaskManagerPanel({ tasks, reminders, backendOnline, statusReady, onPrompt }: {
  tasks: ManagedTaskItem[];
  reminders: ReminderItem[];
  backendOnline: boolean | null;
  statusReady: boolean;
  onPrompt: (prompt: string) => void;
}) {
  const dataReady = backendOnline === true && statusReady;
  const openTasks = tasks.filter((task) => task.status !== "completed");
  const overdueTasks = openTasks.filter((task) => task.dueAt && Date.parse(task.dueAt) < Date.now());
  const dueReminders = reminders.filter((reminder) => reminder.state === "due");
  const unavailableText = backendOnline === false
    ? "Task and reminder data is unavailable while the backend is offline."
    : backendOnline === true && !statusReady
      ? "The backend is reachable, but a status response has not been received."
      : "Synchronizing task and reminder records with the backend.";
  return <section className="wide-panel task-manager-panel">
    <div className="task-manager-title">
      <div><span className="heading-kicker">PRODUCTIVITY LEDGER / SESSION-SCOPED</span><h2>Tasks, in focus.</h2><p>Personal tasks and reminders reported by this JARVIS session.</p></div>
      <div className={`ledger-connection ${backendOnline === false ? "offline" : dataReady ? "connected" : "checking"}`}><i />{backendOnline === false ? "BACKEND OFFLINE" : dataReady ? "SYNCED WITH BACKEND" : backendOnline === true ? "STATUS FEED UNAVAILABLE" : "SYNCING"}</div>
    </div>
    <div className="task-metric-rail">
      <article><span>OPEN TASKS</span><strong>{dataReady ? String(openTasks.length).padStart(2, "0") : "—"}</strong><small>Not marked complete</small></article>
      <article className={overdueTasks.length > 0 && dataReady ? "metric-warning" : ""}><span>PAST DUE</span><strong>{dataReady ? String(overdueTasks.length).padStart(2, "0") : "—"}</strong><small>Based on saved due dates</small></article>
      <article><span>REMINDERS DUE</span><strong>{dataReady ? String(dueReminders.length).padStart(2, "0") : "—"}</strong><small>Reported reminder state</small></article>
      <article><span>ALL TASKS</span><strong>{dataReady ? String(tasks.length).padStart(2, "0") : "—"}</strong><small>Including completed</small></article>
    </div>
    <div className="task-manager-columns">
      <section className="ledger-section">
        <div className="subsection-title"><span>PERSONAL TASKS</span><span>{backendOnline === true ? String(tasks.length).padStart(2, "0") : "—"}</span></div>
        {!dataReady ? <div className="ledger-empty"><span className="empty-glyph">{backendOnline === false ? "!" : "↻"}</span><strong>{backendOnline === false ? "Ledger unavailable" : backendOnline === true ? "Status feed unavailable" : "Connecting to task ledger"}</strong><p>{unavailableText}</p></div>
          : tasks.length === 0 ? <div className="ledger-empty"><span className="empty-glyph">＋</span><strong>No tasks saved yet</strong><p>Ask JARVIS to create a personal task. It will appear here after the backend confirms it.</p><button type="button" className="ledger-action" onClick={() => onPrompt("Help me create a personal task. Ask for the details you need.")}>Create a task with JARVIS <span>↗</span></button></div>
            : <div className="ledger-task-list">{tasks.map((task, index) => {
              const isOverdue = task.status !== "completed" && Boolean(task.dueAt && Date.parse(task.dueAt) < Date.now());
              return <article className={`ledger-task ${task.status}`} key={task.id}>
                <span className="ledger-index">{String(index + 1).padStart(2, "0")}</span>
                <span className={`ledger-status-mark ${task.status}`} />
                <div className="ledger-task-copy"><div><strong>{task.title}</strong><span className={`task-priority ${task.priority}`}>{task.priority}</span></div>
                  {task.description && <p>{task.description}</p>}
                  <small>{task.status.replace(/_/g, " ").toUpperCase()} · UPDATED {new Date(task.updatedAt).toLocaleString()}{task.dueAt ? ` · DUE ${new Date(task.dueAt).toLocaleString()}` : ""}{isOverdue ? " · OVERDUE" : ""}</small>
                </div>
              </article>;
            })}</div>}
      </section>
      <section className="ledger-section reminder-ledger">
        <div className="subsection-title"><span>REMINDERS</span><span>{backendOnline === true ? String(reminders.length).padStart(2, "0") : "—"}</span></div>
        {!dataReady ? <div className="ledger-empty compact"><span className="empty-glyph">◷</span><strong>{backendOnline === false ? "Reminder data unavailable" : backendOnline === true ? "Status feed unavailable" : "Checking reminders"}</strong><p>{unavailableText}</p></div>
          : reminders.length === 0 ? <div className="ledger-empty compact"><span className="empty-glyph">◷</span><strong>No reminders scheduled</strong><p>Ask JARVIS to create a reminder for a time-sensitive task.</p><button type="button" className="ledger-action" onClick={() => onPrompt("Help me schedule a reminder. Ask for the details you need.")}>Create a reminder <span>↗</span></button></div>
            : <div className="ledger-reminder-list">{reminders.map((reminder) => <article className={`ledger-reminder ${reminder.state}`} key={reminder.id}>
              <span className="reminder-clock">{reminder.state === "due" ? "!" : "◷"}</span>
              <div><strong>{reminder.title}</strong><span>{reminder.state.toUpperCase()} · {new Date(reminder.remindAt).toLocaleString()}</span>{reminder.note && <small>{reminder.note}</small>}</div>
            </article>)}</div>}
      </section>
    </div>
    <div className="ledger-footer"><span>Changes are handled by the connected assistant; this view reflects saved backend data only.</span><button type="button" className="text-action" onClick={() => onPrompt("Help me review and organize my open tasks.")}>Review with JARVIS <span>↗</span></button></div>
  </section>;
}

function MissionsPanel({ tasks, agents, approvals, activity, onApproval, onControl, controlBusy, onCreateMission, onSelect, errorMessage, backendOnline, statusReady }: {
  tasks: Task[];
  agents: AgentMissionState[];
  approvals: Approval[];
  activity: Activity[];
  onApproval: (approval: Approval, action: "approve" | "reject") => Promise<void>;
  onControl: (task: AgentTask, action: "pause" | "resume" | "cancel") => Promise<void>;
  controlBusy: boolean;
  onCreateMission: () => void;
  onSelect: (task: AgentTask) => void;
  errorMessage: string;
  backendOnline: boolean | null;
  statusReady: boolean;
}) {
  const dataReady = backendOnline === true && statusReady;
  return <section className="wide-panel missions-panel">
    <div className="mission-command-header">
      <div><span className="heading-kicker">ORCHESTRATION / EXECUTION LOG</span><h2>Mission control.</h2><p>Plans, approval gates, agent assignments and execution results from the backend.</p></div>
      <button type="button" className="mission-launch-button" onClick={onCreateMission} disabled={backendOnline === false}><span>＋</span><span>Draft a mission<small>Open a request in AI Chat</small></span><b>↗</b></button>
    </div>
    <div className={`mission-sync-line ${backendOnline === false ? "offline" : dataReady ? "connected" : "checking"}`}><i />{backendOnline === false ? "Mission records unavailable offline" : dataReady ? `${tasks.length} missions reported` : backendOnline === true ? "Mission status feed unavailable" : "Synchronizing mission state"}<span>NO SIMULATED RUNS</span></div>
    {errorMessage && <div className="inline-error"><span>!</span>{errorMessage}</div>}
    <MultiAgentMissionControl agents={agents} backendOnline={backendOnline} statusReady={statusReady} />
    <div className="mission-columns mission-history-layout">
      <div><div className="subsection-title"><span>TASK HISTORY</span><span>{dataReady ? tasks.length.toString().padStart(2, "0") : "—"}</span></div>
        {tasks.length === 0 ? <div className="empty-state-box mission-empty-state"><span>{dataReady ? "⌁" : backendOnline === false ? "!" : "↻"}</span><strong>{dataReady ? "Mission log is clear" : backendOnline === false ? "Mission data unavailable" : backendOnline === true ? "Mission status feed unavailable" : "Syncing mission history"}</strong><p>{dataReady ? "Start a mission to see its plan, tool calls and verified result here." : backendOnline === false ? "Reconnect the backend to load mission history and approvals." : backendOnline === true ? "The backend is reachable, but mission status has not been reported." : "Waiting for the backend to report saved missions."}</p>{dataReady && <button type="button" className="text-action" onClick={onCreateMission}>Create the first mission <span>↗</span></button>}</div> : tasks.map((task, index) => {
          const canPause = (task.status === "planning" || task.status === "running") && !task.controlRequest;
          const canResume = task.status === "paused";
          const canCancel = ["planning", "running", "waiting_for_approval", "paused"].includes(task.status) && !task.controlRequest;
          return <div className="mission-task-entry" key={task.id}>
            <button className="mission-row mission-task-row" onClick={() => onSelect(task)}>
              <span className="mission-number">{String(index + 1).padStart(2, "0")}</span>
              <span className="mission-task-copy"><strong>{task.title}</strong><small>{task.steps.length} steps · {task.progress}% complete</small>{task.error && <small className="mission-task-error">The requested action could not be completed.</small>}</span>
              <span className={`tool-state ${stateClass(task.status)}`}>{task.status.replace(/_/g, " ")}</span>
            </button>
            {(canPause || canResume || canCancel || task.controlRequest) && <div className="mission-controls">
              {task.controlRequest && <span role="status">{task.controlRequest === "pause" ? "Pause requested · waiting for the current operation" : "Cancellation requested · waiting for the current operation"}</span>}
              {canPause && <button type="button" onClick={() => void onControl(task, "pause")} disabled={controlBusy}>Pause</button>}
              {canResume && <button type="button" onClick={() => void onControl(task, "resume")} disabled={controlBusy}>Resume</button>}
              {canCancel && <button type="button" className="mission-cancel" onClick={() => void onControl(task, "cancel")} disabled={controlBusy}>Cancel mission</button>}
            </div>}
          </div>;
        })}
      </div>
      <div><div className="subsection-title"><span>PENDING APPROVALS</span><span>{dataReady ? approvals.length.toString().padStart(2, "0") : "—"}</span></div>
        {approvals.length === 0 ? <div className="empty-state-box"><span>{dataReady ? "✓" : "↻"}</span><strong>{dataReady ? "No pending approvals" : "Approval queue not connected"}</strong><p>{dataReady ? "Nothing is waiting on your review." : "Approval data appears when the backend status feed is available."}</p></div> : approvals.map((approval) => <div className="mission-approval" key={approval.id}><strong>{approval.title || "Action requires approval"}</strong><p>{approval.detail || "Review the requested action."}</p>{approval.preview && <details className="approval-preview"><summary>Review prepared content</summary><pre>{approval.preview}</pre></details>}<div><button onClick={() => void onApproval(approval, "reject")}>Reject</button><button className="approve-button" onClick={() => void onApproval(approval, "approve")}>Approve</button></div></div>)}
      </div>
    </div>
    <div className="mission-activity"><div className="subsection-title"><span>RECENT AGENT ACTIVITY</span></div>
      {activity.length === 0 ? <div className="activity-empty">{dataReady ? "No activity events reported." : backendOnline === false ? "Agent activity unavailable offline." : "Waiting for the agent activity feed."}</div> : activity.map((item, index) => <div className="activity-item" key={item.id || index}><span className={`activity-node ${stateClass(item.state || "")}`} /><div><strong>{item.title || "Agent event"}</strong><span>{item.state || "Status update"}</span></div><time>{item.at ? new Date(item.at).toLocaleString() : "—"}</time></div>)}
    </div>
  </section>;
}

function MultiAgentMissionControl({ agents, backendOnline, statusReady }: { agents: AgentMissionState[]; backendOnline: boolean | null; statusReady: boolean }) {
  const healthyCount = agents.filter((agent) => agent.connectionStatus === "CONNECTED").length;
  return <section className="multi-agent-control">
    <div className="agent-hub-heading"><div><span className="heading-kicker">SPECIALIST NETWORK / LIVE DESCRIPTORS</span><h3>Agent units</h3></div><span className={`agent-network-count ${backendOnline === false ? "offline" : backendOnline === true && statusReady ? "" : "checking"}`}><i />{backendOnline === false ? "NETWORK OFFLINE" : backendOnline === true && statusReady ? `${healthyCount} HEALTHY / ${agents.length} REPORTED` : "SYNCING NETWORK"}</span></div>
    {agents.length === 0 ? <div className="agent-hub-empty"><span className="empty-glyph">{backendOnline === false ? "!" : backendOnline === true && statusReady ? "◇" : "↻"}</span><div><strong>{backendOnline === false ? "Agent network unavailable" : backendOnline === true && statusReady ? "No agent descriptors reported" : "Establishing backend link"}</strong><p>{backendOnline === false ? "Agent availability cannot be read while the backend is offline." : backendOnline === true && statusReady ? "The backend returned no specialist units for this session." : "Agent status will be shown after the backend status feed responds."}</p></div></div> : <div className="agent-roster">
      {agents.map((agent, index) => <article className={`agent-roster-card agent-status-${agent.status.replace(/_/g, "-")}`} key={agent.id}>
        <div className="agent-unit-visual"><div className="agent-unit-ring" /><div className="agent-unit-core">{String(index + 1).padStart(2, "0")}</div><span className="agent-unit-cross">+</span></div>
        <div className="agent-roster-heading"><strong>{agent.name}</strong><span className={`tool-state ${stateClass(agent.status)}`} title={agent.status.replace(/_/g, " ")}>{agent.status.replace(/_/g, " ")}</span></div>
        <p className="agent-roster-description">{agent.description}</p>
        <div className="agent-capabilities">{agent.toolIds.map((toolId) => <span key={toolId}>{toolId.replace(/_/g, " ")}</span>)}</div>
        <div className="agent-health-summary">
          <span>Initialization: {agent.initializationStatus ?? "INITIALIZING"}</span>
          <span>Connection: {agent.connectionStatus ?? "OFFLINE"}</span>
          <span>Execution: {agent.executionStatus ?? "IDLE"}</span>
          {agent.lastHeartbeat && <span>Heartbeat: {new Date(agent.lastHeartbeat).toLocaleTimeString()}</span>}
        </div>
        <div className="agent-assignment-feed">
          {agent.assignedTasks.length === 0 ? <span className="agent-standby">No assignment reported</span> : agent.assignedTasks.map((assignment) => <div className="agent-assignment" key={`${assignment.taskId}:${assignment.stepId}`}>
            <strong>{assignment.taskTitle}</strong><span>{assignment.stepTitle} · {assignment.status.replace(/_/g, " ")}</span>
          </div>)}
        </div>
        {agent.lastError || agent.recentError ? <p className="agent-output-error">{agent.lastError || "The latest action could not be completed."}</p> : null}
        <div className="agent-run-counts"><span><b>{agent.completedCount}</b> completed</span><span><b>{agent.failedCount}</b> failed</span></div>
      </article>)}
    </div>}
  </section>;
}

export default App;
