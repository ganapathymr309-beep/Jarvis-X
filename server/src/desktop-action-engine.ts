import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, appendFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type DesktopAction = {
  action: "open_app" | "close_app" | "open_url" | "open_folder" | "open_contact_chat";
  applicationId?: string;
  url?: string;
  folder?: string;
  phone?: string;
  browserId?: string;
};

type ApplicationDefinition = {
  command: string;
  args?: string[];
  protocol?: string;
  appxPackage?: string;
  candidates?: string[];
  processName?: string;
  displayName?: string;
};

export const APPLICATION_IDS = [
  "spotify", "whatsapp", "chrome", "edge", "vscode", "explorer", "notepad", "paint",
  "calculator", "command_prompt", "task_manager", "terminal", "settings",
  "teams", "outlook", "word", "excel", "powerpoint", "discord", "telegram"
] as const;

const localAppData = process.env.LOCALAPPDATA ?? "";
const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";

export const APPLICATIONS: Record<(typeof APPLICATION_IDS)[number], ApplicationDefinition> = {
  spotify: { command: "explorer.exe", args: ["spotify:"], protocol: "spotify", appxPackage: "SpotifyAB.SpotifyMusic", processName: "Spotify.exe", displayName: "Spotify" },
  whatsapp: { command: "explorer.exe", args: ["whatsapp:"] },
  chrome: {
    command: "chrome.exe",
    candidates: [
      join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      join(localAppData, "Google", "Chrome", "Application", "chrome.exe")
    ],
    processName: "chrome.exe",
    displayName: "Google Chrome"
  },
  edge: {
    command: "msedge.exe",
    candidates: [join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe")],
    processName: "msedge.exe",
    displayName: "Microsoft Edge"
  },
  vscode: {
    command: "code.cmd",
    candidates: [join(localAppData, "Programs", "Microsoft VS Code", "bin", "code.cmd")],
    processName: "Code.exe",
    displayName: "Visual Studio Code"
  },
  explorer: { command: "explorer.exe", candidates: [join(systemRoot, "explorer.exe")], processName: "explorer.exe", displayName: "File Explorer" },
  notepad: { command: "notepad.exe", candidates: [join(systemRoot, "System32", "notepad.exe")], processName: "Notepad.exe", displayName: "Notepad" },
  paint: { command: "mspaint.exe", candidates: [join(systemRoot, "System32", "mspaint.exe")], processName: "mspaint.exe", displayName: "Paint" },
  calculator: { command: "calc.exe", candidates: [join(systemRoot, "System32", "calc.exe")], processName: "CalculatorApp.exe", displayName: "Calculator" },
  command_prompt: { command: "cmd.exe", candidates: [join(systemRoot, "System32", "cmd.exe")], processName: "cmd.exe", displayName: "Command Prompt" },
  task_manager: { command: "taskmgr.exe", candidates: [join(systemRoot, "System32", "taskmgr.exe")], processName: "Taskmgr.exe", displayName: "Task Manager" },
  terminal: { command: "wt.exe", candidates: [join(localAppData, "Microsoft", "WindowsApps", "wt.exe")] },
  settings: { command: "explorer.exe", args: ["ms-settings:"] },
  teams: { command: "explorer.exe", args: ["msteams:"] },
  outlook: { command: "outlook.exe" },
  word: { command: "winword.exe" },
  excel: { command: "excel.exe" },
  powerpoint: { command: "powerpnt.exe" },
  discord: { command: "explorer.exe", args: ["discord:"] },
  telegram: { command: "explorer.exe", args: ["tg:"] }
};

export function validateDesktopAction(action: DesktopAction) {
  if (action.action === "open_app") {
    return typeof action.applicationId === "string" && Object.hasOwn(APPLICATIONS, action.applicationId);
  }
  if (action.action === "close_app") {
    return typeof action.applicationId === "string" && Object.hasOwn(APPLICATIONS, action.applicationId);
  }
  if (action.action === "open_url") {
    if (typeof action.url !== "string") return false;
    if (action.browserId !== undefined && action.browserId !== "chrome" && action.browserId !== "edge") return false;
    try {
      const url = new URL(action.url);
      return url.protocol === "https:" || url.protocol === "http:";
    } catch { return false; }
  }
  if (action.action === "open_folder") return typeof action.folder === "string";
  if (action.action === "open_contact_chat") {
    return typeof action.phone === "string" && /^\+[1-9]\d{7,14}$/.test(action.phone);
  }
  return false;
}

export async function executeDesktopAction(action: DesktopAction): Promise<{ succeeded: boolean; message: string }> {
  if (!validateDesktopAction(action)) {
    return fail("The requested desktop action is not supported or was rejected.");
  }
  try {
    if (action.action === "close_app") {
      const applicationId = action.applicationId as (typeof APPLICATION_IDS)[number];
      const processName = APPLICATIONS[applicationId].processName;
      if (!processName) return fail(`${applicationName(applicationId)} cannot be closed safely.`);
      await closeProcess(processName);
      const message = `${applicationName(applicationId)} close request submitted.`;
      logAction(applicationId, "succeeded", message);
      return { succeeded: true, message };
    }
    if (action.action === "open_app") {
      const applicationId = action.applicationId as (typeof APPLICATION_IDS)[number];
      const target = APPLICATIONS[applicationId];
      if (target.protocol && !protocolRegistered(target.protocol, target.appxPackage)) {
        return fail(`${applicationName(applicationId)} is not installed or its protocol handler is unavailable.`);
      }
      const resolved = resolveExecutable(target.command, target.candidates);
      if (!resolved) return fail(`${applicationName(applicationId)} is not installed or could not be found.`);
      await launch(resolved, target.args);
      const message = `${applicationName(applicationId)} launch request submitted successfully.`;
      logAction(applicationId, "succeeded", message);
      return { succeeded: true, message };
    }
    if (action.action === "open_url") {
      const browserId = action.browserId;
      if (browserId === "chrome" || browserId === "edge") {
        const browser = APPLICATIONS[browserId];
        const resolvedBrowser = resolveExecutable(browser.command, browser.candidates);
        if (!resolvedBrowser) return fail(`${applicationName(browserId)} could not be found.`);
        await launch(resolvedBrowser, [action.url!]);
      } else {
        const resolved = resolveExecutable("explorer.exe", [join(systemRoot, "explorer.exe")]);
        if (!resolved) return fail("Windows Explorer could not be found.");
        await launch(resolved, [action.url!]);
      }
    }
    if (action.action === "open_folder") {
      const resolved = resolveExecutable("explorer.exe", [join(systemRoot, "explorer.exe")]);
      if (!resolved) return fail("Windows Explorer could not be found.");
      await launch(resolved, [action.folder!]);
    }
    if (action.action === "open_contact_chat") {
      const resolved = resolveExecutable("explorer.exe", [join(systemRoot, "explorer.exe")]);
      if (!resolved) return fail("Windows Explorer could not be found.");
      await launch(resolved, [`https://wa.me/${action.phone!.slice(1)}?text=`]);
    }
    return { succeeded: true, message: "The approved desktop action was submitted." };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The desktop action could not be submitted.";
    logAction(action.applicationId ?? action.action, "failed", message);
    return fail(message);
  }
}

export function findApplication(applicationId: string) {
    if (!Object.hasOwn(APPLICATIONS, applicationId)) return undefined;
    const target = APPLICATIONS[applicationId as (typeof APPLICATION_IDS)[number]];
    return resolveExecutable(target.command, target.candidates);
}

export function checkApplicationStatus(applicationId: string) {
    if (process.platform !== "win32" || !Object.hasOwn(APPLICATIONS, applicationId)) return false;
    const processName = APPLICATIONS[applicationId as (typeof APPLICATION_IDS)[number]].processName;
    if (!processName) return false;
    const tasklist = join(systemRoot, "System32", "tasklist.exe");
    if (!executableExists(tasklist)) return false;
    const result = spawnSync(tasklist, ["/FI", `IMAGENAME eq ${processName}`, "/NH", "/FO", "CSV"], { windowsHide: true, encoding: "utf8" });
    return result.status === 0 && !/INFO:/.test(result.stdout) && result.stdout.trim().length > 0;
}

export async function openWebsite(url: string, browserId?: "chrome" | "edge") {
    return executeDesktopAction({ action: "open_url", url, browserId });
}

export async function openFolder(folder: string) {
    return executeDesktopAction({ action: "open_folder", folder });
}

export async function closeApplication(applicationId: string) {
    if (!Object.hasOwn(APPLICATIONS, applicationId)) return fail("The requested application is not in the approved registry.");
    return executeDesktopAction({ action: "close_app", applicationId });
}

function fail(message: string) {
  logAction("desktop-action", "failed", message);
  return { succeeded: false, message };
}

function resolveExecutable(command: string, candidates: string[] = []) {
  if (process.platform !== "win32") return undefined;
  if (/[\\/]/.test(command) && executableExists(command)) return command;
  for (const candidate of candidates) {
    if (candidate && executableExists(candidate)) return candidate;
  }
  for (const directory of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const candidate = join(directory, command);
    if (executableExists(candidate)) return candidate;
    for (const extension of (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")) {
      const withExtension = candidate.toLowerCase().endsWith(extension.toLowerCase())
        ? candidate
        : `${candidate}${extension}`;
      if (executableExists(withExtension)) return withExtension;
    }
  }
  return undefined;
}

function executableExists(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function protocolRegistered(protocol: string, appxPackage?: string) {
  if (appxPackage) {
    const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    if (executableExists(powershell)) {
      const result = spawnSync(powershell, [
        "-NoProfile", "-NonInteractive", "-Command",
        `(Get-AppxPackage -Name '${appxPackage.replace(/'/g, "''")}').PackageFullName`
      ], { windowsHide: true, encoding: "utf8" });
      if (result.status === 0 && result.stdout.trim()) return true;
    }
  }
  const reg = join(systemRoot, "System32", "reg.exe");
  if (!executableExists(reg)) return true;
  const result = spawnSync(reg, ["query", `HKCU\\Software\\Classes\\${protocol}\\shell\\open\\command`, "/ve"], { windowsHide: true });
  if (result.status === 0) return true;
  const machine = spawnSync(reg, ["query", `HKCR\\${protocol}\\shell\\open\\command`, "/ve"], { windowsHide: true });
  return machine.status === 0;
}

function launch(command: string, args: string[] = []) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      shell: process.platform === "win32" && [".cmd", ".bat"].includes(`.${basename(command).split(".").pop()?.toLowerCase()}`),
      detached: true,
      windowsHide: false,
      stdio: "ignore"
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

function closeProcess(processName: string) {
  return new Promise<void>((resolve, reject) => {
    const taskkill = join(systemRoot, "System32", "taskkill.exe");
    if (!executableExists(taskkill)) {
      reject(new Error("Windows task termination is unavailable."));
      return;
    }
    const child = spawn(taskkill, ["/IM", processName, "/T"], { windowsHide: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`Close request failed (taskkill exit ${code}).`)));
  });
}

function applicationName(id: string) {
  return id === "command_prompt" ? "Command Prompt"
    : id === "task_manager" ? "Task Manager"
    : id === "vscode" ? "VS Code"
    : id === "file_explorer" || id === "explorer" ? "File Explorer"
    : id === "chrome" ? "Google Chrome"
    : id.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function logAction(applicationId: string, status: string, message: string) {
  try {
    const directory = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data");
    mkdirSync(directory, { recursive: true });
    appendFileSync(join(directory, "desktop-actions.log"), `${JSON.stringify({
      timestamp: new Date().toISOString(),
      applicationId,
      status,
      message
    })}\n`, "utf8");
  } catch {
    // Logging must not change the desktop action result.
  }
}
