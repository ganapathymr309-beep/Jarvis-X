import "dotenv/config";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { delimiter, dirname, extname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  executeDesktopAction,
  findApplication,
  getApplicationRegistry,
  loadCustomApplications,
  saveCustomApplications,
  validateDesktopAction,
  type CustomApplication,
  type DesktopAction
} from "../server/src/desktop-action-engine.js";
import { BrowserAutomation } from "./browser-automation.js";
import { isSupportedFileExtension, resolveApprovedFile } from "./file-service.js";
import { registerFileSearchIpc } from "./file-search-ipc.js";

type DesktopResult = { succeeded: boolean; message: string };

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const rendererUrl = process.env.ELECTRON_RENDERER_URL;
const approvedFoldersFile = resolve(app.getPath("userData"), "approved-folders.json");
const settingsFile = resolve(app.getPath("userData"), "desktop-settings.json");
const applicationRegistryFile = resolve(app.getPath("userData"), "applications.json");
const backendPort = Number(process.env.PORT || "3000");
const backendApiBase = `http://127.0.0.1:${backendPort}`;
let mainWindow: BrowserWindow | undefined;
let tray: Tray | undefined;
let backendProcess: ChildProcess | undefined;
let quitting = false;
let backgroundEnabled = true;
let microphoneStatus = "Unknown";
let cameraStatus = "Off";
let wakeStatus = "Off";
let browserAutomation: BrowserAutomation | undefined;
process.env.JARVIS_APPLICATIONS_FILE = applicationRegistryFile;
let cleanupStarted = false;
const hasSingleInstanceLock = app.requestSingleInstanceLock();

function approvedFolders() {
  const defaults = [
    app.getPath("desktop"),
    app.getPath("documents"),
    app.getPath("downloads"),
    app.getPath("pictures"),
    app.getPath("videos")
  ];
  try {
    if (!existsSync(approvedFoldersFile)) return defaults;
    const saved = JSON.parse(readFileSync(approvedFoldersFile, "utf8")) as unknown;
    if (!Array.isArray(saved)) return defaults;
    return [...new Set([...defaults, ...saved.filter((value): value is string =>
      typeof value === "string" && isAbsolute(value))])];
  } catch {
    return defaults;
  }

}

function validateApplicationRequest(request: unknown): CustomApplication {
  if (!request || typeof request !== "object") throw new Error("An application definition is required.");
  const value = JSON.parse(JSON.stringify(request)) as Record<string, unknown>;
  if (typeof value.id !== "string" || !/^[a-z0-9_-]{1,80}$/i.test(value.id)) {
    throw new Error("Application ID must contain only letters, numbers, underscores, and hyphens.");
  }
  if (typeof value.displayName !== "string" || value.displayName.trim().length === 0 ||
      value.displayName.length > 80) {
    throw new Error("A valid display name is required.");
  }
  if (typeof value.executablePath !== "string" || !isAbsolute(value.executablePath)) {
    throw new Error("A full executable path is required.");
  }
  if (extname(value.executablePath).toLowerCase() !== ".exe") {
    throw new Error("Custom applications must use a Windows .exe executable.");
  }
  const executablePath = resolve(value.executablePath);
  try {
    accessSync(executablePath, constants.X_OK);
  } catch {
    throw new Error("The selected executable is unavailable.");
  }
  if (value.args !== undefined && (!Array.isArray(value.args) ||
      value.args.some((arg) => typeof arg !== "string" || arg.length > 2048) || value.args.length > 20)) {
    throw new Error("Application arguments must be a list of strings.");
  }
  if (value.processName !== undefined &&
      (typeof value.processName !== "string" || !/^[a-zA-Z0-9._-]{1,128}$/.test(value.processName))) {
    throw new Error("A valid process name is required.");
  }
  if (value.elevated !== undefined && typeof value.elevated !== "boolean") {
    throw new Error("Elevated launch must be boolean.");
  }
  return {
    id: value.id.toLowerCase(),
    displayName: value.displayName.trim(),
    executablePath,
    args: value.args as string[] | undefined,
    processName: value.processName as string | undefined,
    elevated: value.elevated === true
  };
}

function saveApprovedFolders(folders: string[]) {
  mkdirSync(dirname(approvedFoldersFile), { recursive: true });
  writeFileSync(approvedFoldersFile, JSON.stringify(folders, null, 2), "utf8");
}

