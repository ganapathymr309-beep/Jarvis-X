import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, appendFileSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type DesktopAction = {
  action: "open_app" | "close_app" | "open_url" | "open_folder" | "open_file" | "open_contact_chat";
  applicationId?: string;
  url?: string;
  folder?: string;
  filePath?: string;
  phone?: string;
  browserId?: string;
};

export type ApplicationDefinition = {
  command: string;
  args?: string[];
  protocol?: string;
  appxPackage?: string;
  candidates?: string[];
  processName?: string;
  displayName?: string;
  elevated?: boolean;
};

export type ApplicationRegistryEntry = {
  id: string;
  displayName: string;
  executablePath?: string;
  args?: string[];
  processName?: string;
  installed: boolean;
  custom: boolean;
  elevated: boolean;
};

export type CustomApplication = {
  id: string;
  displayName: string;
  executablePath: string;
  args?: string[];
  processName?: string;
  elevated?: boolean;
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
    command: "Code.exe",
    candidates: [
      join(localAppData, "Programs", "Microsoft VS Code", "Code.exe"),
      join(programFiles, "Microsoft VS Code", "Code.exe"),
      join(programFilesX86, "Microsoft VS Code", "Code.exe")
    ],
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

function customApplicationsFile() {
  return process.env.JARVIS_APPLICATIONS_FILE;
}

export function loadCustomApplications(): CustomApplication[] {
  const file = customApplicationsFile();
  if (!file) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is CustomApplication => {
      if (!entry || typeof entry !== "object") return false;
      const application = entry as CustomApplication;
      return typeof application.id === "string" &&
        /^[a-z0-9_-]{1,80}$/i.test(application.id) &&
        typeof application.displayName === "string" &&
        application.displayName.trim().length > 0 &&
        typeof application.executablePath === "string" &&
        isAbsolute(application.executablePath) &&
        extname(application.executablePath).toLowerCase() === ".exe" &&
        (application.processName === undefined ||
          (typeof application.processName === "string" &&
            /^[a-zA-Z0-9._-]{1,128}$/.test(application.processName)));
    }).map((entry) => ({
      ...entry,
      id: entry.id.toLowerCase(),
      displayName: entry.displayName.trim().slice(0, 80),
      executablePath: resolve(entry.executablePath),
      args: Array.isArray(entry.args)
        ? entry.args.filter((arg): arg is string => typeof arg === "string").slice(0, 20)
        : undefined,
      elevated: entry.elevated === true
    }));
  } catch {
    return [];
  }
}

export function saveCustomApplications(applications: CustomApplication[]) {
  const file = customApplicationsFile();
  if (!file) throw new Error("The application registry file is unavailable.");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(applications, null, 2), "utf8");
}

export function getApplicationRegistry(): ApplicationRegistryEntry[] {
  const builtIn = APPLICATION_IDS.map((id) => {
    const target = APPLICATIONS[id];
    return {
      id,
      displayName: target.displayName ?? applicationName(id),
      executablePath: findApplication(id),
      processName: target.processName,
      installed: Boolean(findApplication(id)),
      custom: false,
      elevated: false
    };
  });
  const custom = loadCustomApplications().map((entry) => ({
    id: entry.id,
    displayName: entry.displayName,
    executablePath: entry.executablePath,
    processName: entry.processName,
    installed: executableExists(entry.executablePath),
    custom: true,
    elevated: entry.elevated === true
  }));
  return [...builtIn, ...custom];
}

export function resolveApplicationIdFromName(name: string) {
  const normalized = name.trim().replace(/\s+/g, " ").toLowerCase();
  return getApplicationRegistry().find((entry) =>
    entry.displayName.trim().replace(/\s+/g, " ").toLowerCase() === normalized
  )?.id;
}

export function validateDesktopAction(action: DesktopAction, approvedDirectories: string[] = []) {
  if (action.action === "open_app") {
    return typeof action.applicationId === "string" &&
      getApplicationRegistry().some((entry) => entry.id === action.applicationId);
  }
  if (action.action === "close_app") {
    return typeof action.applicationId === "string" &&
      getApplicationRegistry().some((entry) => entry.id === action.applicationId);
  }
  if (action.action === "open_url") {
    if (typeof action.url !== "string") return false;
    if (action.browserId !== undefined && action.browserId !== "chrome" && action.browserId !== "edge") return false;
    try {
      const url = new URL(action.url);
      return url.protocol === "https:" || url.protocol === "http:";
    } catch { return false; }
  }
  if (action.action === "open_folder") {
    return typeof action.folder === "string" && validateApprovedFolder(action.folder, approvedDirectories);
  }
  if (action.action === "open_file") {
    return typeof action.filePath === "string" && validateApprovedFile(action.filePath, approvedDirectories);
  }
  if (action.action === "open_contact_chat") {
    return typeof action.phone === "string" && /^\+[1-9]\d{7,14}$/.test(action.phone);
  }
  return false;
}

