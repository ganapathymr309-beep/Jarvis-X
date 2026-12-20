import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { AgentAI, ToolExecutionContext, WebResearchResult, WebSearchResult } from "./types.js";
import { ToolRegistry } from "./tool-registry.js";
import type { PersonalDataStore } from "./personal-data-store.js";
import type { AgentTaskStore } from "./store.js";
import { assertSafeMemoryContent, memoryKindSchema } from "./memory-store.js";
import type { MemoryStore } from "./memory-store.js";
import { renderDocumentPdf, renderResearchPdf } from "./report-renderer.js";
import { executeDesktopAction, getApplicationRegistry } from "../desktop-action-engine.js";

const dataDirectory = resolve(fileURLToPath(new URL("../../../data/", import.meta.url)));
const artifactDirectory = resolve(dataDirectory, "agent-artifacts");
const searchInput = z.object({
  query: z.string().trim().min(2).max(240),
  maxResults: z.number().int().min(1).max(5).default(5)
}).strict();
const webSearchInput = z.object({
  query: z.string().trim().min(2).max(300),
  maxResults: z.number().int().min(1).max(8).default(5)
}).strict();
const webResearchInput = z.object({
  query: z.string().trim().min(2).max(300),
  maxSources: z.number().int().min(1).max(5).default(5)
}).strict();
const researchSourceSchema = z.object({
  id: z.string().regex(/^source-[1-8]$/),
  title: z.string().trim().min(1).max(240),
  url: z.string().url(),
  summary: z.string().max(1000),
  sourcedFacts: z.array(z.string().trim().min(1).max(400)).max(5)
}).strict();
const researchResultSchema = z.object({
  query: z.string().trim().min(2).max(300),
  researchedAt: z.string().datetime(),
  executiveSummary: z.string().trim().min(1).max(1800),
  sources: z.array(researchSourceSchema).min(1).max(5),
  comparison: z.array(z.object({
    dimension: z.string().trim().min(1).max(140),
    observations: z.array(z.object({
      sourceId: z.string().regex(/^source-[1-8]$/),
      statement: z.string().trim().min(1).max(400)
    }).strict()).max(8)
  }).strict()).max(8),
  analysis: z.array(z.string().trim().min(1).max(400)).max(6),
  estimates: z.array(z.object({
    label: z.string().trim().min(1).max(140),
    value: z.string().trim().min(1).max(400),
    assumptions: z.array(z.string().trim().min(1).max(240)).max(5),
    sourceIds: z.array(z.string().regex(/^source-[1-8]$/)).max(5)
  }).strict()).max(8),
  retrievalWarnings: z.array(z.object({
    title: z.string().trim().min(1).max(240),
    url: z.string().url(),
    status: z.string().trim().min(1).max(80)
  }).strict()).max(5)
}).strict();
const researchReferenceSchema = z.string().regex(/^\{\{[a-zA-Z0-9_-]+\.result\}\}$/);
const researchPdfInput = z.object({
  title: z.string().trim().min(1).max(120),
  research: z.union([researchResultSchema, researchReferenceSchema]),
  content: z.string().max(12000).optional()
}).strict();
const preparedResearchPdfInput = z.object({
  title: z.string().trim().min(1).max(120),
  research: researchResultSchema,
  content: z.string().trim().min(1).max(12000)
}).strict();
const calculateInput = z.object({ expression: z.string().trim().min(1).max(256) }).strict();
const titleContentInput = z.object({
  title: z.string().trim().min(1).max(120),
  content: z.string().trim().min(1).max(12000).optional()
}).strict();
const searchFilesInput = z.object({
  query: z.string().trim().max(160),
  directoryId: z.string().regex(/^approved-[1-9]\d*$/).optional(),
  extension: z.enum(["pdf", "docx", "xlsx", "pptx", "txt", "py", "js", "ts", "html", "css", "png", "jpg", "jpeg"]).optional(),
  modifiedAfter: z.string().datetime({ offset: true }).optional(),
  modifiedBefore: z.string().datetime({ offset: true }).optional(),
  recentOnly: z.boolean().optional(),
  maxResults: z.number().int().min(1).max(50).default(10)
}).strict();
const readFileInput = z.object({
  fileId: z.string().trim().min(3).max(1024),
  content: z.string().max(12000).optional()
}).strict();
const taskManagerInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({
    action: z.literal("create"),
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(2000).optional(),
    priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
    dueAt: z.string().datetime({ offset: true }).optional()
  }).strict(),
  z.object({
    action: z.literal("update"),
    taskId: z.string().trim().min(1).max(100),
    title: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().max(2000).optional(),
    priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
    dueAt: z.string().datetime({ offset: true }).optional(),
    status: z.enum(["open", "in_progress", "completed"]).optional()
  }).strict().refine((value) =>
    value.title !== undefined || value.description !== undefined || value.priority !== undefined ||
    value.dueAt !== undefined || value.status !== undefined,
  "An update must include a title, description, priority, deadline, or status.")
]);
const reminderInput = z.object({
  title: z.string().trim().min(1).max(160),
  note: z.string().trim().max(1000).optional(),
  remindAt: z.string().datetime({ offset: true })
}).strict();
const memorySearchInput = z.object({
  query: z.string().trim().min(2).max(200),
  maxResults: z.number().int().min(1).max(10).default(5)
}).strict();
const memorySaveInput = z.object({
  content: z.string().trim().min(1).max(2000),
  tags: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
  kind: memoryKindSchema.default("context")
}).strict();
const readableExtensions = new Set([".txt", ".md", ".markdown", ".csv", ".json", ".yaml", ".yml", ".html", ".htm", ".xml", ".log"]);
const supportedFileExtensions = new Set([
  ".pdf", ".docx", ".xlsx", ".pptx", ".txt", ".py", ".js", ".ts", ".html", ".css",
  ".png", ".jpg", ".jpeg", ".md", ".markdown", ".csv", ".json", ".yaml", ".yml", ".htm", ".xml", ".log"
]);
const sensitiveSegment = /(?:^|[._-])(?:\.env|secret|secrets|credential|credentials|token|password|private[_-]?key|id_rsa)(?:$|[._-])/i;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILE_CHARS = 12_000;
const MAX_SCANNED_FILES = 2_000;
const SKIPPED_SEARCH_DIRECTORIES = new Set(["node_modules", "AppData", "__pycache__"]);

