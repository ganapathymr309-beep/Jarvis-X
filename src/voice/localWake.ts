export type LocalWakeDetector = {
  stop: () => void;
};

export async function startLocalWakeDetector(
  websocketUrl: string,
  microphoneDeviceId: string,
  onDetected: () => void,
  onError: (error: Error) => void = () => undefined
): Promise<LocalWakeDetector> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone capture is unavailable.");
  if (!window.AudioContext) throw new Error("Offline wake audio processing is unavailable.");

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(microphoneDeviceId ? { deviceId: { exact: microphoneDeviceId } } : {}),
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  });
  const context = new AudioContext();
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  let socket: WebSocket | undefined;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    socket?.close();
    node?.disconnect();
    source?.disconnect();
    stream.getTracks().forEach((track) => track.stop());
    void context.close();
  };
  const fail = (message: string) => {
    if (stopped) return;
    stop();
    onError(new Error(message));
  };

  try {
    await context.audioWorklet.addModule("/local-wake-processor.js");
    source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, "local-wake-processor", {
      processorOptions: { sampleRate: context.sampleRate }
    });
    socket = new WebSocket(websocketUrl);
    for (const track of stream.getTracks()) {
      track.addEventListener("ended", () => fail("Microphone disconnected while voice mode was active."), { once: true });
    }

    node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(event.data);
    };
    socket.onmessage = (event) => {
      try {
        const payload = JSON.parse(String(event.data)) as { detected?: boolean };
        if (payload.detected) onDetected();
      } catch {
        // Ignore non-detection service messages.
      }
    };
    socket.onerror = () => fail("Local wake-word service connection failed.");
    socket.onclose = () => fail("Local wake-word service disconnected.");
    source.connect(node);
    node.connect(context.destination);

    return { stop };
  } catch (error) {
    stop();
    throw error;
  }
}
