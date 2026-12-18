import assert from "node:assert/strict";
import { test } from "node:test";
import { parseServerEnvironment } from "../src/config.js";

test("Ollama is the default provider with the configured local model defaults", () => {
  const environment = parseServerEnvironment({});

  assert.equal(environment.AI_PROVIDER, "ollama");
  assert.equal(environment.OLLAMA_BASE_URL, "http://localhost:11434");
  assert.equal(environment.OLLAMA_MODEL, "llama3.2:3b");
});

test("invalid AI_PROVIDER values fail with a clear configuration error", () => {
  assert.throws(
    () => parseServerEnvironment({ AI_PROVIDER: "openai" }),
    /Invalid server environment: AI_PROVIDER:/
  );
});

test("OpenRouter can be selected explicitly through AI_PROVIDER", () => {
  const environment = parseServerEnvironment({ AI_PROVIDER: "openrouter" });

  assert.equal(environment.AI_PROVIDER, "openrouter");
  assert.equal(environment.OPENROUTER_API_KEY, undefined);
});

test("voice defaults use browser recognition and manual fallback", () => {
  const environment = parseServerEnvironment({});

  assert.equal(environment.VOICE_WAKE_ENGINE, "browser");
  assert.equal(environment.VOICE_RECOGNITION_MODE, "browser");
  assert.equal(environment.VOICE_RECOGNITION_FALLBACK, "manual");
});

test("invalid voice wake engines fail clearly", () => {
  assert.throws(
    () => parseServerEnvironment({ VOICE_WAKE_ENGINE: "offline" }),
    /Invalid server environment: VOICE_WAKE_ENGINE/
  );
});