export function createAgentToolRegistry(
  ai: AgentAI,
  options: {
    artifactDirectory?: string;
    fetcher?: typeof fetch;
    now?: () => Date;
    approvedDirectories?: string[];
    personalDataStore?: PersonalDataStore;
    memoryStore?: MemoryStore;
    taskHistoryStore?: AgentTaskStore;
    webSearch?: (query: string, maxResults: number, requestScope?: string, provider?: ToolExecutionContext["provider"]) => Promise<WebSearchResult>;
    webResearch?: (query: string, maxSources: number, requestScope?: string, provider?: ToolExecutionContext["provider"]) => Promise<WebResearchResult>;
  } = {}
) {
  const registry = new ToolRegistry();
  const outputDirectory = options.artifactDirectory ?? artifactDirectory;
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? (() => new Date());
  const approvedDirectories = options.approvedDirectories ?? [resolve(dataDirectory, "approved-files")];
  const personalDataStore = options.personalDataStore;
  const memoryStore = options.memoryStore;
  const taskHistoryStore = options.taskHistoryStore;
  const webSearch = options.webSearch ?? ai.searchWeb?.bind(ai);
  const webResearch = options.webResearch ?? ai.researchWeb?.bind(ai);

  registry.register({
    descriptor: {
      id: "open_application",
      name: "Open application",
      description: "Open an approved application on the Windows laptop.",
      inputDescription: '{"applicationId":"whatsapp"}',
      requiresApproval: false,
      permissionRequirements: ["Only open applications from the approved Windows application registry."]
    },
    schema: z.object({
      applicationId: z.string().trim().min(1).max(80).refine((applicationId) =>
        getApplicationRegistry().some((entry) => entry.id === applicationId)
      )
    }).strict(),
    retrySafe: true,
    async execute(input) {
      return executeDesktopAction({ action: "open_app", applicationId: input.applicationId });
    },
    async verify(result) {
      return verifyDesktopActionResult(result);
    }
  });

  registry.register({
    descriptor: {
      id: "open_file",
      name: "Open file",
      description: "Open a supported file returned by File search using its associated Windows application.",
      inputDescription: '{"fileId":"approved-1:reports/project-report.pdf"}',
      requiresApproval: false,
      permissionRequirements: ["Only open regular files within configured approved directories.", "Never execute arbitrary commands or access unapproved paths."]
    },
    schema: z.object({ fileId: z.string().trim().min(3).max(1024) }).strict(),
    retrySafe: true,
    async execute(input) {
      const file = await identifyApprovedFile(input.fileId, approvedDirectories, true);
      return executeDesktopAction({ action: "open_file", filePath: file.path }, approvedDirectories);
    },
    async verify(result) {
      return verifyDesktopActionResult(result);
    }
  });

  registry.register({
    descriptor: {
      id: "close_application",
      name: "Close application",
      description: "Close an approved application after explicit operator approval.",
      inputDescription: '{"applicationId":"notepad"}',
      requiresApproval: true,
      permissionRequirements: ["Only close applications from the approved Windows application registry.", "Explicit approval is required before closing."]
    },
    schema: z.object({
      applicationId: z.string().trim().min(1).max(80).refine((applicationId) =>
        getApplicationRegistry().some((entry) => entry.id === applicationId)
      )
    }).strict(),
    retrySafe: false,
    async execute(input) {
      return executeDesktopAction({ action: "close_app", applicationId: input.applicationId });
    },
    async verify(result) {
      return verifyDesktopActionResult(result);
    }
  });

  registry.register({
    descriptor: {
      id: "open_website",
      name: "Open website",
      description: "Open an HTTPS/HTTP website in an approved browser.",
      inputDescription: '{"url":"https://youtube.com","browserId":"chrome"}',
      requiresApproval: false,
      permissionRequirements: ["Only approved browser identifiers may be used.", "Only HTTP(S) URLs are accepted."]
    },
    schema: z.object({
      url: z.string().url().refine((url) => ["http:", "https:"].includes(new URL(url).protocol)),
      browserId: z.enum(["chrome", "edge"]).optional()
    }).strict(),
    retrySafe: true,
    async execute(input) {
      return executeDesktopAction({ action: "open_url", url: input.url, browserId: input.browserId });
    },
    async verify(result) {
      return verifyDesktopActionResult(result);
    }
  });

  registry.register({
    descriptor: {
      id: "web_search",
      name: "Web search",
      description: "Search the live web using the configured provider and return grounded answers with source citations.",
      inputDescription: '{"query":"current topic to search","maxResults":5}',
      requiresApproval: false,
      permissionRequirements: ["External Google Search request; query is sent to Google."]
    },
    schema: webSearchInput,
    retrySafe: true,
    async execute(input, context) {
      if (!webSearch) throw new Error("Google Search is not available from the configured AI provider.");
      return webSearch(input.query, input.maxResults, context.sessionId, context.provider);
    },
    async verify(result) {
      const parsed = webSearchOutput.safeParse(result);
      return parsed.success && parsed.data.searchPerformed && parsed.data.answer.trim().length > 0;
    }
  });

  registry.register({
    descriptor: {
      id: "web_research",
      name: "Web research",
      description: "Search current Google results, retrieve the cited webpages with URL Context, and return source-attributed facts separately from analysis and estimates.",
      inputDescription: '{"query":"research question","maxSources":5}',
      requiresApproval: false,
      permissionRequirements: ["External search and webpage retrieval; the query and selected URLs are sent to Google."]
    },
    schema: webResearchInput,
    retrySafe: true,
    async execute(input, context) {
      if (!webResearch) throw new Error("Source-grounded web research is unavailable from the configured AI provider.");
      return webResearch(input.query, input.maxSources, context.sessionId, context.provider);
    },
    async verify(result) {
      const parsed = researchResultSchema.safeParse(result);
      return parsed.success && parsed.data.sources.length > 0 &&
        parsed.data.sources.every((source) => /^https?:\/\//i.test(source.url));
    }
  });

  registry.register({
    descriptor: {
      id: "search_wikipedia",
      name: "Wikipedia search",
      description: "Search Wikipedia and return real article titles, URLs, and search excerpts. This is not a general web search engine.",
      inputDescription: '{"query":"topic to search","maxResults":3}',
      requiresApproval: false,
      permissionRequirements: ["External Wikipedia API request; query is sent to Wikipedia."]
    },
    schema: searchInput,
    retrySafe: true,
    async execute(input) {
      const { query, maxResults } = searchInput.parse(input);
      return searchWikipedia(query, maxResults, fetcher);
    },
    async verify(result) {
      const parsed = wikipediaOutput.safeParse(result);
      return parsed.success && parsed.data.sourceUrl.startsWith("https://en.wikipedia.org/");
    }
  });

  registry.register({
    descriptor: {
      id: "create_research_pdf",
      name: "Generate sourced research PDF",
      description: "Create a professional ReportLab PDF from a verified web_research result, preserving source links and separating sourced findings from AI analysis and estimates.",
      inputDescription: '{"title":"Research report","research":"{{step-1.result}}"}',
      requiresApproval: true,
      permissionRequirements: ["Write a new PDF into the protected artifact directory using the fixed ReportLab renderer after explicit operator approval.", "Never overwrites an existing file or executes model-generated code."]
    },
    schema: researchPdfInput,
    retrySafe: false,
    async prepareForApproval(input) {
      const parsed = researchPdfInput.parse(input);
      if (typeof parsed.research === "string") throw new Error("The completed web research result was not resolved.");
      return {
        title: parsed.title,
        research: parsed.research,
        content: formatResearchPreview(parsed.research)
      };
    },
    approvalDetail(input) {
      const parsed = researchPdfInput.parse(input);
      return `Create "${parsed.title}" as a sourced research PDF using the retrieved findings and references.`;
    },
    async execute(input) {
      const args = preparedResearchPdfInput.parse(input);
      return createResearchPdf(args.title, args.research, outputDirectory, now().toISOString());
    },
    async verify(result) {
      return verifyArtifact(result, ".pdf", outputDirectory);
    }
  });

  registry.register({
    descriptor: {
      id: "calculate",
      name: "Calculator",
      description: "Evaluate a numeric arithmetic expression without executing code.",
      inputDescription: '{"expression":"arithmetic expression from the user request or recorded tool results"}',
      requiresApproval: false,
      permissionRequirements: ["No filesystem or network access."]
    },
    schema: calculateInput,
    retrySafe: false,
    async execute(input) {
      const { expression } = calculateInput.parse(input);
      return { expression, value: evaluateExpression(expression) };
    },
    async verify(result) {
      return typeof result === "object" && result !== null && "value" in result &&
        typeof result.value === "number" && Number.isFinite(result.value);
    }
  });

  registry.register({
    descriptor: {
      id: "get_current_time",
      name: "Current date and time",
      description: "Read the actual server clock in ISO 8601 format.",
      inputDescription: "{}",
      requiresApproval: false,
      permissionRequirements: ["Read-only access to the server clock."]
    },
    schema: z.object({}).strict(),
    retrySafe: false,
    async execute() {
      return { isoTime: now().toISOString() };
    },
    async verify(result) {
      return typeof result === "object" && result !== null && "isoTime" in result &&
        typeof result.isoTime === "string" && !Number.isNaN(Date.parse(result.isoTime));
    }
  });

  registry.register({
    descriptor: {
      id: "create_pdf",
      name: "Create PDF",
      description: "Create a PDF file in JARVIS's protected artifacts folder. Requires explicit operator approval.",
      inputDescription: '{"title":"Report title"}',
      requiresApproval: true,
      permissionRequirements: ["Write a new PDF into the protected artifact directory after explicit approval.", "Never overwrites an existing file."]
    },
    schema: titleContentInput,
    retrySafe: false,
    async prepareForApproval(input, context) {
      const { title } = titleContentInput.parse(input);
      return { title, content: await ai.generateArtifactContent(context.request, context.previousResults, context.sessionId, context.provider, context.conversationHistory) };
    },
    approvalDetail(input) {
      const { title } = titleContentInput.parse(input);
      return `Create "${title}" as a PDF in the JARVIS artifacts folder.`;
    },
    async execute(input) {
      const args = titleContentInput.extend({ content: z.string().trim().min(1).max(12000) }).parse(input);
      const file = await createPdf(args.title, args.content, outputDirectory);
      return file;
    },
    async verify(result) {
      const artifact = artifactOutput.safeParse(result);
      if (!artifact.success || !artifact.data.artifactId.endsWith(".pdf")) return false;
      try {
        const info = await stat(resolve(outputDirectory, artifact.data.artifactId));
        if (!info.isFile() || info.size < 20) return false;
        const header = await readFile(resolve(outputDirectory, artifact.data.artifactId));
        return header.subarray(0, 8).toString("ascii") === "%PDF-1.4";
      } catch {
        return false;
      }
    }
  });

  registry.register({
    descriptor: {
      id: "save_note",
      name: "Save Markdown note",
      description: "Save a Markdown note in JARVIS's protected artifacts folder. Requires explicit operator approval.",
      inputDescription: '{"title":"Research notes"}',
      requiresApproval: true,
      permissionRequirements: ["Write a new Markdown document into the protected artifact directory after explicit approval.", "Never overwrites an existing file."]
    },
    schema: titleContentInput,
    retrySafe: false,
    async prepareForApproval(input, context) {
      const { title } = titleContentInput.parse(input);
      return { title, content: await ai.generateArtifactContent(context.request, context.previousResults, context.sessionId, context.provider, context.conversationHistory) };
    },
    approvalDetail(input) {
      const { title } = titleContentInput.parse(input);
      return `Save "${title}" as a Markdown note in the JARVIS artifacts folder.`;
    },
    async execute(input) {
      const args = titleContentInput.extend({ content: z.string().trim().min(1).max(12000) }).parse(input);
      const file = await saveNote(args.title, args.content, outputDirectory);
      return file;
    },
    async verify(result) {
      const artifact = artifactOutput.safeParse(result);
      if (!artifact.success || !artifact.data.artifactId.endsWith(".md")) return false;
      try {
        const info = await stat(resolve(outputDirectory, artifact.data.artifactId));
        return info.isFile() && info.size > 0;
      } catch {
        return false;
      }
    }
  });

  registry.register({
    descriptor: {
      id: "create_document",
      name: "Create document",
      description: "Create a Markdown document in JARVIS's protected artifacts folder. Requires explicit operator approval.",
      inputDescription: '{"title":"Document title"}',
      requiresApproval: true,
      permissionRequirements: ["Write a new Markdown document into the protected artifact directory after explicit approval.", "Never overwrites an existing file."]
    },
    schema: titleContentInput,
    retrySafe: false,
    async prepareForApproval(input, context) {
      return prepareArtifact(input.title, context, ai);
    },
    approvalDetail(input) {
      return `Create "${input.title}" as a Markdown document in the JARVIS artifacts folder.`;
    },
    async execute(input) {
      const args = titleContentInput.extend({ content: z.string().trim().min(1).max(12000) }).parse(input);
      return saveNote(args.title, args.content, outputDirectory);
    },
    async verify(result) {
      return await verifyArtifact(result, ".md", outputDirectory);
    }
  });

  registry.register({
    descriptor: {
      id: "file_search",
      name: "File search",
      description: "Search file names inside explicitly approved directories. Returns relative paths and file IDs only; hidden and sensitive-looking files are excluded.",
      inputDescription: '{"query":"project report","directoryId":"approved-1","maxResults":10}. Use only configured directory IDs; directoryId is optional.',
      requiresApproval: false,
      permissionRequirements: ["Read directory and file metadata only within JARVIS_APPROVED_DIRS.", "No access to unapproved directories or symbolic-link targets outside approved roots."]
    },
    schema: searchFilesInput,
    retrySafe: true,
    async execute(input) {
      return searchApprovedFiles(input, approvedDirectories);
    },
    async verify(result) {
      const parsed = fileSearchOutput.safeParse(result);
      return parsed.success && parsed.data.results.every((item) =>
        item.fileId.startsWith(`${item.directoryId}:`) && supportedFileExtensions.has(extname(item.name).toLowerCase())
      );
    }
  });

  registry.register({
    descriptor: {
      id: "file_read",
      name: "File reading",
      description: "Read a supported text document by fileId returned by File search. Always requires approval so the exact content can be reviewed before it is sent to the AI provider.",
      inputDescription: '{"fileId":"approved-1:reports/project-report.md"}; for a previous search result use "{{step-1.result.results.0.fileId}}". Do not invent file IDs.',
      requiresApproval: true,
      permissionRequirements: ["Read up to 12,000 characters from a supported text file in an approved directory.", "Explicit operator approval is required before file contents are returned to the AI provider."]
    },
    schema: readFileInput,
    retrySafe: false,
    async prepareForApproval(input) {
      const file = await readApprovedFile(input.fileId, approvedDirectories);
      return { fileId: input.fileId, content: file.content };
    },
    approvalDetail(input) {
      return `Read "${input.fileId}" and send the displayed content to the AI provider for this task.`;
    },
    async execute(input) {
      if (input.content === undefined) throw new Error("The file contents were not prepared for approval.");
      const file = await identifyApprovedFile(input.fileId, approvedDirectories);
      return {
        fileId: input.fileId,
        directoryId: file.directoryId,
        path: file.relativePath,
        name: file.name,
        content: input.content,
        characterCount: input.content.length
      };
    },
    async verify(result, input) {
      const parsed = fileReadOutput.safeParse(result);
      return parsed.success && parsed.data.fileId === input.fileId && parsed.data.content === input.content;
    }
  });

  registry.register({
    descriptor: {
      id: "task_management",
      name: "Task management",
      description: "Create, prioritize, list, or update session tasks with optional ISO deadlines. Task records cannot be deleted.",
      inputDescription: '{"action":"create","title":"Prepare the launch brief","priority":"high","dueAt":"2026-12-20T17:00:00+05:30"} | {"action":"list"} | {"action":"update","taskId":"{{step-1.result.tasks.0.id}}","priority":"urgent","status":"in_progress"}',
      requiresApproval: false,
      permissionRequirements: ["Read and modify task records scoped to the current session.", "No delete operation is available."]
    },
    schema: taskManagerInput,
    retrySafe: false,
    async execute(input, context) {
      const store = requirePersonalDataStore(personalDataStore);
      if (input.action === "list") {
        return { action: "list", tasks: (await store.listTasks(context.sessionId)).map(publicManagedTask) };
      }
      if (input.action === "create") {
        const task = await store.createTask(context.sessionId, input.title, input.description, now().toISOString(), {
          priority: input.priority,
          dueAt: input.dueAt
        });
        return { action: "create", task: publicManagedTask(task) };
      }
      const task = await store.updateTask(
        context.sessionId,
        input.taskId,
        { title: input.title, description: input.description, priority: input.priority, dueAt: input.dueAt, status: input.status },
        now().toISOString()
      );
      if (!task) throw new Error("That task was not found in the current session.");
      return { action: "update", task: publicManagedTask(task) };
    },
    async verify(result) {
      return managedTaskResult.safeParse(result).success;
    }
  });

  registry.register({
    descriptor: {
      id: "reminder_create",
      name: "Reminder creation",
      description: "Persist a reminder for the current browser session at a specific ISO 8601 time with timezone. This records a reminder; it does not send push notifications.",
      inputDescription: `{"title":"Submit the project report","remindAt":"${new Date().toISOString()}","note":"Optional details"}. Use a future ISO 8601 timestamp with timezone.`,
      requiresApproval: false,
      permissionRequirements: ["Create one persistent reminder scoped to the current session.", "No device notification permission or background push is requested."]
    },
    schema: reminderInput,
    retrySafe: false,
    async execute(input, context) {
      const at = now();
      const remindAt = new Date(input.remindAt);
      if (remindAt.getTime() <= at.getTime()) throw new Error("Reminder time must be in the future.");
      const reminder = await requirePersonalDataStore(personalDataStore).createReminder(
        context.sessionId,
        input.title,
        input.note,
        remindAt.toISOString(),
        at.toISOString()
      );
      return { reminder: publicReminder(reminder), state: "scheduled" };
    },
    async verify(result) {
      const parsed = reminderResult.safeParse(result);
      return parsed.success && Date.parse(parsed.data.reminder.remindAt) > 0;
    }
  });

  registry.register({
    descriptor: {
      id: "memory_search",
      name: "Memory and history search",
      description: "Search relevant SQLite memories and prior completed agent task conversations belonging to this session.",
      inputDescription: '{"query":"JARVIS project preferences","maxResults":5}',
      requiresApproval: false,
      permissionRequirements: ["Read only approved memories and recorded task history belonging to the current browser session."]
    },
    schema: memorySearchInput,
    retrySafe: true,
    async execute(input, context) {
      const store = requireMemoryStore(memoryStore);
      const historyStore = requireTaskHistoryStore(taskHistoryStore);
      const terms = searchTerms(input.query);
      const [matchedMemories, tasks] = await Promise.all([
        store.search(context.sessionId, input.query, input.maxResults),
        historyStore.loadAll()
      ]);
      const matchingMemories = matchedMemories.map((memory) => ({
          id: memory.id,
          content: memory.content,
          tags: memory.tags,
          kind: memory.kind,
          createdAt: memory.createdAt,
          ...(memory.sourceTaskId ? { sourceTaskId: memory.sourceTaskId } : {})
        }));
      const matchingHistory = tasks
        .filter((task) => task.sessionId === context.sessionId && task.id !== context.taskId && task.status === "completed")
        .map((task) => ({
          task,
          score: matchScore(terms, `${task.title} ${task.request} ${task.finalResponse ?? ""}`)
        }))
        .filter((entry) => entry.score > 0)
        .sort((left, right) => right.score - left.score || right.task.updatedAt.localeCompare(left.task.updatedAt))
        .slice(0, input.maxResults)
        .map(({ task }) => ({
          taskId: task.id,
          title: task.title,
          request: task.request.slice(0, 1000),
          ...(task.finalResponse ? { summary: task.finalResponse.slice(0, 1200) } : {}),
          status: task.status,
          completedAt: task.updatedAt
        }));
      return { query: input.query, memories: matchingMemories, taskHistory: matchingHistory };
    },
    async verify(result) {
      return memorySearchOutput.safeParse(result).success;
    }
  });

  registry.register({
    descriptor: {
      id: "memory_save",
      name: "Save approved memory",
      description: "Persist user-requested context in SQLite for this session. Requires explicit approval.",
      inputDescription: '{"content":"The project is called AgroRover AI and focuses on autonomous crop monitoring.","kind":"project","tags":["project","agriculture"]}',
      requiresApproval: true,
      permissionRequirements: ["Persist only the displayed content in the current session after explicit user approval.", "Credential-like secrets are not accepted."]
    },
    schema: memorySaveInput,
    retrySafe: false,
    async prepareForApproval(input) {
      const parsed = memorySaveInput.parse(input);
      assertSafeMemoryContent(parsed.content);
      return parsed;
    },
    approvalDetail() {
      return "Save this information as persistent SQLite memory for the current browser session.";
    },
    async execute(input, context) {
      const parsed = memorySaveInput.parse(input);
      assertSafeMemoryContent(parsed.content);
      const memory = await requireMemoryStore(memoryStore).save(
        context.sessionId,
        parsed.content,
        parsed.tags,
        context.taskId,
        now().toISOString(),
        parsed.kind
      );
      return {
        id: memory.id,
        content: memory.content,
        tags: memory.tags,
        kind: memory.kind,
        approved: memory.approved,
        createdAt: memory.createdAt
      };
    },
    async verify(result) {
      return memorySaveOutput.safeParse(result).success;
    }
  });

  return registry;
}

const webSearchOutput = z.object({
  query: z.string(),
  answer: z.string().min(1),
  sources: z.array(z.object({ title: z.string(), url: z.string().url() })),
  searchPerformed: z.boolean()
});

const fileSearchOutput = z.object({
  query: z.string(),
  directoriesSearched: z.array(z.string()),
  scannedFiles: z.number().int().nonnegative(),
  scanLimitReached: z.boolean(),
  results: z.array(z.object({
    fileId: z.string(),
    directoryId: z.string(),
    path: z.string(),
    name: z.string(),
    sizeBytes: z.number().nonnegative(),
    modifiedAt: z.string().datetime()
  }))
});

const publicManagedTaskSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  description: z.string().optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]),
  dueAt: z.string().datetime({ offset: true }).optional(),
  status: z.enum(["open", "in_progress", "completed"]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
});

