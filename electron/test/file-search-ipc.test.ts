import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  registerFileSearchIpc
} from "../file-search-ipc.js";
import { FILE_SEARCH_CANCEL_CHANNEL, FILE_SEARCH_CHANNEL } from "../ipc-channels.js";
import type { FileSearchResponse } from "../file-service.js";

type Handler = (event: TestEvent, value: unknown) => unknown;
type TestEvent = { sender: { id: number; mainFrame: { url: string } }; senderFrame: { url: string } };
type FilesBridge = {
  searchFiles: (request: {
    query: string;
    extension?: string;
    maxResults?: number;
    recentOnly?: boolean;
    folderPath?: string;
    modifiedAfter?: string;
    modifiedBefore?: string;
    requestId?: string;
  }) => Promise<FileSearchResponse>;
  cancelFileSearch: (requestId: string) => Promise<boolean>;
};

function loadPreloadBridge(invoke: (channel: string, ...args: unknown[]) => Promise<unknown>) {
  const preloadPath = resolve("dist-electron", "preload-cjs", "preload.js");
  const source = readFileSync(preloadPath, "utf8");
  let exposed: Record<string, unknown> | undefined;
  const electronMock = {
    contextBridge: {
      exposeInMainWorld(name: string, value: Record<string, unknown>) {
        assert.equal(name, "jarvisDesktop");
        exposed = value;
      }
    },
    ipcRenderer: {
      invoke,
      on() {},
      removeListener() {}
    }
  };
  const nativeRequire = createRequire(preloadPath);
  const mockRequire = (moduleName: string) =>
    moduleName === "electron" ? electronMock : nativeRequire(moduleName);
  const moduleObject = { exports: {} as Record<string, unknown> };
  const runPreload = new Function("require", "module", "exports", source) as (
    require: (moduleName: string) => unknown,
    module: typeof moduleObject,
    exports: typeof moduleObject.exports
  ) => void;
  runPreload(mockRequire, moduleObject, moduleObject.exports);
  assert.ok(exposed);
  return exposed as unknown as FilesBridge;
}

function createHarness(options: {
  approvedDirectories: () => string[];
  search?: (
    request: Parameters<NonNullable<Parameters<typeof registerFileSearchIpc>[1]["search"]>>[0],
    directories: string[],
    signal: AbortSignal
  ) => Promise<FileSearchResponse>;
  trusted?: (event: unknown) => boolean;
}) {
  const handlers = new Map<string, Handler>();
  const frame = { url: "file:///jarvis/dist/index.html" };
  const event: TestEvent = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };
  registerFileSearchIpc({
    handle(channel, handler) {
      handlers.set(channel, handler as Handler);
    }
  }, {
    approvedDirectories: options.approvedDirectories,
    isTrustedSender: options.trusted ?? ((candidate) =>
      Boolean(candidate && typeof candidate === "object" &&
        "sender" in candidate &&
        candidate.sender && typeof candidate.sender === "object" &&
        "id" in candidate.sender && candidate.sender.id === 1)),
    search: options.search
  });
  const invoke = async (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`Missing IPC handler: ${channel}`);
    return await handler(event, args[0]);
  };
  const callHandler = (channel: string, candidate: TestEvent, value: unknown) => {
    const handler = handlers.get(channel);
    if (!handler) return Promise.reject(new Error(`Missing IPC handler: ${channel}`));
    return Promise.resolve(handler(candidate, value));
  };
  return {
    event,
    handlers,
    callHandler,
    bridge: loadPreloadBridge(invoke)
  };
}

test("Files preload bridge reaches approved-folder IPC search and returns real metadata", async () => {
  const parent = await mkdtemp(join(tmpdir(), "jarvis-file-ipc-"));
  const approved = join(parent, "Desktop");
  const outside = join(parent, "outside");
  await mkdir(approved);
  await mkdir(outside);
  const file = join(approved, "Project Report.pdf");
  await writeFile(file, "actual document data");

  try {
    const { bridge } = createHarness({ approvedDirectories: () => [approved] });
    const response = await bridge.searchFiles({
      query: "project",
      extension: "pdf",
      folderPath: approved,
      requestId: "contract-search-1"
    });
    assert.equal(response.cancelled, false);
    assert.equal(response.results.length, 1);
    assert.equal(response.results[0].name, "Project Report.pdf");
    assert.equal(response.results[0].path, file);
    assert.equal(response.results[0].extension, ".pdf");
    assert.equal(response.results[0].sizeBytes, 20);
    assert.equal(response.results[0].folderPath, approved);

    const noMatches = await bridge.searchFiles({
      query: "does-not-exist",
      folderPath: approved,
      requestId: "contract-search-empty"
    });
    assert.deepEqual(noMatches.results, []);
    await assert.rejects(() => bridge.searchFiles({
      query: "Project",
      folderPath: outside,
      requestId: "contract-search-outside"
    }), /outside approved folders/);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("Files IPC validates requests and surfaces scanner errors", async () => {
  const harness = createHarness({
    approvedDirectories: () => [],
    search: async () => { throw new Error("Permission denied while scanning."); }
  });
  await assert.rejects(() => harness.bridge.searchFiles({
    query: "report",
    extension: "exe",
    requestId: "invalid-extension"
  }), /file type is not supported/);
  await assert.rejects(() => harness.bridge.searchFiles({
    query: "report",
    requestId: "permission-error"
  }), /Permission denied/);
  await assert.rejects(
    () => harness.callHandler(FILE_SEARCH_CHANNEL, harness.event, { query: "", requestId: "empty" }),
    /Enter a filename/
  );

  const untrusted = { ...harness.event, sender: { ...harness.event.sender, id: 2 } };
  await assert.rejects(
    () => harness.callHandler(FILE_SEARCH_CHANNEL, untrusted, {
      query: "report", requestId: "untrusted-frame"
    }),
    /JARVIS window/
  );
  assert.equal(FILE_SEARCH_CANCEL_CHANNEL, "desktop:cancel-file-search");
});

test("Files IPC cancellation aborts the active scan and returns a cancelled response", async () => {
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const { bridge } = createHarness({
    approvedDirectories: () => [],
    search: async (_request, _directories, signal) => {
      markStarted();
      return await new Promise<FileSearchResponse>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("Search aborted.")), { once: true });
      });
    }
  });
  const search = bridge.searchFiles({ query: "report", requestId: "cancel-me" });
  await started;
  assert.equal(await bridge.cancelFileSearch("cancel-me"), true);
  assert.deepEqual(await search, {
    results: [],
    warnings: [],
    cancelled: true,
    scannedFiles: 0,
    scanLimitReached: false
  });
  assert.equal(await bridge.cancelFileSearch("cancel-me"), false);
});
