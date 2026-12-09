/* Workspace — звук графической программы: AudioWorklet играет PCM (48 кГц, 16 бит, стерео), который присылает сервер.
 * Небольшой запас (около 60 мс) против рывков сети; если запас вырос больше 350 мс (вкладка спала, сеть «плюнула»
 * пачкой) — догоняем, выбрасывая лишнее, чтобы звук не отставал от картинки. */
class WsPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 48000 * 2; this.L = new Float32Array(this.cap); this.R = new Float32Array(this.cap);
    this.w = 0; this.r = 0; this.n = 0; this.playing = false; this.peak = 0; this.under = 0; this.skips = 0; this.t = 0; this.got = 0;
    this.port.onmessage = (e) => {
      const d = new Int16Array(e.data);
      this.got += d.length >> 1;
      for (let i = 0; i + 1 < d.length; i += 2) {
        if (this.n >= this.cap) { this.r = (this.r + 1) % this.cap; this.n--; }
        this.L[this.w] = d[i] / 32768; this.R[this.w] = d[i + 1] / 32768;
        this.w = (this.w + 1) % this.cap; this.n++;
      }
      if (this.n > 48000 * 0.35) { const k = this.n - 4800; this.r = (this.r + k) % this.cap; this.n -= k; this.skips++; }
    };
  }
  process(inputs, outputs) {
    const o = outputs[0], len = o[0].length;
    if (!this.playing && this.n >= 2880) this.playing = true; // ждём 60 мс запаса
    if (this.playing) {
      for (let i = 0; i < len; i++) {
        if (!this.n) { this.playing = false; this.under++; break; }
        const l = this.L[this.r], rr = this.R[this.r];
        o[0][i] = l; if (o[1]) o[1][i] = rr;
        const a = Math.abs(l); if (a > this.peak) this.peak = a;
        this.r = (this.r + 1) % this.cap; this.n--;
      }
    }
    if ((this.t += len) >= 24000) { // раз в полсекунды — как дела
      this.port.postMessage({ peak: this.peak, buffered: this.n / 48, under: this.under, skips: this.skips, got: this.got });
      this.t = 0; this.peak = 0;
    }
    return true;
  }
}
registerProcessor('ws-pcm', WsPcm);