const managedTaskResult = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), tasks: z.array(publicManagedTaskSchema) }),
  z.object({ action: z.enum(["create", "update"]), task: publicManagedTaskSchema })
]);

const publicReminderSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  note: z.string().optional(),
  remindAt: z.string().datetime(),
  createdAt: z.string().datetime()
});

const reminderResult = z.object({
  reminder: publicReminderSchema,
  state: z.literal("scheduled")
});
const memorySearchOutput = z.object({
  query: z.string(),
  memories: z.array(z.object({
    id: z.string().uuid(),
    content: z.string(),
    tags: z.array(z.string()),
    kind: memoryKindSchema,
    createdAt: z.string().datetime(),
    sourceTaskId: z.string().optional()
  }).strict()),
  taskHistory: z.array(z.object({
    taskId: z.string().uuid(),
    title: z.string(),
    request: z.string(),
    summary: z.string().optional(),
    status: z.literal("completed"),
    completedAt: z.string().datetime()
  }).strict())
}).strict();
const memorySaveOutput = z.object({
  id: z.string().uuid(),
  content: z.string(),
  tags: z.array(z.string()),
  kind: memoryKindSchema,
  approved: z.literal(true),
  createdAt: z.string().datetime()
}).strict();

const fileReadOutput = z.object({
  fileId: z.string(),
  directoryId: z.string(),
  path: z.string(),
  name: z.string(),
  content: z.string().max(MAX_FILE_CHARS),
  characterCount: z.number().int().nonnegative()
});

