/** Procedural WebAudio synthesizer for Stellar Conquest (zero external audio files). */

export class SpaceSound {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private mus!: GainNode;
  private noise!: AudioBuffer;
  private last: Record<string, number> = {};
  private musicTimer: ReturnType<typeof setInterval> | null = null;
  private step = 0;

  volume = 0.75;
  music = 0.45;
  muted = false;
  playing = false;

  start(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    try {
      const c = (this.ctx = new AudioContext());
      const comp = c.createDynamicsCompressor();
      this.master = c.createGain();
      this.sfx = c.createGain();
      this.mus = c.createGain();
      this.sfx.connect(this.master);
      this.mus.connect(this.master);
      this.master.connect(comp);
      comp.connect(c.destination);

      this.noise = c.createBuffer(1, c.sampleRate, c.sampleRate);
      const data = this.noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

      this.applyLevels();
      this.musicTimer = setInterval(() => this.tickAmbience(), 420);
    } catch {
      this.ctx = null;
    }
  }

  applyLevels(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, now, 0.04);
    this.mus.gain.setTargetAtTime(this.music * 0.36, now, 0.12);
  }

  private tone(
    freq: number,
    t: number,
    len: number,
    gain: number,
    type: OscillatorType = 'triangle',
    toFreq = freq,
    bus = this.sfx,
    cutoff = 0,
  ): void {
    const c = this.ctx!;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (toFreq !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, toFreq), t + len);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.015, len * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    osc.connect(g);
    if (cutoff > 0) {
      const flt = c.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.value = cutoff;
      g.connect(flt);
      flt.connect(bus);
    } else {
      g.connect(bus);
    }
    osc.start(t);
    osc.stop(t + len + 0.03);
  }

  private hiss(
    t: number,
    len: number,
    gain: number,
    f0: number,
    f1 = f0,
    type: BiquadFilterType = 'bandpass',
  ): void {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const flt = c.createBiquadFilter();
    flt.type = type;
    flt.frequency.setValueAtTime(f0, t);
    flt.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + len);
    const g = c.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    src.connect(flt);
    flt.connect(g);
    g.connect(this.sfx);
    src.start(t, Math.random());
    src.stop(t + len + 0.02);
  }

  fx(name: string): void {
    const c = this.ctx;
    if (!c || c.state !== 'running') return;
    const t = c.currentTime;
    if (t - (this.last[name] || 0) < 0.04) return;
    this.last[name] = t;

    switch (name) {
      case 'ui':
        this.tone(680, t, 0.055, 0.07, 'triangle', 820);
        break;
      case 'select':
        this.tone(520, t, 0.08, 0.09, 'sine', 780);
        this.tone(1040, t + 0.03, 0.09, 0.05, 'triangle', 1120);
        break;
      case 'launch':
        this.hiss(t, 0.24, 0.16, 480, 2200, 'bandpass');
        this.tone(220, t, 0.22, 0.16, 'sawtooth', 520, this.sfx, 1500);
        this.tone(110, t, 0.18, 0.18, 'sine', 65);
        break;
      case 'upgrade':
        [0, 4, 7, 12].forEach((s, i) =>
          this.tone(330 * 2 ** (s / 12), t + i * 0.055, 0.22, 0.1, 'triangle'),
        );
        break;
      case 'reinforce':
        this.tone(440, t, 0.14, 0.08, 'triangle', 660);
        break;
      case 'battle':
        this.hiss(t, 0.36, 0.3, 1200, 90, 'lowpass');
        this.tone(130, t, 0.3, 0.25, 'sine', 38);
        this.tone(940, t + 0.04, 0.08, 0.08, 'square', 280, this.sfx, 2000);
        break;
      case 'capture':
        [0, 7, 12, 16].forEach((s, i) =>
          this.tone(261.6 * 2 ** (s / 12), t + i * 0.07, 0.45, 0.12, 'triangle'),
        );
        break;
      case 'repel':
        this.tone(360, t, 0.16, 0.14, 'sawtooth', 170, this.sfx, 1100);
        break;
      case 'ledger':
        this.tone(1180, t, 0.07, 0.035, 'sine', 1320);
        break;
      case 'no':
        this.tone(180, t, 0.12, 0.12, 'square', 130, this.sfx, 800);
        break;
      case 'win':
        [0, 4, 7, 12, 16, 19].forEach((s, i) =>
          this.tone(261.6 * 2 ** (s / 12), t + i * 0.09, 0.9, 0.12, 'triangle'),
        );
        break;
      case 'lose':
        [0, -2, -5, -9].forEach((s, i) =>
          this.tone(240 * 2 ** (s / 12), t + i * 0.14, 0.65, 0.11, 'sawtooth', undefined, this.sfx, 700),
        );
        break;
    }
  }

  private tickAmbience(): void {
    const c = this.ctx;
    if (!c || c.state !== 'running' || !this.playing) return;
    const t = c.currentTime + 0.04;
    const s = this.step++;
    const prog = [0, -3, -5, -7][Math.floor(s / 16) % 4];
    const root = 110 * 2 ** (prog / 12);

    if (s % 16 === 0) {
      for (const semi of [0, 7, 12, 19]) {
        this.tone(root * 2 ** (semi / 12), t, 4.8, 0.055, 'triangle', root * 2 ** (semi / 12), this.mus, 720);
      }
    }
    if (s % 4 === 0 || s % 7 === 0) {
      const arp = [12, 19, 24, 26, 31, 24][(s * 3) % 6];
      const f = root * 2 ** (arp / 12);
      this.tone(f, t, 0.9, 0.035, 'sine', f, this.mus, 1400);
    }
  }

  dispose(): void {
    if (this.musicTimer) clearInterval(this.musicTimer);
  }
}
