/* ============================================================
   AudioManager — fully synthesized Web Audio soundscape.
   Zero audio files: ambience drones, swings, impacts,
   bonfire crackle, boss roars and stingers are all
   generated with oscillators and filtered noise.
   The context is only created after a user gesture.
   ============================================================ */

export class AudioManager {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.ambienceNodes = null;
    this.volume = 0.7;
    this._crackleTimer = null;
  }

  /** Must be called from a user gesture (Start button click). */
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(this.ctx.destination);
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master) {
      this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
    }
  }

  _noiseBuffer(duration = 1) {
    const len = Math.floor(this.ctx.sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  _env(gainNode, t0, peak, attack, decay) {
    gainNode.gain.setValueAtTime(0.0001, t0);
    gainNode.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t0 + attack);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  }

  _tone({ freq = 440, freqEnd = null, duration = 0.2, type = 'sine', volume = 0.2, delay = 0 }) {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(freqEnd, 1), t0 + duration);
    this._env(gain, t0, volume, 0.008, duration);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + duration + 0.1);
  }

  _noise({ duration = 0.2, volume = 0.15, filterFreq = 1200, filterEnd = null, type = 'bandpass', delay = 0 }) {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuffer(duration + 0.05);
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(filterFreq, t0);
    if (filterEnd) filter.frequency.exponentialRampToValueAtTime(Math.max(filterEnd, 20), t0 + duration);
    const gain = this.ctx.createGain();
    this._env(gain, t0, volume, 0.01, duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    src.start(t0);
    src.stop(t0 + duration + 0.1);
  }

  /* ---- SFX ---- */

  uiClick() {
    this._tone({ freq: 900, freqEnd: 600, duration: 0.06, type: 'triangle', volume: 0.12 });
  }

  swing(heavy = false) {
    this._noise({
      duration: heavy ? 0.34 : 0.2,
      volume: heavy ? 0.22 : 0.14,
      filterFreq: heavy ? 500 : 900,
      filterEnd: heavy ? 180 : 300,
    });
  }

  hit() {
    this._tone({ freq: 160, freqEnd: 55, duration: 0.16, type: 'sine', volume: 0.3 });
    this._noise({ duration: 0.1, volume: 0.16, filterFreq: 2400, type: 'highpass' });
  }

  heavyHit() {
    this._tone({ freq: 110, freqEnd: 38, duration: 0.28, type: 'sine', volume: 0.4 });
    this._noise({ duration: 0.18, volume: 0.2, filterFreq: 1800, type: 'highpass' });
  }

  dodge() {
    this._noise({ duration: 0.24, volume: 0.1, filterFreq: 700, filterEnd: 2400 });
  }

  playerHurt() {
    this._tone({ freq: 220, freqEnd: 90, duration: 0.22, type: 'sawtooth', volume: 0.16 });
  }

  heal() {
    this._tone({ freq: 520, duration: 0.3, type: 'sine', volume: 0.14 });
    this._tone({ freq: 660, duration: 0.34, type: 'sine', volume: 0.12, delay: 0.09 });
    this._tone({ freq: 780, duration: 0.4, type: 'sine', volume: 0.1, delay: 0.18 });
  }

  bonfire() {
    this._tone({ freq: 392, duration: 0.5, type: 'sine', volume: 0.12 });
    this._tone({ freq: 523, duration: 0.6, type: 'sine', volume: 0.1, delay: 0.12 });
  }

  enemyDie() {
    this._tone({ freq: 300, freqEnd: 60, duration: 0.5, type: 'sawtooth', volume: 0.14 });
  }

  huskWindup() {
    // Rising dissonant telegraph — the husk's ember flares
    this._tone({ freq: 140, freqEnd: 290, duration: 0.55, type: 'sawtooth', volume: 0.08 });
    this._tone({ freq: 147, freqEnd: 305, duration: 0.55, type: 'sawtooth', volume: 0.06 });
  }

  lockOn(acquire = true) {
    if (acquire) {
      this._tone({ freq: 659, duration: 0.12, type: 'sine', volume: 0.12 });
      this._tone({ freq: 880, duration: 0.16, type: 'sine', volume: 0.14, delay: 0.06 });
    } else {
      this._tone({ freq: 440, freqEnd: 280, duration: 0.12, type: 'sine', volume: 0.1 });
    }
  }

  shockwave() {
    // Deep ground-shaking sub-bass thud
    this._tone({ freq: 75, freqEnd: 24, duration: 0.55, type: 'sine', volume: 0.5 });
    this._noise({ duration: 0.45, volume: 0.25, filterFreq: 320, filterEnd: 60 });
  }

  parry() {
    // High-pitched crystal-clear metallic deflection resonance
    this._tone({ freq: 1760, freqEnd: 880, duration: 0.28, type: 'triangle', volume: 0.35 });
    this._tone({ freq: 2640, duration: 0.22, type: 'sine', volume: 0.22, delay: 0.02 });
    this._noise({ duration: 0.08, volume: 0.25, filterFreq: 4800, type: 'highpass' });
  }

  block() {
    // Heavy metallic shield clang
    this._tone({ freq: 380, freqEnd: 110, duration: 0.16, type: 'sawtooth', volume: 0.3 });
    this._noise({ duration: 0.14, volume: 0.28, filterFreq: 2200, type: 'bandpass' });
  }

  jump() {
    this._noise({ duration: 0.18, volume: 0.12, filterFreq: 800, filterEnd: 1600 });
  }

  commitPickup() {
    // Triumphant ascending harmonic chord
    [523, 659, 784, 1046].forEach((f, i) => {
      this._tone({ freq: f, duration: 0.45, type: 'triangle', volume: 0.18, delay: i * 0.08 });
    });
  }

  bladeClash() {
    this._tone({ freq: 1200, freqEnd: 700, duration: 0.08, type: 'triangle', volume: 0.18 });
    this._noise({ duration: 0.09, volume: 0.18, filterFreq: 3600, type: 'highpass' });
  }

  roar() {
    this._tone({ freq: 80, freqEnd: 42, duration: 1.1, type: 'sawtooth', volume: 0.3 });
    this._tone({ freq: 120, freqEnd: 55, duration: 1.1, type: 'square', volume: 0.12, delay: 0.05 });
    this._noise({ duration: 1.0, volume: 0.12, filterFreq: 300, filterEnd: 90 });
  }

  deathStinger() {
    this._tone({ freq: 220, freqEnd: 110, duration: 1.6, type: 'sine', volume: 0.2 });
    this._tone({ freq: 233, freqEnd: 116, duration: 1.6, type: 'sine', volume: 0.14, delay: 0.06 });
  }

  victoryStinger() {
    const notes = [261, 329, 392, 523, 659];
    notes.forEach((f, i) => {
      this._tone({ freq: f, duration: 0.5, type: 'triangle', volume: 0.14, delay: i * 0.13 });
    });
  }

  /* ---- Ambience: low dissonant drone + wind ---- */

  startAmbience() {
    if (!this.ctx || this.ambienceNodes) return;
    const t0 = this.ctx.currentTime;

    const droneGain = this.ctx.createGain();
    droneGain.gain.value = 0;
    droneGain.gain.setTargetAtTime(0.05, t0, 2.5);

    const osc1 = this.ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.value = 55;
    const osc2 = this.ctx.createOscillator();
    osc2.type = 'sawtooth';
    osc2.frequency.value = 55.7; // detuned for a slow beating pulse
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 220;

    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(droneGain);
    droneGain.connect(this.master);
    osc1.start(t0);
    osc2.start(t0);

    // Slow wind: looping filtered noise with a wandering LFO
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this._noiseBuffer(4);
    windSrc.loop = true;
    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 420;
    windFilter.Q.value = 0.6;
    const windGain = this.ctx.createGain();
    windGain.gain.value = 0.012;
    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.09;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 0.008;
    lfo.connect(lfoGain);
    lfoGain.connect(windGain.gain);

    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(this.master);
    windSrc.start(t0);
    lfo.start(t0);

    this.ambienceNodes = { osc1, osc2, windSrc, lfo, droneGain, windGain };
  }

  stopAmbience() {
    if (!this.ambienceNodes) return;
    const t0 = this.ctx.currentTime;
    const { osc1, osc2, windSrc, lfo, droneGain, windGain } = this.ambienceNodes;
    droneGain.gain.setTargetAtTime(0.0001, t0, 0.4);
    windGain.gain.setTargetAtTime(0.0001, t0, 0.4);
    setTimeout(() => {
      try {
        osc1.stop(); osc2.stop(); windSrc.stop(); lfo.stop();
      } catch (e) { /* already stopped */ }
    }, 1200);
    this.ambienceNodes = null;
  }

  dispose() {
    this.stopAmbience();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.master = null;
    }
  }
}