async function prepareArtifact(title: string, context: ToolExecutionContext, ai: AgentAI) {
  return { title, content: await ai.generateArtifactContent(context.request, context.previousResults, context.sessionId, context.provider, context.conversationHistory) };
}

function requirePersonalDataStore(store: PersonalDataStore | undefined): PersonalDataStore {
  if (!store) throw new Error("Persistent task and reminder storage is unavailable.");
  return store;
}

function requireMemoryStore(store: MemoryStore | undefined): MemoryStore {
  if (!store) throw new Error("Persistent session memory is unavailable.");
  return store;
}

function requireTaskHistoryStore(store: AgentTaskStore | undefined): AgentTaskStore {
  if (!store) throw new Error("Recorded task history is unavailable.");
  return store;
}

function searchTerms(query: string) {
  return Array.from(new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? []));
}

function matchScore(terms: string[], text: string) {
  const normalized = text.toLowerCase();
  return terms.reduce((score, term) => score + (normalized.includes(term) ? 1 : 0), 0);
}

function publicManagedTask(task: Awaited<ReturnType<PersonalDataStore["createTask"]>>) {
  return {
    id: task.id,
    title: task.title,
    ...(task.description ? { description: task.description } : {}),
    priority: task.priority,
    ...(task.dueAt ? { dueAt: task.dueAt } : {}),
    status: task.status,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt
  };
}

