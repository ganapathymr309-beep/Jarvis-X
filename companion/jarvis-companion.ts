import "dotenv/config";
import { randomUUID } from "node:crypto";
import { executeDesktopAction, validateDesktopAction, type DesktopAction } from "../server/src/desktop-action-engine.js";

type Config = {
  apiBase: string;
  deviceId: string;
  credential: string;
  deviceName: string;
};

const config: Config = {
  apiBase: (process.env.JARVIS_API_BASE || "http://127.0.0.1:3000").replace(/\/+$/, ""),
  deviceId: process.env.JARVIS_DEVICE_ID || "",
  credential: process.env.JARVIS_DEVICE_CREDENTIAL || "",
  deviceName: process.env.JARVIS_DEVICE_NAME || "Windows Companion"
};

async function pair(code: string) {
  const response = await fetch(`${config.apiBase}/api/devices/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, deviceName: config.deviceName })
  });
  const payload = await response.json() as { deviceId?: string; credential?: string; error?: { message?: string } };
  if (!response.ok || !payload.deviceId || !payload.credential) {
    throw new Error(payload.error?.message || "Pairing failed.");
  }
  console.log("Paired successfully.");
  console.log(`Set JARVIS_DEVICE_ID=${payload.deviceId}`);
  console.log(`Set JARVIS_DEVICE_CREDENTIAL=${payload.credential}`);
}

async function execute(action: DesktopAction) {
  if (!validateDesktopAction(action)) throw new Error("Unsupported desktop action.");
  return executeDesktopAction(action);
}

const command = process.argv[2];
const code = process.argv[3];
if (command === "pair") {
  if (!/^\d{6}$/.test(code || "")) {
    console.error("Usage: npm run companion:pair -- <6-digit-code>");
    process.exit(1);
  }
  pair(code).catch((error) => {
    console.error(error instanceof Error ? error.message : "Pairing failed.");
    process.exit(1);
  });
} else if (command === "action") {
  try {
    const action = JSON.parse(process.argv.slice(3).join(" ")) as DesktopAction;
    const result = await execute(action);
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Desktop action failed.");
    process.exit(1);
  }
} else {
  console.log("JARVIS Windows Companion");
  console.log("Use: npm run companion:pair -- <6-digit-code>");
  console.log("Use: npm run companion:action -- '<allowlisted JSON action>'");
}
