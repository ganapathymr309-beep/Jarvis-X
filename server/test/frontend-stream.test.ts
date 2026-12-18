import assert from "node:assert/strict";
import test from "node:test";
import { readChatEventStream } from "../../src/chat-stream.js";
import { microphoneStatusFromError, microphoneStatusFromPermission } from "../../src/voice/microphone.js";

test("frontend SSE reader assembles chunks and reports progress", async () => {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"chunk":"Hello"}\n\ndata: {"chunk":" world"}\n\ndata: {"done":true}\n\n'));
      controller.close();
    }
  });
  const chunks: string[] = [];
  const reply = await readChatEventStream(body, (chunk) => chunks.push(chunk));
  assert.deepEqual(chunks, ["Hello", " world"]);
  assert.equal(reply, "Hello world");
});

test("frontend SSE reader can be cancelled", async () => {
  const controller = new AbortController();
  const body = new ReadableStream({
    pull(streamController) {
      controller.abort();
      streamController.enqueue(new TextEncoder().encode('data: {"chunk":"late"}\n\n'));
    }
  });

  test("microphone permission and capture errors map to truthful UI states", () => {
    assert.equal(microphoneStatusFromPermission("prompt"), "permission-needed");
    assert.equal(microphoneStatusFromPermission("granted"), "granted");
    assert.equal(microphoneStatusFromPermission("denied"), "denied");
    assert.equal(microphoneStatusFromError(new DOMException("blocked", "NotAllowedError")), "denied");
    assert.equal(microphoneStatusFromError(new DOMException("no device", "NotFoundError")), "unavailable");
  });
  await assert.rejects(
    readChatEventStream(body, () => undefined, controller.signal),
    (error: unknown) => error instanceof DOMException && error.name === "AbortError"
  );
});