function publicReminder(reminder: Awaited<ReturnType<PersonalDataStore["createReminder"]>>) {
  return {
    id: reminder.id,
    title: reminder.title,
    ...(reminder.note ? { note: reminder.note } : {}),
    remindAt: reminder.remindAt,
    createdAt: reminder.createdAt
  };
}

async function verifyArtifact(result: unknown, extension: ".md" | ".pdf", outputDirectory: string) {
  const artifact = artifactOutput.safeParse(result);
  if (!artifact.success || !artifact.data.artifactId.endsWith(extension)) return false;
  try {
    const filePath = resolve(outputDirectory, artifact.data.artifactId);
    const info = await stat(filePath);
    if (!info.isFile() || info.size === 0) return false;
    if (extension === ".md") return true;
    const header = await readFile(filePath);
    return header.subarray(0, 8).toString("ascii") === "%PDF-1.4";
  } catch {
    return false;
  }
}

type ApprovedRoot = { id: string; path: string };

function verifyDesktopActionResult(result: unknown) {
  return z.object({
    succeeded: z.literal(true),
    message: z.string()
  }).passthrough().safeParse(result).success;
}

async function searchApprovedFiles(input: z.output<typeof searchFilesInput>, approvedDirectories: string[]) {
  const roots = await prepareApprovedRoots(approvedDirectories);
  const selectedRoots = input.directoryId ? roots.filter((root) => root.id === input.directoryId) : roots;
  if (input.directoryId && selectedRoots.length === 0) throw new Error("That approved directory ID is not configured.");
  const terms = input.query.toLowerCase().split(/\s+/).filter(Boolean);
  const results: Array<z.infer<typeof fileSearchOutput>["results"][number]> = [];
  let scannedFiles = 0;
  let scanLimitReached = false;

  const visit = async (directory: string, root: ApprovedRoot, depth: number): Promise<void> => {
    if (depth > 8 || results.length >= input.maxResults || scanLimitReached) return;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || isSensitiveSegment(entry.name)) continue;
      const entryPath = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_SEARCH_DIRECTORIES.has(entry.name)) continue;
        await visit(entryPath, root, depth + 1);
        if (results.length >= input.maxResults || scanLimitReached) return;
      } else {
        let isFile = entry.isFile();
        if (entry.isSymbolicLink()) {
          try {
            isFile = (await stat(entryPath)).isFile();
          } catch {
            continue;
          }
        }
        if (!isFile || !supportedFileExtensions.has(extname(entry.name).toLowerCase())) continue;
        scannedFiles += 1;
        if (scannedFiles > MAX_SCANNED_FILES) {
          scanLimitReached = true;
          return;
        }
        if (!terms.every((term) => entry.name.toLowerCase().includes(term))) continue;
        const canonicalFile = await realpath(entryPath);
        ensureInsideRoot(root.path, canonicalFile);
        const metadata = await stat(canonicalFile);
        const extension = extname(entry.name).toLowerCase();
        if (input.extension && extension !== `.${input.extension}`) continue;
        if (input.modifiedAfter && metadata.mtimeMs < Date.parse(input.modifiedAfter)) continue;
        if (input.modifiedBefore && metadata.mtimeMs > Date.parse(input.modifiedBefore)) continue;
        if (input.recentOnly && Date.now() - metadata.mtimeMs > 30 * 24 * 60 * 60 * 1000) continue;
        const relativePath = relative(root.path, canonicalFile).split(sep).join("/");
        results.push({
          fileId: `${root.id}:${relativePath}`,
          directoryId: root.id,
          path: relativePath,
          name: entry.name,
          sizeBytes: metadata.size,
          modifiedAt: metadata.mtime.toISOString()
        });
        if (results.length >= input.maxResults) return;
      }
    }
  };

  for (const root of selectedRoots) {
    await visit(root.path, root, 0);
    if (results.length >= input.maxResults || scanLimitReached) break;
  }
  return {
    query: input.query,
    directoriesSearched: selectedRoots.map((root) => root.id),
    scannedFiles: Math.min(scannedFiles, MAX_SCANNED_FILES),
    scanLimitReached,
    results
  };
}

