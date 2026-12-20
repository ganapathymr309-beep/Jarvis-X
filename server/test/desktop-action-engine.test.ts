import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { validateApprovedFile, validateApprovedFolder, validateDesktopAction } from "../src/desktop-action-engine.js";

test("desktop folder validation accepts canonical paths only within approved roots", () => {
  const parent = mkdtempSync(join(tmpdir(), "jarvis-desktop-"));
  const approved = join(parent, "approved");
  const child = join(approved, "project");
  const sibling = join(parent, "other");
  mkdirSync(child, { recursive: true });
  mkdirSync(sibling, { recursive: true });
  try {
    assert.equal(validateApprovedFolder(child, [approved]), true);
    assert.equal(validateApprovedFolder(sibling, [approved]), false);
    assert.equal(validateApprovedFolder(join(approved, "..", "other"), [approved]), false);
    assert.equal(validateDesktopAction({ action: "open_folder", folder: child }, [approved]), true);
    assert.equal(validateDesktopAction({ action: "open_folder", folder: sibling }, [approved]), false);
    const file = join(child, "report.pdf");
    writeFileSync(file, "pdf");
    assert.equal(validateApprovedFile(file, [approved]), true);
    assert.equal(validateApprovedFile(join(sibling, "report.pdf"), [approved]), false);
    assert.equal(validateDesktopAction({ action: "open_file", filePath: file }, [approved]), true);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
