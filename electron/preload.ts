import { contextBridge, ipcRenderer } from "electron";

const desktopEvents = new Set([
  "desktop:start-listening",
  "desktop:pause-listening",
  "desktop:resume-listening",
  "desktop:enable-microphone",
  "desktop:disable-microphone",
  "desktop:enable-camera",
  "desktop:disable-camera",
  "desktop:show-status"
]);
contextBridge.exposeInMainWorld("jarvisDesktop", {
  isDesktop: true,
  apiBase: `http://127.0.0.1:${process.env.PORT || "3000"}`,
  openApp: (applicationId: string) => ipcRenderer.invoke("desktop:open-app", applicationId),
  closeApp: (applicationId: string) => ipcRenderer.invoke("desktop:close-app", applicationId),
  listApplications: () => ipcRenderer.invoke("desktop:list-applications"),
  selectExecutable: () => ipcRenderer.invoke("desktop:select-executable"),
  addApplication: (request: unknown) => ipcRenderer.invoke("desktop:add-application", request),
  updateApplication: (request: unknown) => ipcRenderer.invoke("desktop:update-application", request),
  removeApplication: (applicationId: string) =>
    ipcRenderer.invoke("desktop:remove-application", applicationId),
  testApplication: (applicationId: string) =>
    ipcRenderer.invoke("desktop:test-application", applicationId),
  openUrl: (url: string, browserId?: "chrome" | "edge") =>
    ipcRenderer.invoke("desktop:open-url", { url, browserId }),
  openFolder: (folder: string) => ipcRenderer.invoke("desktop:open-folder", folder),
  searchFiles: (request: {
    query: string;
    extension?: string;
    maxResults?: number;
    recentOnly?: boolean;
    folderPath?: string;
    modifiedAfter?: string;
    modifiedBefore?: string;
    requestId?: string;
  }) => ipcRenderer.invoke("desktop:search-files", {
    ...request,
    requestId: request.requestId ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
  }),
  cancelFileSearch: (requestId: string) =>
    ipcRenderer.invoke("desktop:cancel-file-search", requestId),
  openFile: (filePath: string) => ipcRenderer.invoke("desktop:open-file", filePath),
  openContainingFolder: (filePath: string) =>
    ipcRenderer.invoke("desktop:open-containing-folder", filePath),
  listApprovedFolders: () => ipcRenderer.invoke("desktop:list-approved-folders"),
  addApprovedFolder: () => ipcRenderer.invoke("desktop:add-approved-folder"),
  removeApprovedFolder: (folder: string) => ipcRenderer.invoke("desktop:remove-approved-folder", folder),
  getStartupEnabled: () => ipcRenderer.invoke("desktop:get-startup"),
  setStartupEnabled: (enabled: boolean) => ipcRenderer.invoke("desktop:set-startup", enabled),
  getBackgroundEnabled: () => ipcRenderer.invoke("desktop:get-background"),
  setBackgroundEnabled: (enabled: boolean) => ipcRenderer.invoke("desktop:set-background", enabled),
  getRuntimeStatus: () => ipcRenderer.invoke("desktop:runtime-status"),
  setMicrophoneStatus: (status: string) => ipcRenderer.invoke("desktop:set-microphone-status", status),
  setCameraStatus: (status: string) => ipcRenderer.invoke("desktop:set-camera-status", status),
  setWakeStatus: (status: string) => ipcRenderer.invoke("desktop:set-wake-status", status),
  browserStatus: () => ipcRenderer.invoke("browser:status"),
  browserOpen: (url: string) => ipcRenderer.invoke("browser:open", url),
  browserSearch: (query: string) => ipcRenderer.invoke("browser:search", query),
  browserRead: () => ipcRenderer.invoke("browser:read"),
  browserClose: () => ipcRenderer.invoke("browser:close"),
  onDesktopEvent: (channel: string, callback: () => void) => {
    if (!desktopEvents.has(channel)) return () => undefined;
    const listener = () => callback();
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  showWindow: () => ipcRenderer.invoke("desktop:show-window"),
  exit: () => ipcRenderer.invoke("desktop:exit")
});