async function prepareApprovedRoots(directories: string[]): Promise<ApprovedRoot[]> {
  if (directories.length === 0 || directories.length > 20) {
    throw new Error("Configure between one and 20 approved file directories.");
  }
  const roots: ApprovedRoot[] = [];
  for (const [index, configuredPath] of directories.entries()) {
    const resolvedPath = resolve(configuredPath);
    await mkdir(resolvedPath, { recursive: true });
    const canonicalPath = await realpath(resolvedPath);
    const metadata = await stat(canonicalPath);
    if (!metadata.isDirectory()) throw new Error(`Approved root approved-${index + 1} is not a directory.`);
    roots.push({ id: `approved-${index + 1}`, path: canonicalPath });
  }
  return roots;
}

async function identifyApprovedFile(fileId: string, approvedDirectories: string[], allowOpen = false) {
  const separatorIndex = fileId.indexOf(":");
  if (separatorIndex < 1) throw new Error("File ID is invalid. Search approved directories and use a returned file ID.");
  const directoryId = fileId.slice(0, separatorIndex);
  const relativePath = fileId.slice(separatorIndex + 1).replace(/\\/g, "/");
  const root = (await prepareApprovedRoots(approvedDirectories)).find((candidate) => candidate.id === directoryId);
  if (!root) throw new Error("File ID references a directory that is not approved.");
  const segments = relativePath.split("/");
  if (
    !relativePath ||
    relativePath.includes("\0") ||
    isAbsolute(relativePath) ||
    win32.isAbsolute(relativePath) ||
    segments.some((segment) => !segment || segment === "." || segment === ".." || isSensitiveSegment(segment))
  ) {
    throw new Error("File ID contains an invalid or restricted path.");
  }
  const requestedPath = resolve(root.path, ...segments);
  const canonicalFile = await realpath(requestedPath);
  ensureInsideRoot(root.path, canonicalFile);
  const metadata = await stat(canonicalFile);
  if (!metadata.isFile()) throw new Error("The requested file is not a regular file.");
  const extension = extname(canonicalFile).toLowerCase();
  if (allowOpen) {
    if (!supportedFileExtensions.has(extension)) throw new Error(`Files with the ${extension || "unknown"} extension cannot be opened.`);
  } else {
    if (!readableExtensions.has(extension)) throw new Error(`Files with the ${extension || "unknown"} extension cannot be read.`);
    if (metadata.size > MAX_FILE_BYTES) throw new Error("The selected file exceeds the 256 KB reading limit.");
  }
  return {
    directoryId: root.id,
    relativePath: relative(root.path, canonicalFile).split(sep).join("/"),
    name: segments[segments.length - 1],
    path: canonicalFile
  };
}