function loadDesktopSettings() {
  try {
    const settings = JSON.parse(readFileSync(settingsFile, "utf8")) as { backgroundEnabled?: unknown };
    backgroundEnabled = typeof settings.backgroundEnabled === "boolean" ? settings.backgroundEnabled : true;
  } catch {
    backgroundEnabled = true;
  }
}

function saveDesktopSettings() {
  mkdirSync(dirname(settingsFile), { recursive: true });
  writeFileSync(settingsFile, JSON.stringify({ backgroundEnabled }, null, 2), "utf8");
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 720,
    backgroundColor: "#080b10",
    show: false,
    webPreferences: {
      preload: resolve(dirname(fileURLToPath(import.meta.url)), "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedRendererUrl(url)) event.preventDefault();
  });
  mainWindow.on("close", (event) => {
    if (!quitting && backgroundEnabled) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  registerFileSearchIpc(ipcMain, {
    approvedDirectories: approvedFolders,
    isTrustedSender: isTrustedRendererEvent
  });
  mainWindow.on("closed", () => {
    mainWindow = undefined;
  });
  if (rendererUrl) {
    void mainWindow.loadURL(rendererUrl);
  } else {
    void mainWindow.loadFile(resolve(projectRoot, "dist", "index.html"));
  }
  mainWindow.once("ready-to-show", () => mainWindow?.show());
}

function showWindow() {
  if (!mainWindow) createWindow();
  mainWindow?.show();
  mainWindow?.focus();
}

function sendRendererEvent(channel: string) {
  const webContents = mainWindow?.webContents;
  if (!webContents) return;
  if (webContents.isLoading()) {
    webContents.once("did-finish-load", () => webContents.send(channel));
  } else {
    webContents.send(channel);
  }
}

function showSystemStatus() {
  showWindow();
  sendRendererEvent("desktop:show-status");
}

function createTray() {
  const icon = nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="14" fill="#0b1726"/><circle cx="32" cy="32" r="22" fill="none" stroke="#53d3ff" stroke-width="4"/><path d="M22 44V20l10 14 10-14v24" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/></svg>'
    ).toString("base64")}`
  );
  tray = new Tray(icon);
  updateTrayMenu();
  tray.setToolTip("JARVIS Desktop");
  tray.on("click", showWindow);
  tray.on("double-click", showWindow);
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open JARVIS", click: showWindow },
    { label: "Start voice listening", click: () => mainWindow?.webContents.send("desktop:start-listening") },
    { label: "Pause voice listening", click: () => mainWindow?.webContents.send("desktop:pause-listening") },
    { label: "Resume voice listening", click: () => mainWindow?.webContents.send("desktop:resume-listening") },
    { label: "Enable microphone", click: () => mainWindow?.webContents.send("desktop:enable-microphone") },
    { label: "Disable microphone", click: () => mainWindow?.webContents.send("desktop:disable-microphone") },
    { type: "separator" },
    { label: `Microphone: ${microphoneStatus}`, enabled: false },
    { label: `Camera: ${cameraStatus}`, enabled: false },
    { label: `Wake word: ${wakeStatus}`, enabled: false },
    { label: "Enable camera", click: () => mainWindow?.webContents.send("desktop:enable-camera") },
    { label: "Disable camera", click: () => mainWindow?.webContents.send("desktop:disable-camera") },
    { label: "Show system status", click: showSystemStatus },
    { type: "separator" },
    { label: "Exit JARVIS", click: () => {
      quitting = true;
      app.quit();
    } }
  ]));
}

function desktopAction(action: DesktopAction): Promise<DesktopResult> {
  if (process.platform !== "win32") {
    return Promise.resolve({ succeeded: false, message: "Desktop automation is available only on Windows." });
  }
  if (!validateDesktopAction(action, approvedFolders())) {
    return Promise.resolve({ succeeded: false, message: "The requested desktop action is not permitted." });
  }
  if (action.action === "open_app" && action.applicationId) {
    const application = getApplicationRegistry().find((entry) => entry.id === action.applicationId);
    if (!application) {
      return Promise.resolve({ succeeded: false, message: "The application is not in the approved registry." });
    }
    if (application.elevated) {
      return dialog.showMessageBox({
        type: "warning",
        buttons: ["Cancel", "Launch application"],
        defaultId: 0,
        cancelId: 0,
        message: `Allow ${application.displayName} to launch?`,
        detail: "Windows may display its standard elevation prompt."
      }).then((confirmation) => {
        if (confirmation.response !== 1) {
          return { succeeded: false, message: "Elevated application launch was not confirmed." };
        }
        const executable = findApplication(action.applicationId!);
        if (!executable) {
          return { succeeded: false, message: `${application.displayName} is not installed or could not be found.` };
        }
        const custom = loadCustomApplications().find((entry) => entry.id === application.id);
        return new Promise<DesktopResult>((resolveLaunch) => {
          const child = spawn(executable, custom?.args ?? [], {
            detached: true,
            windowsHide: false,
            stdio: "ignore"
          });
          child.once("error", (error) => resolveLaunch({ succeeded: false, message: error.message }));
          child.once("spawn", () => {
            child.unref();
            resolveLaunch({ succeeded: true, message: `${application.displayName} launch request submitted.` });
          });
        });
      });
    }
  }
  return executeDesktopAction(action, approvedFolders());
}

function isTrustedRendererUrl(url: string) {
  if (rendererUrl) {
    try {
      return new URL(url).origin === new URL(rendererUrl).origin;
    } catch {
      return false;
    }
  }
  const expected = pathToFileURL(resolve(projectRoot, "dist", "index.html")).href;
  return url === expected || url.startsWith(`${expected}#`);
}

