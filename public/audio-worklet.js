// 011 live voice: the microphone at the device's sample rate → 16 kHz mono PCM16 frames of 1 600 samples (100 ms),
// posted to the main thread (transferred). Linear interpolation; one standalone same-origin file, as worklets need.
class LiveVoiceProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    // Position of the next output sample in the current block; -1 < t < 0 lies between the last block and this one.
    this.t = 0;
    this.previous = 0;
    this.frame = new Int16Array(1600);
    this.filled = 0;
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    while (Math.floor(this.t) + 1 < input.length) {
      const i = Math.floor(this.t);
      const a = i < 0 ? this.previous : input[i];
      const s = a + (input[i + 1] - a) * (this.t - i);
      const clipped = Math.max(-1, Math.min(1, s));
      this.frame[this.filled++] = Math.round(clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff);
      if (this.filled === this.frame.length) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Int16Array(1600);
        this.filled = 0;
      }
      this.t += this.step;
    }
    this.t -= input.length;
    this.previous = input[input.length - 1];
    return true;
  }
}

registerProcessor("live-voice", LiveVoiceProcessor);
