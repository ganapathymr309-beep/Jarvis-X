import os from "node:os";
import { parse, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
let previousCpu = snapshotCpu();

type CpuSnapshot = { idle: number; total: number };

function snapshotCpu(): CpuSnapshot[] {
  return os.cpus().map((cpu) => {
    const idle = cpu.times.idle;
    const total = idle + cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq;
    return { idle, total };
  });
}

function cpuUsage() {
  const current = snapshotCpu();
  const values = current.map((cpu, index) => {
    const before = previousCpu[index] ?? cpu;
    const idleDelta = cpu.idle - before.idle;
    const totalDelta = cpu.total - before.total;
    return totalDelta > 0 ? Math.max(0, Math.min(100, (1 - idleDelta / totalDelta) * 100)) : 0;
  });
  previousCpu = current;
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

async function windowsDisk() {
  if (process.platform !== "win32") return null;
  try {
    const { stdout } = await execFileAsync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      "Get-CimInstance Win32_LogicalDisk -Filter \"DriveType=3\" | Select-Object DeviceID,@{N='Size';E={[uint64]$_.Size}},@{N='FreeSpace';E={[uint64]$_.FreeSpace}} | ConvertTo-Json -Compress"
    ], { windowsHide: true, timeout: 5000 });
    const parsed = JSON.parse(stdout || "null") as null | Record<string, unknown> | Array<Record<string, unknown>>;
    const disks = (Array.isArray(parsed) ? parsed : parsed ? [parsed] : []) as Array<{ DeviceID?: string; Size?: number; FreeSpace?: number }>;
    return disks.map((disk) => ({
      drive: disk.DeviceID ?? "",
      totalBytes: Number(disk.Size ?? 0),
      freeBytes: Number(disk.FreeSpace ?? 0)
    }));
  } catch {
    return null;
  }
}

async function windowsBattery() {
  if (process.platform !== "win32") return null;
  try {
    const powerStatusScript = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class JarvisPowerStatus {
 [DllImport("kernel32.dll")]
 public static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS status);
 [StructLayout(LayoutKind.Sequential)]
 public struct SYSTEM_POWER_STATUS {
  public byte ACLineStatus;
  public byte BatteryFlag;
  public byte BatteryLifePercent;
  public byte Reserved1;
  public int BatteryLifeTime;
  public int BatteryFullLifeTime;
 }
}
"@
$status = New-Object JarvisPowerStatus+SYSTEM_POWER_STATUS
$ok = [JarvisPowerStatus]::GetSystemPowerStatus([ref]$status)
if ($ok) {
 [PSCustomObject]@{ ACLineStatus=$status.ACLineStatus; BatteryFlag=$status.BatteryFlag; BatteryLifePercent=$status.BatteryLifePercent } | ConvertTo-Json -Compress
}
`;
    const { stdout } = await execFileAsync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      powerStatusScript
    ], { windowsHide: true, timeout: 5000 });
    const power = stdout.trim() ? JSON.parse(stdout) as { ACLineStatus?: number; BatteryFlag?: number; BatteryLifePercent?: number } : null;
    if (!power || power.BatteryFlag === 128 || power.BatteryLifePercent === 255) return null;
    const batteryFlag = Number(power.BatteryFlag ?? 0);
    const acStatus = Number(power.ACLineStatus ?? 255);
    return {
      percent: Number(power.BatteryLifePercent ?? 0),
      pluggedIn: acStatus === 1,
      charging: acStatus === 1 && (batteryFlag & 8) !== 0,
      statusCode: batteryFlag
    };
  } catch {
    return null;
  }
}

async function nvidiaGpu() {
  try {
    const { stdout } = await execFileAsync("nvidia-smi", [
      "--query-gpu=name,memory.used,memory.total,utilization.gpu",
      "--format=csv,noheader,nounits"
    ], { windowsHide: true, timeout: 3000 });
    const line = stdout.trim().split(/\r?\n/)[0];
    if (!line) return null;
    const [name, usedMiB, totalMiB, utilization] = line.split(",").map((part) => part.trim());
    const used = Number(usedMiB);
    const total = Number(totalMiB);
    const computePercent = Number(utilization);
    if (!name || !Number.isFinite(used) || !Number.isFinite(total) || used < 0 || total <= 0) return null;
    return {
      name,
      usedBytes: Math.round(used * 1024 * 1024),
      totalBytes: Math.round(total * 1024 * 1024),
      usagePercent: Number(((used / total) * 100).toFixed(1)),
      computePercent: Number.isFinite(computePercent) && computePercent >= 0 && computePercent <= 100
        ? computePercent
        : null
    };
  } catch {
    return null;
  }
}

export async function getSystemMetrics() {
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const disks = await windowsDisk();
  const primaryDisk = disks?.[0];
  const configuredModelDirectory = process.env.OLLAMA_MODELS?.trim();
  const defaultModelDirectory = resolve(os.homedir(), ".ollama", "models");
  const modelDirectory = configuredModelDirectory || defaultModelDirectory;
  const modelDrive = process.platform === "win32" ? parse(resolve(modelDirectory)).root.toUpperCase() : "";
  const modelDisk = disks?.find((disk) => disk.drive.toUpperCase() === modelDrive);
  const battery = await windowsBattery();
  const gpu = await nvidiaGpu();
  const interfaces = Object.entries(os.networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? []).filter((address) => !address.internal).map((address) => ({
      name,
      address: address.address,
      family: address.family
    }))
  );

  return {
    capturedAt: new Date().toISOString(),
    platform: `${process.platform} ${os.release()}`,
    hostname: os.hostname(),
    cpu: {
      usagePercent: Number(cpuUsage().toFixed(1)),
      cores: os.cpus().length,
      model: os.cpus()[0]?.model ?? "Unknown"
    },
    memory: {
      usedBytes: totalMemory - freeMemory,
      freeBytes: freeMemory,
      totalBytes: totalMemory,
      usagePercent: totalMemory > 0 ? Number((((totalMemory - freeMemory) / totalMemory) * 100).toFixed(1)) : 0
    },
    disk: primaryDisk ? {
      drive: primaryDisk.drive,
      usedBytes: primaryDisk.totalBytes - primaryDisk.freeBytes,
      freeBytes: primaryDisk.freeBytes,
      totalBytes: primaryDisk.totalBytes,
      usagePercent: primaryDisk.totalBytes > 0 ? Number(((((primaryDisk.totalBytes - primaryDisk.freeBytes) / primaryDisk.totalBytes) * 100)).toFixed(1)) : 0
    } : null,
    modelStorage: modelDisk ? {
      drive: modelDisk.drive,
      freeBytes: modelDisk.freeBytes,
      totalBytes: modelDisk.totalBytes,
      source: configuredModelDirectory ? "OLLAMA_MODELS environment variable" : "default user Ollama model directory"
    } : null,
    battery,
    gpu,
    network: interfaces,
    uptimeSeconds: Math.round(os.uptime())
  };
}