function isTrustedRendererEvent(event: unknown) {
  if (!event || typeof event !== "object") return false;
  const candidate = event as {
    sender?: Electron.WebContents;
    senderFrame?: Electron.WebFrameMain | null;
  };
  const frame = candidate.senderFrame;
  if (!frame) return false;
  return candidate.sender === mainWindow?.webContents &&
    frame === candidate.sender?.mainFrame &&
    isTrustedRendererUrl(frame.url);
}

function browserAutomationService() {
  if (!browserAutomation) {
    const executablePath = findApplication("chrome");
    if (!executablePath) throw new Error("Google Chrome was not found.");
    browserAutomation = new BrowserAutomation(executablePath, resolve(app.getPath("userData"), "browser-profile"));
  }

  return browserAutomation;
}

function startBackend() {
  const tsxCli = resolve(projectRoot, "node_modules", "tsx", "dist", "cli.mjs");
  const serverEntry = resolve(projectRoot, "server", "src", "index.ts");
  backendProcess = spawn(process.execPath, [tsxCli, serverEntry], {
    cwd: projectRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      PORT: String(backendPort),
      JARVIS_APPROVED_DIRS: approvedFolders().join(delimiter)
    },
    stdio: "ignore",
    windowsHide: true
  });
  backendProcess.once("error", (error) => {
    console.error("JARVIS backend process failed to start.", error);
  });
  backendProcess.once("exit", (code) => {
    backendProcess = undefined;
    if (!quitting) console.error(`JARVIS backend exited unexpectedly (${code}).`);
  });
}

async function waitForBackend(timeoutMs = 60_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const ready = await new Promise<boolean>((resolveReady) => {
      const socket = net.createConnection({ host: "127.0.0.1", port: backendPort });
      socket.once("connect", () => {
        socket.destroy();
        resolveReady(true);
      });
      socket.once("error", () => resolveReady(false));
    });
    if (ready) return true;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  return false;
}

ipcMain.handle("desktop:open-app", (_event, applicationId: string) =>
  desktopAction({ action: "open_app", applicationId }));
ipcMain.handle("desktop:close-app", async (_event, applicationId: string) => {
  const application = getApplicationRegistry().find((entry) => entry.id === applicationId);
  if (!application) return { succeeded: false, message: "The application is not in the approved registry." };
  const confirmation = await dialog.showMessageBox({
    type: "warning",
    buttons: ["Cancel", "Close application"],
    defaultId: 0,
    cancelId: 0,
    message: `Close ${application.displayName}?`,
    detail: "Any unsaved work in the application may be lost."
  });
  if (confirmation.response !== 1) {
    return { succeeded: false, message: "Application close was not confirmed." };
  }
  return desktopAction({ action: "close_app", applicationId });
});
ipcMain.handle("desktop:open-url", (_event, value: { url?: string; browserId?: "chrome" | "edge" }) =>
  desktopAction({ action: "open_url", url: value?.url, browserId: value?.browserId }));
ipcMain.handle("desktop:open-folder", (_event, folder: string) =>
  desktopAction({ action: "open_folder", folder }));
