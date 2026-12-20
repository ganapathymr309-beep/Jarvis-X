import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ModelManagementStore } from "../src/model-management-store.js";

test("model preferences, inventory availability, and benchmark results survive reopening SQLite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "jarvis-model-store-"));
  const databasePath = join(directory, "models.sqlite");
  const first = new ModelManagementStore(databasePath, "llama3.2:3b");
  first.savePreferences({
    defaultModel: "qwen2.5:3b",
    automaticRouting: false,
    keepAlive: "1m",
    agentModels: { assistant: "llama3.2:3b", research: "qwen2.5:3b" }
  });
  first.saveInventory([{ name: "llama3.2:3b", sizeBytes: 2_000_000_000 }, { name: "qwen2.5:3b", sizeBytes: 1_900_000_000 }]);
  first.recordBenchmark("llama3.2:3b", { passed: 6, total: 7 });
  first.close();

  try {
    const reopened = new ModelManagementStore(databasePath);
    try {
      assert.equal(reopened.getPreferences().defaultModel, "qwen2.5:3b");
      assert.equal(reopened.getPreferences().automaticRouting, false);
      const benchmarks = reopened.latestBenchmarks();
      assert.equal(benchmarks.length, 1);
      assert.equal(benchmarks[0]?.model, "llama3.2:3b");
      assert.deepEqual(benchmarks[0]?.results, { passed: 6, total: 7 });
      assert.equal(typeof benchmarks[0]?.completedAt, "string");

      reopened.saveInventory([{ name: "llama3.2:3b", sizeBytes: 2_000_000_000 }]);
      assert.deepEqual(reopened.trackedModels().filter((model) => !model.available).map((model) => model.name), ["qwen2.5:3b"]);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
