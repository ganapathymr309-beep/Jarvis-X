import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { test } from "node:test";
import "dotenv/config";
import { GeminiService, GeminiServiceError } from "../src/gemini-service.js";

test("Gemini answers a prompt and preserves context in a follow-up", {
  skip: process.env.GEMINI_API_KEY?.trim() ? false : "Set GEMINI_API_KEY to run live conversation tests."
}, async () => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  assert.ok(apiKey);

  const model = process.env.GEMINI_MODEL?.trim() || "gemini-4-hydrogen";
  const service = new GeminiService(apiKey, model);
  const reference = `JARVIS-${crypto.randomUUID()}`;
  const firstTurn = await service.generateReply(`Remember this reference word exactly: ${reference}. Reply briefly.`);

  assert.ok(firstTurn.reply.trim(), "Gemini should return a non-empty response.");
  assert.ok(firstTurn.interactionId, "Gemini should return a conversation interaction ID.");

  const secondTurn = await service.generateReply(
    "What exact reference word did I ask you to remember? Reply with only that word.",
    firstTurn.interactionId
  );
  assert.ok(secondTurn.reply.toLowerCase().includes(reference.toLowerCase()), "The follow-up should use prior conversation context.");
});

test("Gemini task planning returns a structured JSON plan", {
  skip: process.env.GEMINI_API_KEY?.trim() ? false : "Set GEMINI_API_KEY to run live task planning tests."
}, async () => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  assert.ok(apiKey);

  const model = process.env.GEMINI_MODEL?.trim() || "gemini-4-hydrogen";
  const service = new GeminiService(apiKey, model);
  const plan = await service.planTask("Explain artificial intelligence in two sentences.", []);

  assert.ok(plan.title.trim());
  assert.equal(Array.isArray(plan.steps), true);
});

test("Gemini Vision analyzes an uploaded screenshot image", {
  skip: process.env.GEMINI_API_KEY?.trim() ? false : "Set GEMINI_API_KEY to run live multimodal vision tests."
}, async () => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  assert.ok(apiKey);

  const model = process.env.GEMINI_MODEL?.trim() || "gemini-4-hydrogen";
  const visionModel = process.env.GEMINI_VISION_MODEL?.trim() || "gemini-4-hydrogen";
  const service = new GeminiService(apiKey, model, visionModel);
  const screenshot = createErrorScreenshotPng();
  const result = await service.analyzeImage(screenshot, "image/png", "What prominent error label is visible?");

  assert.equal(result.model, visionModel);
  assert.ok(result.analysis.trim(), "Gemini should return analysis of the uploaded image.");
  assert.match(result.analysis, /error/i, "The image contains a prominent ERROR label.");
});

test("live web research retrieves and attributes source findings", {
  skip: process.env.GEMINI_API_KEY?.trim() ? false : "Set GEMINI_API_KEY to run live search and URL Context tests."
}, async () => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  assert.ok(apiKey);

  const model = process.env.GEMINI_MODEL?.trim() || "gemini-4-hydrogen";
  const service = new GeminiService(apiKey, model);
  const result = await service.researchWeb("NASA Artemis program official overview", 3);

  assert.ok(result.sources.length > 0, "Research should include actually retrieved webpages.");
  assert.ok(result.sources.every((source) => /^https?:\/\//.test(source.url)));
  assert.ok(result.sources.some((source) => source.sourcedFacts.length > 0), "Retrieved sources should yield attributed findings.");
});

test("an invalid API key is surfaced as a provider configuration error", async () => {
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-4-hydrogen";
  const service = new GeminiService("invalid-test-api-key", model);

  await assert.rejects(
    service.generateReply("This should be rejected by Gemini."),
    (error: unknown) => error instanceof GeminiServiceError &&
      ["GEMINI_AUTH_FAILED", "GEMINI_REQUEST_REJECTED"].includes(error.code)
  );
});

test("Google Search grounding surfaces provider errors for an invalid API key", async () => {
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-4-hydrogen";
  const service = new GeminiService("invalid-test-api-key", model);

  await assert.rejects(
    service.searchWeb("JARVIS web search provider test", 3),
    (error: unknown) => error instanceof GeminiServiceError &&
      ["GEMINI_AUTH_FAILED", "GEMINI_REQUEST_REJECTED"].includes(error.code)
  );
});

test("source-grounded research surfaces provider errors for an invalid API key", async () => {
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-4-hydrogen";
  const service = new GeminiService("invalid-test-api-key", model);

  await assert.rejects(
    service.researchWeb("Agriculture AI projects", 3),
    (error: unknown) => error instanceof GeminiServiceError &&
      ["GEMINI_AUTH_FAILED", "GEMINI_REQUEST_REJECTED"].includes(error.code)
  );
});

function createErrorScreenshotPng() {
  const width = 400;
  const height = 180;
  const pixels = Buffer.alloc(width * height * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels[offset] = 12;
    pixels[offset + 1] = 20;
    pixels[offset + 2] = 32;
    pixels[offset + 3] = 255;
  }
  fillRect(pixels, width, 18, 19, 364, 142, [57, 28, 38, 255]);
  fillRect(pixels, width, 18, 19, 364, 2, [240, 85, 100, 255]);
  drawText(pixels, width, 45, 54, "ERROR", 5, [255, 238, 241, 255]);

  const scanlines = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    pixels.copy(scanlines, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", Buffer.from([0, 0, 1, 144, 0, 0, 0, 180, 8, 6, 0, 0, 0])),
    pngChunk("IDAT", deflateSync(scanlines)),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

function fillRect(pixels: Buffer, width: number, x: number, y: number, rectWidth: number, rectHeight: number, color: number[]) {
  for (let row = y; row < y + rectHeight; row += 1) {
    for (let column = x; column < x + rectWidth; column += 1) {
      const offset = (row * width + column) * 4;
      pixels.set(color, offset);
    }
  }
}

function drawText(pixels: Buffer, width: number, x: number, y: number, text: string, scale: number, color: number[]) {
  const glyphs: Record<string, string[]> = {
    E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"]
  };
  for (const [characterIndex, character] of Array.from(text).entries()) {
    const glyph = glyphs[character];
    if (!glyph) continue;
    for (let row = 0; row < glyph.length; row += 1) {
      for (let column = 0; column < glyph[row].length; column += 1) {
        if (glyph[row][column] !== "1") continue;
        fillRect(pixels, width, x + (characterIndex * 6 + column) * scale, y + row * scale, scale, scale, color);
      }
    }
  }
}

function pngChunk(type: string, data: Buffer) {
  const name = Buffer.from(type, "ascii");
  const checksumInput = Buffer.concat([name, data]);
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  name.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(checksumInput), 8 + data.length);
  return chunk;
}

function crc32(data: Buffer) {
  let checksum = 0xffffffff;
  for (const byte of data) {
    checksum ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0);
    }
  }
  return (checksum ^ 0xffffffff) >>> 0;
}
