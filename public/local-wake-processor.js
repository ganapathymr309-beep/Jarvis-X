class LocalWakeProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.sourceSampleRate = options.processorOptions.sampleRate || sampleRate;
    this.ratio = this.sourceSampleRate / 16000;
    this.cursor = 0;
    this.frame = new Float32Array(1280);
    this.frameIndex = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (let index = 0; index < input.length; index += 1) {
      this.cursor += 1;
      if (this.cursor < this.ratio) continue;
      this.cursor -= this.ratio;
      const sample = input[index];
      this.frame[this.frameIndex++] = sample;
      if (this.frameIndex === 1280) {
        const pcm = new Int16Array(1280);
        for (let sampleIndex = 0; sampleIndex < 1280; sampleIndex += 1) {
          pcm[sampleIndex] = Math.max(-32768, Math.min(32767, this.frame[sampleIndex] * 32768));
        }
        this.port.postMessage(pcm.buffer, [pcm.buffer]);
        this.frameIndex = 0;
      }
    }
    return true;
  }
}

registerProcessor("local-wake-processor", LocalWakeProcessor);