ipcMain.handle("desktop:list-applications", async () => {
  const entries = getApplicationRegistry();
  return Promise.all(entries.map(async (entry) => {
    let icon: string | undefined;
    if (entry.executablePath) {
      try {
        icon = (await app.getFileIcon(entry.executablePath, { size: "normal" })).toDataURL();
      } catch {
        icon = undefined;
      }
    }
    return { ...entry, icon };
  }));
});
ipcMain.handle("desktop:select-executable", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openFile"],
    filters: [{ name: "Windows applications", extensions: ["exe"] }]
  });
  return result.canceled ? undefined : result.filePaths[0];
});
ipcMain.handle("desktop:add-application", async (_event, request: unknown) => {
  const application = validateApplicationRequest(request);
  const existing = loadCustomApplications();
  if (existing.some((entry) => entry.id === application.id) ||
      getApplicationRegistry().some((entry) => entry.id === application.id && !entry.custom)) {
    throw new Error("That application ID is already registered.");
  }
  if (application.elevated) {
    const confirmation = await dialog.showMessageBox({
      type: "warning",
      buttons: ["Cancel", "Allow elevated launch"],
      defaultId: 0,
      cancelId: 0,
      message: `Allow ${application.displayName} to launch with elevation?`,
      detail: "JARVIS will use Windows elevation prompts only when the application requires them."
    });
    if (confirmation.response !== 1) throw new Error("Elevated application launch was not confirmed.");
  }
  saveCustomApplications([...existing, application]);
  return { succeeded: true, message: `${application.displayName} was added.` };
});
ipcMain.handle("desktop:update-application", async (_event, request: unknown) => {
  const application = validateApplicationRequest(request);
  const existing = loadCustomApplications();
  const index = existing.findIndex((entry) => entry.id === application.id);
  if (index < 0) throw new Error("The custom application was not found.");
  if (application.elevated && !existing[index].elevated) {
    const confirmation = await dialog.showMessageBox({
      type: "warning",
      buttons: ["Cancel", "Allow elevated launch"],
      defaultId: 0,
      cancelId: 0,
      message: `Allow ${application.displayName} to launch with elevation?`
    });
    if (confirmation.response !== 1) throw new Error("Elevated application launch was not confirmed.");
  }
  existing[index] = application;
  saveCustomApplications(existing);
  return { succeeded: true, message: `${application.displayName} was updated.` };
});
ipcMain.handle("desktop:remove-application", (_event, applicationId: string) => {
  if (typeof applicationId !== "string") throw new Error("An application ID is required.");
  const existing = loadCustomApplications();
  const next = existing.filter((entry) => entry.id !== applicationId);
  if (next.length === existing.length) throw new Error("The custom application was not found.");
  saveCustomApplications(next);
  return { succeeded: true, message: "The custom application was removed." };
});
ipcMain.handle("desktop:test-application", async (_event, applicationId: string) => {
  if (typeof applicationId !== "string") {
    return { succeeded: false, message: "An application ID is required." };
  }
  return desktopAction({ action: "open_app", applicationId });
});
ipcMain.handle("desktop:open-file", async (_event, filePath: string) => {
  if (typeof filePath !== "string") throw new Error("A file path is required.");
  const approvedFile = await resolveApprovedFile(filePath, approvedFolders());
  if (!isSupportedFileExtension(extname(approvedFile))) {
    throw new Error("This file type is not supported for opening through JARVIS.");
  }
  if (extname(approvedFile).toLowerCase() === ".py") {
    const vscode = findApplication("vscode");
    if (vscode) {
      const child = spawn(vscode, [approvedFile], {
        detached: true,
        windowsHide: false,
        stdio: "ignore"
      });
      child.once("error", (error) => {
        console.error("VS Code file launch failed.", error);
      });
      child.unref();
      return { succeeded: true, message: "The Python file was opened in Visual Studio Code." };
    }
  }
  const error = await shell.openPath(approvedFile);
  if (error) throw new Error(error);
  return { succeeded: true, message: "The file was opened with its associated Windows application." };
});
ipcMain.handle("desktop:open-containing-folder", async (_event, filePath: string) => {
  if (typeof filePath !== "string") throw new Error("A file path is required.");
  const approvedFile = await resolveApprovedFile(filePath, approvedFolders());
  shell.showItemInFolder(approvedFile);
  return { succeeded: true, message: "The containing folder was opened." };
});
ipcMain.handle("desktop:list-approved-folders", () => approvedFolders());
ipcMain.handle("desktop:add-approved-folder", async () => {
  const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
  if (result.canceled || result.filePaths.length === 0) return approvedFolders();
  const next = [...new Set([...approvedFolders(), resolve(result.filePaths[0])])];
  saveApprovedFolders(next);
  return next;
});
ipcMain.handle("desktop:remove-approved-folder", (_event, folder: string) => {
  if (typeof folder !== "string") throw new Error("A folder path is required.");
  const defaults = new Set([
    app.getPath("desktop"),
    app.getPath("documents"),
    app.getPath("downloads"),
    app.getPath("pictures"),
    app.getPath("videos")
  ]);
  const next = approvedFolders().filter((value) => value !== folder || defaults.has(value));
  saveApprovedFolders(next);
  return next;
});
ipcMain.handle("desktop:get-startup", () => app.getLoginItemSettings().openAtLogin);
ipcMain.handle("desktop:set-startup", (_event, enabled: boolean) => {
  if (typeof enabled !== "boolean") throw new Error("Startup setting must be boolean.");
  app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args: enabled ? [app.getAppPath()] : [] });
  return app.getLoginItemSettings().openAtLogin;
});
ipcMain.handle("desktop:get-background", () => backgroundEnabled);
ipcMain.handle("desktop:set-background", (_event, enabled: boolean) => {
  if (typeof enabled !== "boolean") throw new Error("Background mode must be boolean.");
  backgroundEnabled = enabled;
  saveDesktopSettings();
  return backgroundEnabled;
});
ipcMain.handle("desktop:runtime-status", () => ({
  platform: process.platform,
  desktopRuntime: true,
  backgroundEnabled,
  startupEnabled: app.getLoginItemSettings().openAtLogin,
  trayActive: Boolean(tray)
}));
ipcMain.handle("desktop:set-microphone-status", (_event, status: string) => {
  if (typeof status !== "string" || status.length > 80) throw new Error("Invalid microphone status.");
  microphoneStatus = status;
  updateTrayMenu();
});
ipcMain.handle("desktop:set-camera-status", (_event, status: string) => {
  if (typeof status !== "string" || status.length > 80) throw new Error("Invalid camera status.");
  cameraStatus = status;
  updateTrayMenu();
});
ipcMain.handle("desktop:set-wake-status", (_event, status: string) => {
  if (typeof status !== "string" || status.length > 80) throw new Error("Invalid wake-word status.");
  wakeStatus = status;
  updateTrayMenu();
});
ipcMain.handle("desktop:show-window", () => showWindow());
ipcMain.handle("desktop:exit", () => {
  quitting = true;
  app.quit();
});
ipcMain.handle("browser:status", async () => browserAutomation?.status() ?? {
  available: Boolean(findApplication("chrome")),
  active: false
});
ipcMain.handle("browser:open", async (_event, url: string) => {
  if (typeof url !== "string") throw new Error("A URL is required.");
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Only HTTP(S) URLs are allowed.");
  return browserAutomationService().open(parsed.toString());
});
ipcMain.handle("browser:search", async (_event, query: string) => {
  if (typeof query !== "string" || query.trim().length === 0 || query.length > 300) {
    throw new Error("A valid search query is required.");
  }
  return browserAutomationService().search(query.trim());
});
ipcMain.handle("browser:read", () => browserAutomationService().readPage());
ipcMain.handle("browser:close", async () => {
  await browserAutomation?.close();
  browserAutomation = undefined;
  return { succeeded: true, message: "Browser automation session closed." };
});

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  app.whenReady().then(async () => {
  loadDesktopSettings();
  startBackend();
  const backendReady = await waitForBackend();
  if (!backendReady) console.error("JARVIS backend did not become ready within 60 seconds.");
  createWindow();
  createTray();
  app.on("activate", showWindow);
  });

  app.on("window-all-closed", () => {
    if (!backgroundEnabled) app.quit();
  });

  app.on("before-quit", () => {
    quitting = true;
  });

  app.on("will-quit", (event) => {
    if (cleanupStarted) return;
    cleanupStarted = true;
    event.preventDefault();
    void (async () => {
      try {
        await browserAutomation?.close();
      } catch (error) {
        console.error("Could not close the browser automation session.", error);
      }
      const backend = backendProcess;
      if (backend && backend.exitCode === null && backend.signalCode === null) {
        await new Promise<void>((resolveStop) => {
          const finish = () => {
            clearTimeout(timeout);
            backend.removeListener("exit", finish);
            resolveStop();
          };
          const timeout = setTimeout(finish, 5000);
          backend.once("exit", finish);
          if (!backend.kill()) finish();
        });
      }
      tray?.destroy();
      tray = undefined;
      app.exit(0);
    })();
  });
}
