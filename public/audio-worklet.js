// 011 live voice: the microphone at the device's sample rate → 16 kHz mono PCM16 frames of 1 600 samples (100 ms),
// posted to the main thread (transferred). Linear interpolation; one standalone same-origin file, as worklets need.
// 015: `processorOptions.targetRate` 24 000 (the realtime engine) gives frames of 2 400 samples, still 100 ms.
class LiveVoiceProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const target = options && options.processorOptions && options.processorOptions.targetRate === 24000 ? 24000 : 16000;
    this.step = sampleRate / target;
    this.size = target / 10;
    // Position of the next output sample in the current block; -1 < t < 0 lies between the last block and this one.
    this.t = 0;
    this.previous = 0;
    this.frame = new Int16Array(this.size);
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
        this.frame = new Int16Array(this.size);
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

// 014 assistant speech: PCM16 mono chunks at the provider's rate (24 kHz) → the context rate, linear interpolation, from
// a ring buffer of 30 s. Messages in: { type: "pcm", rate, samples: Int16Array } (transferred), { type: "end" } (no more
// for this turn), { type: "stop" } (drop everything). Out: { type: "level", value } every 50 ms while playing,
// { type: "drained" } once the buffer is empty after "end", { type: "starved" } once per underrun before "end".
class AssistantPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new Float32Array(24000 * 30);
    this.read = 0;
    this.write = 0;
    this.size = 0;
    this.rate = 24000;
    this.t = 0;
    this.ended = false;
    this.playing = false;
    this.starved = false;
    this.sum = 0;
    this.count = 0;
    this.port.onmessage = (event) => {
      const message = event.data;
      if (message.type === "pcm") {
        this.rate = message.rate;
        this.ended = false;
        this.starved = false;
        const samples = message.samples;
        for (let i = 0; i < samples.length && this.size < this.ring.length; i++) {
          this.ring[this.write] = samples[i] / 0x8000;
          this.write = (this.write + 1) % this.ring.length;
          this.size++;
        }
        this.playing = true;
      } else if (message.type === "end") {
        this.ended = true;
        if (this.size === 0 && this.playing) this.drain();
      } else if (message.type === "stop") {
        this.read = this.write = this.size = 0;
        this.t = 0;
        this.ended = false;
        this.playing = false;
      }
    };
  }

  drain() {
    this.playing = false;
    this.ended = false;
    this.t = 0;
    this.port.postMessage({ type: "level", value: 0 });
    this.port.postMessage({ type: "drained" });
  }

  process(_inputs, outputs) {
    const output = outputs[0] && outputs[0][0];
    if (!output) return true;
    const step = this.rate / sampleRate;
    for (let i = 0; i < output.length; i++) {
      if (!this.playing || this.size < 2) {
        output[i] = 0;
        continue;
      }
      const a = this.ring[this.read];
      const b = this.ring[(this.read + 1) % this.ring.length];
      const s = a + (b - a) * this.t;
      output[i] = s;
      this.sum += s * s;
      this.count++;
      this.t += step;
      while (this.t >= 1 && this.size >= 2) {
        this.t -= 1;
        this.read = (this.read + 1) % this.ring.length;
        this.size--;
      }
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(output);
    if (this.playing && this.size < 2) {
      if (this.ended) {
        this.read = this.write;
        this.size = 0;
        this.drain();
      } else if (!this.starved) {
        this.starved = true;
        this.port.postMessage({ type: "starved" });
      }
    }
    if (this.count >= sampleRate / 20) {
      this.port.postMessage({ type: "level", value: Math.min(1, Math.sqrt(this.sum / this.count) * 4) });
      this.sum = 0;
      this.count = 0;
    }
    return true;
  }
}

registerProcessor("assistant-playback", AssistantPlaybackProcessor);
