import { spawn } from "node:child_process";
import net from "node:net";

const host = "127.0.0.1";
const apiPort = Number(process.env.PORT || 3000);
const tsxCli = "node_modules/tsx/dist/cli.mjs";
const viteCli = "node_modules/vite/bin/vite.js";
const spawnOptions = { stdio: "inherit", env: process.env };
const api = spawn(process.execPath, [tsxCli, "watch", "server/src/index.ts"], spawnOptions);

function canConnect() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port: apiPort });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function waitForApi(timeoutMs = 60_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await canConnect()) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

let web;
const stop = () => {
  web?.kill();
  api.kill();
  process.exit();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

if (await waitForApi()) {
  web = spawn(process.execPath, [viteCli, "--host", "127.0.0.1"], spawnOptions);
  web.once("exit", (code) => {
    api.kill();
    process.exitCode = code ?? 0;
  });
} else {
  console.error(`JARVIS API did not become ready on ${host}:${apiPort} within 60 seconds.`);
  api.kill();
  process.exitCode = 1;
}
