import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  getApplicationRegistry,
  executeDesktopAction,
  loadCustomApplications,
  resolveApplicationIdFromName,
  saveCustomApplications,
  validateDesktopAction
} from "../src/desktop-action-engine.js";
import { parseApplicationOpenRequest } from "../src/agent/engine.js";
import { createAgentToolRegistry } from "../src/agent/tools.js";
import type { AgentAI } from "../src/agent/types.js";

test("custom application registry validates IDs and resolves voice names", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-app-registry-"));
  const registryFile = join(directory, "applications.json");
  const previous = process.env.JARVIS_APPLICATIONS_FILE;
  process.env.JARVIS_APPLICATIONS_FILE = registryFile;
  writeFileSync(registryFile, JSON.stringify([{
    id: "my_editor",
    displayName: "My Editor",
    executablePath: "C:\\Windows\\System32\\notepad.exe",
    elevated: false
  }, {
    id: "unsafe_script",
    displayName: "Unsafe Script",
    executablePath: "C:\\Windows\\System32\\command.cmd",
    elevated: false
  }]), "utf8");
  try {
    assert.equal(loadCustomApplications()[0].displayName, "My Editor");
    assert.equal(loadCustomApplications().some((entry) => entry.id === "unsafe_script"), false);
    assert.equal(resolveApplicationIdFromName("My Editor"), "my_editor");
    assert.equal(parseApplicationOpenRequest("Open My Editor")?.applicationId, "my_editor");
    assert.equal(getApplicationRegistry().some((entry) => entry.id === "my_editor"), true);
    assert.equal(validateDesktopAction({ action: "open_app", applicationId: "my_editor" }), true);
    assert.equal(validateDesktopAction({ action: "open_app", applicationId: "not_registered" }), false);
    saveCustomApplications([{
      id: "my_editor",
      displayName: "My Editor",
      executablePath: "C:\\Windows\\System32\\notepad.exe",
      elevated: true
    }]);
    const elevatedResult = await executeDesktopAction({ action: "open_app", applicationId: "my_editor" });
    assert.equal(elevatedResult.succeeded, false);
    assert.match(elevatedResult.message, /requires elevation confirmation/);
    const agentAI: AgentAI = {
      async planTask() { return { title: "Test", steps: [] }; },
      async generateTaskResponse() { return { reply: "Test", interactionId: "test" }; },
      async generateArtifactContent() { return "Test"; }
    };
    const launchTool = createAgentToolRegistry(agentAI).get("open_application");
    assert.equal(await launchTool.verify?.({ succeeded: false, message: "Launch failed." }, { applicationId: "my_editor" }), false);
    assert.equal(await launchTool.verify?.({ succeeded: true, message: "Launch submitted." }, { applicationId: "my_editor" }), true);
    saveCustomApplications([]);
    assert.equal(loadCustomApplications().length, 0);
  } finally {
    if (previous === undefined) delete process.env.JARVIS_APPLICATIONS_FILE;
    else process.env.JARVIS_APPLICATIONS_FILE = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});
