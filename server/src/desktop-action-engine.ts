import { spawn } from "node:child_process";

export type DesktopAction = {
  action: "open_app" | "open_url" | "open_folder" | "open_contact_chat";
  applicationId?: string;
  url?: string;
  folder?: string;
  phone?: string;
};

const APPLICATIONS: Record<string, { command: string; args?: string[] }> = {
  spotify: { command: "explorer.exe", args: ["spotify:"] },
  whatsapp: { command: "explorer.exe", args: ["whatsapp:"] },
  chrome: { command: "chrome.exe" },
  edge: { command: "msedge.exe" },
  vscode: { command: "code.cmd" },
  explorer: { command: "explorer.exe" },
  notepad: { command: "notepad.exe" },
  calculator: { command: "calc.exe" }
};

export function validateDesktopAction(action: DesktopAction) {
  if (action.action === "open_app") {
    return typeof action.applicationId === "string" && Object.hasOwn(APPLICATIONS, action.applicationId);
  }
  if (action.action === "open_url") {
    if (typeof action.url !== "string") return false;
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
    return { succeeded: false, message: "The requested desktop action is not supported or was rejected." };
  }
  try {
    if (action.action === "open_app") {
      const target = APPLICATIONS[action.applicationId!];
      await launch(target.command, target.args);
    } else if (action.action === "open_url") {
      await launch("explorer.exe", [action.url!]);
    } else if (action.action === "open_folder") {
      await launch("explorer.exe", [action.folder!]);
    } else if (action.action === "open_contact_chat") {
      await launch("explorer.exe", [`https://wa.me/${action.phone!.slice(1)}?text=`]);
    }
    return { succeeded: true, message: "The approved desktop action was submitted." };
  } catch (error) {
    return { succeeded: false, message: error instanceof Error ? error.message : "The desktop action could not be submitted." };
  }
}

function launch(command: string, args: string[] = []) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { shell: false, detached: true, windowsHide: false });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
