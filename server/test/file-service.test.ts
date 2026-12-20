import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveApprovedFile, searchApprovedFiles } from "../../electron/file-service.js";

test("approved file search returns metadata and rejects files outside approved roots", async () => {
  const parent = mkdtempSync(join(tmpdir(), "jarvis-files-"));
  const approved = join(parent, "approved");
  const outside = join(parent, "outside");
  mkdirSync(approved, { recursive: true });
  mkdirSync(outside, { recursive: true });
  const allowedFile = join(approved, "report.pdf");
  const blockedFile = join(outside, "blocked.pdf");
  writeFileSync(allowedFile, "pdf");
  writeFileSync(blockedFile, "pdf");
  try {
    const response = await searchApprovedFiles({ query: "report", extension: "pdf", maxResults: 10 }, [approved]);
    const results = response.results;
    assert.equal(results.length, 1);
    assert.equal(results[0].name, "report.pdf");
    assert.equal(await resolveApprovedFile(allowedFile, [approved]), allowedFile);
    await assert.rejects(() => resolveApprovedFile(blockedFile, [approved]), /outside approved folders/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("approved file search filters folders and modification dates and supports cancellation", async () => {
  const parent = mkdtempSync(join(tmpdir(), "jarvis-files-filter-"));
  const approved = join(parent, "approved");
  const desktop = join(approved, "Desktop");
  const downloads = join(approved, "Downloads");
  mkdirSync(desktop, { recursive: true });
  mkdirSync(downloads, { recursive: true });
  const oldFile = join(desktop, "old-report.pdf");
  const recentFile = join(downloads, "recent-report.pdf");
  writeFileSync(oldFile, "pdf");
  writeFileSync(recentFile, "pdf");
  const oldDate = new Date("2020-01-01T00:00:00Z");
  const recentDate = new Date();
  utimesSync(oldFile, oldDate, oldDate);
  utimesSync(recentFile, recentDate, recentDate);
  try {
    const response = await searchApprovedFiles({
      query: "report",
      extension: "pdf",
      folderPath: downloads,
      modifiedAfter: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      maxResults: 10
    }, [approved]);
    assert.deepEqual(response.results.map((file) => file.name), ["recent-report.pdf"]);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(() =>
      searchApprovedFiles({ query: "report", folderPath: approved, maxResults: 10 }, [approved], controller.signal),
    /aborted/i);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
