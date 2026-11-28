// public/voice-worklet.js — runs on the audio thread: takes the microphone (any sample rate) and hands the page 40 ms frames of
// 16 kHz mono 16-bit audio + their loudness. Nothing is recorded or kept here; frames go straight to the live voice socket.
class SherzCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;           // input samples per output sample (3 for 48 kHz, 2.756 for 44.1 kHz)
    this.buf = new Float32Array(0);
    this.phase = 0;                            // where the next output sample starts inside this.buf
    this.out = new Int16Array(640);            // 40 ms at 16 kHz
    this.n = 0;
    this.sumSq = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch || !ch.length) return true;
    const joined = new Float32Array(this.buf.length + ch.length);
    joined.set(this.buf); joined.set(ch, this.buf.length);
    this.buf = joined;
    const r = this.ratio;
    while (Math.ceil(this.phase + r) + 1 <= this.buf.length) {
      const a = Math.floor(this.phase), b = Math.max(a + 1, Math.ceil(this.phase + r));
      let s = 0; for (let i = a; i < b; i++) s += this.buf[i];        // box filter: averages the samples this output sample covers (anti-aliasing)
      const v = Math.max(-1, Math.min(1, s / (b - a)));
      this.out[this.n++] = v < 0 ? v * 32768 : v * 32767;
      this.sumSq += v * v;
      this.phase += r;
      if (this.n === this.out.length) {
        this.port.postMessage({ pcm: this.out.buffer, rms: Math.sqrt(this.sumSq / this.n) }, [this.out.buffer]);
        this.out = new Int16Array(640); this.n = 0; this.sumSq = 0;
      }
    }
    const drop = Math.floor(this.phase);
    if (drop > 0) { this.buf = this.buf.slice(drop); this.phase -= drop; }
    return true;
  }
}
registerProcessor('sherz-capture', SherzCapture);