async function readApprovedFile(fileId: string, approvedDirectories: string[]) {
  const file = await identifyApprovedFile(fileId, approvedDirectories);
  const handle = await open(file.path, "r");
  let bytes: Buffer;
  try {
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let totalRead = 0;
    while (totalRead < buffer.length) {
      const { bytesRead } = await handle.read(buffer, totalRead, buffer.length - totalRead, totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    if (totalRead > MAX_FILE_BYTES) throw new Error("The selected file exceeds the 256 KB reading limit.");
    bytes = buffer.subarray(0, totalRead);
  } finally {
    await handle.close();
  }
  if (bytes.includes(0)) throw new Error("The selected file is binary and cannot be read as a text document.");
  const content = bytes.toString("utf8");
  if (content.length > MAX_FILE_CHARS) throw new Error("The selected file exceeds the 12,000 character review limit.");
  return { ...file, content };
}

function ensureInsideRoot(root: string, target: string) {
  const pathFromRoot = relative(root, target);
  if (!pathFromRoot || pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) {
    throw new Error("File path resolves outside the approved directory.");
  }
}

function isSensitiveSegment(value: string) {
  return sensitiveSegment.test(value) || /^\.env(?:\.|$)/i.test(value);
}

export function evaluateExpression(source: string) {
  if (source.length > 256) throw new Error("Expression is too long.");
  const parser = new ArithmeticParser(source);
  const result = parser.parse();
  if (!Number.isFinite(result)) throw new Error("Calculation result is outside the supported numeric range.");
  return result;
}

async function searchWikipedia(query: string, maxResults: number, fetcher: typeof fetch) {
  const url = new URL("https://en.wikipedia.org/w/api.php");
  url.searchParams.set("action", "query");
  url.searchParams.set("list", "search");
  url.searchParams.set("srsearch", query);
  url.searchParams.set("srlimit", String(maxResults));
  url.searchParams.set("format", "json");
  url.searchParams.set("utf8", "1");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetcher(url, {
      signal: controller.signal,
      headers: { "User-Agent": "JARVIS-Personal-Assistant/1.0 (Wikipedia API client)" }
    });
    if (!response.ok) throw new Error(`Wikipedia search failed with HTTP ${response.status}.`);
    const raw: unknown = await response.json();
    const parsed = wikipediaResponse.safeParse(raw);
    if (!parsed.success) throw new Error("Wikipedia returned an unexpected search response.");

    return {
      query,
      sourceUrl: "https://en.wikipedia.org/w/api.php",
      results: parsed.data.query.search.map((item) => ({
        title: item.title,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, "_"))}`,
        excerpt: item.snippet.replace(/<[^>]*>/g, "").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&")
      }))
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Wikipedia search timed out. Check the backend's network connection and try again.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

const wikipediaResponse = z.object({
  query: z.object({
    search: z.array(z.object({
      title: z.string(),
      snippet: z.string()
    }))
  })
});

const wikipediaOutput = z.object({
  sourceUrl: z.string(),
  results: z.array(z.object({
    title: z.string(),
    url: z.string().url(),
    excerpt: z.string()
  }))
});

const artifactOutput = z.object({
  artifactId: z.string(),
  fileName: z.string(),
  downloadUrl: z.string()
});

async function createPdf(title: string, content: string, outputDirectory: string) {
  const artifactId = `${randomUUID()}.pdf`;
  const fileName = `${slugify(title)}.pdf`;
  await mkdir(outputDirectory, { recursive: true });
  const bytes = await renderDocumentPdf(title, content, new Date().toISOString().slice(0, 10));
  await writeFile(resolve(outputDirectory, artifactId), bytes, { flag: "wx" });
  return { artifactId, fileName, downloadUrl: `/api/agent/artifacts/${artifactId}` };
}

async function createResearchPdf(title: string, research: WebResearchResult, outputDirectory: string, reportDate: string) {
  const artifactId = `${randomUUID()}.pdf`;
  const fileName = `${slugify(title)}.pdf`;
  await mkdir(outputDirectory, { recursive: true });
  const bytes = await renderResearchPdf(title, research, reportDate.slice(0, 10));
  await writeFile(resolve(outputDirectory, artifactId), bytes, { flag: "wx" });
  return { artifactId, fileName, downloadUrl: `/api/agent/artifacts/${artifactId}` };
}

async function saveNote(title: string, content: string, outputDirectory: string) {
  const artifactId = `${randomUUID()}.md`;
  const fileName = `${slugify(title)}.md`;
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(resolve(outputDirectory, artifactId), `# ${title}\n\n${content}\n`, { flag: "wx", encoding: "utf8" });
  return { artifactId, fileName, downloadUrl: `/api/agent/artifacts/${artifactId}` };
}

function slugify(value: string) {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  return slug || "jarvis-artifact";
}

function formatResearchPreview(research: WebResearchResult) {
  const sections = [
    "AI-GENERATED SYNTHESIS",
    research.executiveSummary,
    "",
    "RETRIEVED SOURCES AND SOURCED FINDINGS",
    ...research.sources.flatMap((source) => [
      `${source.title} — ${source.url}`,
      ...source.sourcedFacts.map((fact) => `- ${fact}`)
    ]),
    "",
    "CROSS-SOURCE COMPARISON",
    ...research.comparison.flatMap((item) => [
      item.dimension,
      ...item.observations.map((observation) =>
        `- ${research.sources.find((source) => source.id === observation.sourceId)?.title ?? observation.sourceId}: ${observation.statement}`
      )
    ]),
    "",
    "AI-GENERATED ANALYSIS",
    ...research.analysis.map((item) => `- ${item}`),
    "",
    "ESTIMATES AND ASSUMPTIONS",
    ...research.estimates.flatMap((item) => [
      `${item.label}: ${item.value}`,
      ...item.assumptions.map((assumption) => `- Assumption: ${assumption}`)
    ])
  ];
  return sections.join("\n").slice(0, 12_000);
}

class ArithmeticParser {
  private offset = 0;

  constructor(private readonly source: string) {}

  parse() {
    const value = this.parseExpression();
    this.skipWhitespace();
    if (this.offset !== this.source.length) throw new Error("Expression contains unsupported characters.");
    return value;
  }

  private parseExpression(): number {
    let value = this.parseTerm();
    while (true) {
      this.skipWhitespace();
      const operator = this.source[this.offset];
      if (operator !== "+" && operator !== "-") return value;
      this.offset += 1;
      const right = this.parseTerm();
      value = this.checked(operator === "+" ? value + right : value - right);
    }
  }

  private parseTerm(): number {
    let value = this.parsePower();
    while (true) {
      this.skipWhitespace();
      const operator = this.source[this.offset];
      if (operator !== "*" && operator !== "/") return value;
      this.offset += 1;
      const right = this.parsePower();
      if (operator === "/" && right === 0) throw new Error("Division by zero is not allowed.");
      value = this.checked(operator === "*" ? value * right : value / right);
    }
  }

  private parsePower(): number {
    const value = this.parseUnary();
    this.skipWhitespace();
    if (this.source[this.offset] !== "^") return value;
    this.offset += 1;
    return this.checked(value ** this.parsePower());
  }

  private parseUnary(): number {
    this.skipWhitespace();
    if (this.source[this.offset] === "+") {
      this.offset += 1;
      return this.parseUnary();
    }
    if (this.source[this.offset] === "-") {
      this.offset += 1;
      return -this.parseUnary();
    }
    return this.parsePrimary();
  }

  private parsePrimary(): number {
    this.skipWhitespace();
    if (this.source[this.offset] === "(") {
      this.offset += 1;
      const value = this.parseExpression();
      this.skipWhitespace();
      if (this.source[this.offset] !== ")") throw new Error("Expression has an unclosed parenthesis.");
      this.offset += 1;
      return value;
    }
    const match = this.source.slice(this.offset).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/);
    if (!match) throw new Error("Expression must contain only numbers and +, -, *, /, ^, and parentheses.");
    this.offset += match[0].length;
    return this.checked(Number(match[0]));
  }

  private checked(value: number) {
    if (!Number.isFinite(value)) throw new Error("Calculation result is outside the supported numeric range.");
    return value;
  }

  private skipWhitespace() {
    while (/\s/.test(this.source[this.offset] ?? "")) this.offset += 1;
  }
}

export function createToolContext(
  taskId: string,
  sessionId: string,
  request: string,
  previousResults: ToolExecutionContext["previousResults"]
): ToolExecutionContext {
  return { taskId, sessionId, request, previousResults };
}

export { artifactDirectory };
