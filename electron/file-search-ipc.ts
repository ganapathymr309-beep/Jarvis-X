import { isSupportedFileExtension, searchApprovedFiles } from "./file-service.js";
import type { FileSearchRequest, FileSearchResponse } from "./file-service.js";
import { FILE_SEARCH_CANCEL_CHANNEL, FILE_SEARCH_CHANNEL } from "./ipc-channels.js";

type IpcFrame = { url: string };
type IpcSender = { id: number; mainFrame: IpcFrame };
type FileSearchIpcEvent = {
  sender: IpcSender;
  senderFrame: IpcFrame | null;
};
type FileSearchIpc = {
  handle: (channel: string, handler: (event: FileSearchIpcEvent, request: unknown) => unknown) => void;
};

type FileSearchIpcOptions = {
  approvedDirectories: () => string[];
  isTrustedSender: (event: unknown) => boolean;
  search?: (
    request: FileSearchRequest,
    approvedDirectories: string[],
    signal: AbortSignal
  ) => Promise<FileSearchResponse>;
};

function parseSearchRequest(value: unknown): FileSearchRequest & { requestId: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("A file search request is required.");
  }
  const request = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "query", "extension", "maxResults", "recentOnly", "folderPath",
    "modifiedAfter", "modifiedBefore", "requestId"
  ]);
  if (Object.keys(request).some((key) => !allowedKeys.has(key))) {
    throw new Error("The file search request contains unsupported fields.");
  }
  if (typeof request.requestId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(request.requestId)) {
    throw new Error("A valid file search request ID is required.");
  }
  if (typeof request.query !== "string" || request.query.length > 200) {
    throw new Error("The file search query must be 200 characters or fewer.");
  }
  if (request.extension !== undefined && typeof request.extension !== "string") {
    throw new Error("The requested file type is not supported.");
  }
  if (typeof request.extension === "string" &&
      !isSupportedFileExtension(request.extension.startsWith(".") ? request.extension : `.${request.extension}`)) {
    throw new Error("The requested file type is not supported.");
  }
  if (request.maxResults !== undefined &&
      (typeof request.maxResults !== "number" || !Number.isInteger(request.maxResults) ||
       request.maxResults < 1 || request.maxResults > 50)) {
    throw new Error("The result limit must be between 1 and 50.");
  }
  if (request.recentOnly !== undefined && typeof request.recentOnly !== "boolean") {
    throw new Error("The recent-files filter must be boolean.");
  }
  if (request.folderPath !== undefined &&
      (typeof request.folderPath !== "string" || request.folderPath.length > 2048)) {
    throw new Error("The selected folder path is invalid.");
  }
  for (const key of ["modifiedAfter", "modifiedBefore"] as const) {
    if (request[key] !== undefined &&
        (typeof request[key] !== "string" || !Number.isFinite(Date.parse(request[key] as string)))) {
      throw new Error(`The ${key} date is invalid.`);
    }
  }
  if (!request.query.trim() && !request.extension && !request.recentOnly) {
    throw new Error("Enter a filename or select a file type or recent-files filter.");
  }
  return {
    query: request.query,
    extension: typeof request.extension === "string" ? request.extension : undefined,
    maxResults: typeof request.maxResults === "number" ? request.maxResults : undefined,
    recentOnly: typeof request.recentOnly === "boolean" ? request.recentOnly : undefined,
    folderPath: typeof request.folderPath === "string" ? request.folderPath : undefined,
    modifiedAfter: typeof request.modifiedAfter === "string" ? request.modifiedAfter : undefined,
    modifiedBefore: typeof request.modifiedBefore === "string" ? request.modifiedBefore : undefined,
    requestId: request.requestId
  };
}

export function registerFileSearchIpc(ipc: FileSearchIpc, options: FileSearchIpcOptions) {
  const activeSearches = new Map<string, { senderId: number; controller: AbortController }>();
  const runSearch = options.search ?? searchApprovedFiles;

  ipc.handle(FILE_SEARCH_CHANNEL, async (event, value) => {
    if (!options.isTrustedSender(event)) throw new Error("File search is available only to the JARVIS window.");
    const request = parseSearchRequest(value);
    if (activeSearches.has(request.requestId)) throw new Error("A search with this request ID is already active.");
    const controller = new AbortController();
    activeSearches.set(request.requestId, { senderId: event.sender.id, controller });
    try {
      return await runSearch(request, options.approvedDirectories(), controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        return {
          results: [],
          warnings: [],
          cancelled: true,
          scannedFiles: 0,
          scanLimitReached: false
        } satisfies FileSearchResponse;
      }
      throw error;
    } finally {
      activeSearches.delete(request.requestId);
    }
  });

  ipc.handle(FILE_SEARCH_CANCEL_CHANNEL, (event, value) => {
    if (!options.isTrustedSender(event)) throw new Error("File search is available only to the JARVIS window.");
    if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) {
      throw new Error("A valid file search request ID is required.");
    }
    const active = activeSearches.get(value);
    if (active && active.senderId === event.sender.id) {
      active.controller.abort();
      return true;
    }
    return false;
  });
}
