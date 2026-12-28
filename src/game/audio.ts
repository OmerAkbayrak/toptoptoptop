/**
 * Zero-dependency Web Audio synthesizer for realistic football match acoustics:
 * leather ball kicks, goalpost clangs, net swishes, whistles, slide scrapes, and stadium crowd.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private crowdGain: GainNode | null = null;
  private crowdSource: AudioBufferSourceNode | null = null;
  private muted = false;
  private initialized = false;

  public unlock() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.initialized = true;

      // Shared 2-second filtered noise buffer
      const sr = this.ctx.sampleRate;
      this.noiseBuffer = this.ctx.createBuffer(1, sr * 2, sr);
      const data = this.noiseBuffer.getChannelData(0);
      let last = 0;
      for (let i = 0; i < data.length; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.06 * white) / 1.06;
        data[i] = last * 2.4;
      }

      // Soft continuous stadium crowd bed
      this.crowdSource = this.ctx.createBufferSource();
      this.crowdSource.buffer = this.noiseBuffer;
      this.crowdSource.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 620;
      filter.Q.value = 0.85;

      this.crowdGain = this.ctx.createGain();
      this.crowdGain.gain.value = this.muted ? 0 : 0.032;

      this.crowdSource.connect(filter);
      filter.connect(this.crowdGain);
      this.crowdGain.connect(this.ctx.destination);
      this.crowdSource.start();
    } catch {
      // Ignore audio failures on restricted devices
    }
  }

  public setMuted(m: boolean) {
    this.muted = m;
    if (this.crowdGain && this.ctx) {
      this.crowdGain.gain.setTargetAtTime(m ? 0 : 0.032, this.ctx.currentTime, 0.12);
    }
  }

  public isMuted() {
    return this.muted;
  }

  public playKick(power = 0.7) {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const p = Math.min(1, Math.max(0.15, power));

    // Leather thump oscillator
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(145 + p * 75, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.11);

    gain.gain.setValueAtTime(0.38 * p, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);

    // Boot-to-leather transient slap
    if (this.noiseBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'highpass';
      bp.frequency.value = 900;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.18 * p, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      n.connect(bp);
      bp.connect(ng);
      ng.connect(this.ctx.destination);
      n.start(now);
      n.stop(now + 0.055);
    }
  }

  public playBounce(speed = 0.4) {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const p = Math.min(1, Math.max(0.06, speed));
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(98 + p * 40, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.07);
    gain.gain.setValueAtTime(0.16 * p, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  public playPostClang() {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const freqs = [392, 718, 1210];
    freqs.forEach((f, idx) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = idx === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(f, now);
      gain.gain.setValueAtTime(idx === 0 ? 0.22 : 0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.48 - idx * 0.08);
      osc.connect(gain);
      gain.connect(this.ctx!.destination);
      osc.start(now);
      osc.stop(now + 0.5);
    });
  }

  public playTackle() {
    if (this.muted || !this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const n = this.ctx.createBufferSource();
    n.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1100, now);
    filter.frequency.exponentialRampToValueAtTime(380, now + 0.22);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    n.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    n.start(now);
    n.stop(now + 0.26);
  }

  public playWhistle(kind: 'short' | 'double' | 'long' = 'short') {
    if (this.muted || !this.ctx) return;
    const blow = (offset: number, dur: number) => {
      const now = this.ctx!.currentTime + offset;
      const osc = this.ctx!.createOscillator();
      const lfo = this.ctx!.createOscillator();
      const lfoGain = this.ctx!.createGain();
      const gain = this.ctx!.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(2720, now);
      lfo.frequency.setValueAtTime(42, now);
      lfoGain.gain.value = 95;
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.02);
      gain.gain.setValueAtTime(0.11, now + dur - 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

      osc.connect(gain);
      gain.connect(this.ctx!.destination);
      lfo.start(now);
      osc.start(now);
      lfo.stop(now + dur + 0.02);
      osc.stop(now + dur + 0.02);
    };

    if (kind === 'short') blow(0, 0.22);
    else if (kind === 'long') blow(0, 0.55);
    else {
      blow(0, 0.16);
      blow(0.24, 0.42);
    }
  }

  public playGoalCheer() {
    if (this.muted || !this.ctx || !this.crowdGain) return;
    const now = this.ctx.currentTime;
    // Swell continuous crowd roar
    this.crowdGain.gain.cancelScheduledValues(now);
    this.crowdGain.gain.setValueAtTime(0.04, now);
    this.crowdGain.gain.linearRampToValueAtTime(0.28, now + 0.35);
    this.crowdGain.gain.setValueAtTime(0.24, now + 1.9);
    this.crowdGain.gain.exponentialRampToValueAtTime(0.032, now + 3.8);

    // Extra air-horn / net swish layer
    if (this.noiseBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1450;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.22, now + 0.15);
      g.gain.exponentialRampToValueAtTime(0.001, now + 1.2);
      n.connect(bp);
      bp.connect(g);
      g.connect(this.ctx.destination);
      n.start(now);
      n.stop(now + 1.3);
    }
  }

  public dispose() {
    try {
      this.crowdSource?.stop();
      this.ctx?.close();
    } catch {
      // ignore
    }
    this.ctx = null;
    this.initialized = false;
  }
}