export function validateApprovedFolder(folder: string, approvedDirectories: string[]) {
  if (!isAbsolute(folder) || approvedDirectories.length === 0) return false;
  try {
    const target = realpathSync.native(resolve(folder));
    return approvedDirectories.some((root) => {
      const canonicalRoot = realpathSync.native(resolve(root));
      const pathFromRoot = relative(canonicalRoot, target);
      return pathFromRoot === "" ||
        (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot));
    });
  } catch {
    return false;
  }

}

export function validateApprovedFile(filePath: string, approvedDirectories: string[]) {
  if (!isAbsolute(filePath) || approvedDirectories.length === 0) return false;
  try {
    const target = realpathSync.native(resolve(filePath));
    accessSync(target, constants.R_OK);
    return approvedDirectories.some((root) => {
      const canonicalRoot = realpathSync.native(resolve(root));
      const pathFromRoot = relative(canonicalRoot, target);
      return pathFromRoot !== ".." &&
        !pathFromRoot.startsWith(`..${sep}`) &&
        !isAbsolute(pathFromRoot);
    });
  } catch {
    return false;
  }
}

export async function executeDesktopAction(
  action: DesktopAction,
  approvedDirectories: string[] = []
): Promise<{ succeeded: boolean; message: string }> {
  if (!validateDesktopAction(action, approvedDirectories)) {
    return fail("The requested desktop action is not supported or was rejected.");
  }

  try {
    if (action.action === "close_app") {
      const applicationId = action.applicationId!;
      const processName = applicationDefinition(applicationId)?.processName;
      if (!processName) return fail(`${applicationName(applicationId)} cannot be closed safely.`);
      await closeProcess(processName);
      const message = `${applicationName(applicationId)} close request submitted.`;
      logAction(applicationId, "succeeded", message);
      return { succeeded: true, message };
    }
    if (action.action === "open_app") {
      const applicationId = action.applicationId!;
      const target = applicationDefinition(applicationId);
      if (!target) return fail(`${applicationName(applicationId)} is not in the approved application registry.`);
      if (target.elevated) {
        return fail(`${applicationName(applicationId)} requires elevation confirmation and cannot be launched by voice without an explicit desktop approval.`);
      }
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
    if (action.action === "open_file") {
      const filePath = action.filePath!;
      if (extname(filePath).toLowerCase() === ".py") {
        const vscode = findApplication("vscode");
        if (vscode) {
          await launch(vscode, [filePath]);
          return { succeeded: true, message: "The Python file was opened in Visual Studio Code." };
        }
      }
      const explorer = resolveExecutable("explorer.exe", [join(systemRoot, "explorer.exe")]);
      if (!explorer) return fail("Windows Explorer could not be found.");
      await launch(explorer, [filePath]);
      return { succeeded: true, message: "The file was opened with its associated Windows application." };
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
    const target = applicationDefinition(applicationId);
    return target ? resolveExecutable(target.command, target.candidates) : undefined;
}

export function checkApplicationStatus(applicationId: string) {
    if (process.platform !== "win32") return false;
    const processName = applicationDefinition(applicationId)?.processName;
    if (!processName) return false;
    const tasklist = join(systemRoot, "System32", "tasklist.exe");
    if (!executableExists(tasklist)) return false;
    const result = spawnSync(tasklist, ["/FI", `IMAGENAME eq ${processName}`, "/NH", "/FO", "CSV"], { windowsHide: true, encoding: "utf8" });
    return result.status === 0 && !/INFO:/.test(result.stdout) && result.stdout.trim().length > 0;
}

function applicationDefinition(applicationId: string): ApplicationDefinition | undefined {
  if (Object.hasOwn(APPLICATIONS, applicationId)) {
    return APPLICATIONS[applicationId as (typeof APPLICATION_IDS)[number]];
  }
  const custom = loadCustomApplications().find((entry) => entry.id === applicationId);
  if (!custom) return undefined;
  return {
    command: custom.executablePath,
    args: custom.args,
    processName: custom.processName,
    displayName: custom.displayName,
    elevated: custom.elevated
  };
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
