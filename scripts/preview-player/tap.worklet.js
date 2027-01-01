// Listens to exactly what the player sends to the speakers and reports, on the audio clock, when sound starts, when it
// stops and when each generated word begins. It knows nothing about the player.
const WORD = 0.25, SOUND = 0.004;
registerProcessor("preview-tap", class extends AudioWorkletProcessor {
  constructor() { super(); this.sounding = false; this.quiet = 1e9; this.lull = 1e9; this.peak = 0; this.blocks = 0; }
  process([input]) {
    const samples = input[0];
    for (let i = 0; i < 128; i += 1) {
      const level = samples ? Math.abs(samples[i]) : 0, time = (currentFrame + i) / sampleRate;
      if (level > this.peak) this.peak = level;
      if (level > SOUND) { if (!this.sounding) this.port.postMessage({ type: "on", time }); this.sounding = true; this.quiet = 0; }
      else if (this.sounding && (this.quiet += 1) > sampleRate / 50) { this.sounding = false; this.port.postMessage({ type: "off", time: time - 0.02 }); }
      if (level > WORD) { if (this.lull > sampleRate / 40) this.port.postMessage({ type: "word", time }); this.lull = 0; }
      else this.lull += 1;
    }
    if ((this.blocks += 1) % 200 === 0) { this.port.postMessage({ type: "peak", peak: this.peak }); this.peak = 0; }
    return true;
  }
});
