export type ChatStreamEvent = {
  chunk?: string;
  done?: boolean;
  provider?: string;
  model?: string;
  modelRouting?: { mode?: string; reason?: string; role?: string };
};

export async function readChatEventStream(
  body: ReadableStream<Uint8Array>,
  onChunk: (chunk: string) => void,
  signal?: AbortSignal,
  onComplete?: (event: ChatStreamEvent) => void
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullReply = "";
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException("Streaming cancelled.", "AbortError");
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .join("");
        if (!data) continue;
        const payload = JSON.parse(data) as ChatStreamEvent;
        if (payload.done) onComplete?.(payload);
        if (typeof payload.chunk === "string") {
          fullReply += payload.chunk;
          onChunk(payload.chunk);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  return fullReply;
}
