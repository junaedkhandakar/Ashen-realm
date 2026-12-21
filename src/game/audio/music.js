/* ============================================================
   music.js — adaptive synthesized score for THE LAST COMMIT
   (agent:ashen-audio). No audio files: every layer is built
   from oscillators and filtered noise, scheduled on a
   lookahead clock (setInterval only PLAYS CATCH-UP scheduling;
   the AudioContext clock does the actual timing).

   Layers, all summed into the music bus:
     drone    — detuned sub-saw foundation (always on in game)
     pad      — minor-triad saws gliding through the i–VI–III–VII
                chord loop; filter opens as combat intensity rises
     pulse    — 8th-note root/fifth plucks (enters at low intensity)
     drums    — kick + frame-drum patterns (mid intensity)
     strings  — octave tremolo saws (high intensity)
     boss     — 16th ostinato + brass stabs (boss mode)
     choir    — formant-filtered "ah" pad (boss mode)
     hp       — heartbeat + shimmer cluster (low-HP tension)

   Intensity comes from the AudioManager's combat-heat model;
   boss/phase/hp are explicit states. Everything ramps through
   setTargetAtTime so layer entries/exits are smooth.
   ============================================================ */

import { AUDIO } from './tuning.js';
import { rnd, sm, tone, noiseBurst, metalCluster, bellFM } from './synth.js';

const M = AUDIO.music;

/* D minor: i–VI–III–VII, one chord every 2 bars */
const PROG = [73.42, 58.27, 87.31, 65.41]; // D2, Bb1, F2, C2
const MIN3 = Math.pow(2, 3 / 12);
const PERF5 = Math.pow(2, 7 / 12);

/* 16th-note patterns (semitones over the chord root / step indices) */
const PULSE = [0, 0, 7, 0, 3, 0, 7, 10];        // eighths
const KICK = [0, 10];                            // half-time feel
const BOSS_KICK = [0, 6, 10];
const P2_KICK = [0, 4, 6, 10, 14];
const DRUM = [8];
const BOSS_DRUM = [4, 8, 12];
const P2_DRUM = [2, 6, 8, 12, 14];
const OST = [0, 0, 12, 0, 0, 7, 0, 10, 0, 0, 12, 0, 3, 0, 7, 0]; // boss 16ths

export class AdaptiveMusic {
  /**
   * @param {AudioContext} ctx
   * @param {AudioNode} dest — the mixer's music bus input
   * @param {import('./synth.js').NoiseCache} cache
   */
  constructor(ctx, dest, cache) {
    this.ctx = ctx;
    this.dest = dest;
    this.cache = cache;

    this._running = false;
    this._paused = false;
    this._timer = 0;
    this._stepIdx = 0;
    this._nextT = 0;

    this._intensity = 0;
    this._boss = false;
    this._phase = 1;
    this._hp = 1; // 1 = healthy; tension layer keys off hp < lowHpAt

    this._layers = null; // continuous nodes, built on start()
    this._disposed = false;
  }

  /* ---- Layer graph (continuous oscillators) ---- */

  _buildLayers() {
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const L = { oscs: [], gains: [] };

    // helper: named layer gain → dest
    const mkGain = (name, v) => {
      const g = ctx.createGain();
      g.gain.value = v;
      g.connect(this.dest);
      L.gains.push(g);
      L[name] = g;
      return g;
    };

    // ---- drone: sub foundation, always present in game
    mkGain('drone', 0.0001);
    const droneLp = ctx.createBiquadFilter();
    droneLp.type = 'lowpass';
    droneLp.frequency.value = 150;
    droneLp.connect(L.drone);
    const mkOsc = (type, freq, detune, dest) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      if (detune) o.detune.value = detune;
      o.connect(dest);
      o.start(t0);
      L.oscs.push(o);
      return o;
    };
    mkOsc('sawtooth', PROG[0] / 2, -6, droneLp);
    mkOsc('sawtooth', PROG[0] / 2, 7, droneLp);
    mkOsc('sine', PROG[0] / 2, 0, L.drone);

    // ---- pad: 4 minor-triad saws, filter opens with intensity
    mkGain('pad', 0.0001);
    const padLp = ctx.createBiquadFilter();
    padLp.type = 'lowpass';
    padLp.frequency.value = 320;
    padLp.Q.value = 0.9;
    padLp.connect(L.pad);
    L.padLp = padLp;
    L.chord = [
      mkOsc('sawtooth', PROG[0], -5, padLp),
      mkOsc('sawtooth', PROG[0] * MIN3, 4, padLp),
      mkOsc('sawtooth', PROG[0] * PERF5, -3, padLp),
      mkOsc('sawtooth', PROG[0] * 2, 6, padLp),
    ];

    // ---- strings: octave-up tremolo pair (high-intensity layer)
    mkGain('strings', 0.0001);
    const strLp = ctx.createBiquadFilter();
    strLp.type = 'lowpass';
    strLp.frequency.value = 2000;
    strLp.connect(L.strings);
    const trem = ctx.createOscillator(); // slow tremolo = nervous tension
    trem.frequency.value = 5.4;
    const tremDepth = ctx.createGain();
    tremDepth.gain.value = 0.35;
    trem.connect(tremDepth);
    trem.start(t0);
    L.oscs.push(trem);
    L.str = [
      mkOsc('sawtooth', PROG[0] * 4, -7, strLp),
      mkOsc('sawtooth', PROG[0] * 4 * PERF5, 8, strLp),
    ];
    tremDepth.connect(L.strings.gain);

    // ---- boss choir: 3 saws through vowel formants ("ah")
    mkGain('choir', 0.0001);
    const choirSrc = ctx.createGain();
    choirSrc.gain.value = 0.5;
    L.choirOscs = [PROG[0] * 2, PROG[0] * 2 * MIN3, PROG[0] * 2 * PERF5].map((f, i) =>
      mkOsc('sawtooth', f, i * 5 - 5, choirSrc)
    );
    L.choirSrc = choirSrc;
    [[330, 1.0, 8], [950, 0.6, 9], [2450, 0.28, 10]].forEach(([ff, lvl, q]) => {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = ff;
      bp.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = lvl;
      choirSrc.connect(bp);
      bp.connect(g);
      g.connect(L.choir);
    });

    // ---- low-HP tension: shimmer cluster + its own tremolo
    mkGain('hp', 0.0001);
    const hpTrem = ctx.createOscillator();
    hpTrem.frequency.value = 6.2;
    const hpTremDepth = ctx.createGain();
    hpTremDepth.gain.value = 0.5;
    hpTrem.connect(hpTremDepth);
    hpTrem.start(t0);
    L.oscs.push(hpTrem);
    [2937, 3701, 4313].forEach((f) => {
      const o = mkOsc('sine', f, rnd(-8, 8), L.hp);
      hpTremDepth.connect(o.detune); // detune wobble = uneasy shimmer
    });

    // ---- per-layer event buses (scheduled notes land here)
    mkGain('pulse', 0.0001);
    mkGain('drums', 0.0001);
    mkGain('bossNotes', 0.0001);

    this._layers = L;
  }

  _teardownLayers() {
    const L = this._layers;
    if (!L) return;
    for (const o of L.oscs) {
      try { o.stop(); } catch { /* already stopped */ }
      try { o.disconnect(); } catch { /* gone */ }
    }
    for (const g of L.gains) {
      try { g.disconnect(); } catch { /* gone */ }
    }
    this._layers = null;
  }

  /* ---- Transport ---- */

  start() {
    if (this._running || this._disposed) return;
    clearTimeout(this._teardownAt); // a restart can land before a stop's fade ends
    if (!this._layers) this._buildLayers();
    this._running = true;
    this._stepIdx = 0;
    this._nextT = this.ctx.currentTime + 0.12;
    // initial layer state (drone in, everything else gated by intensity)
    this._applyGains();
    this._timer = setInterval(() => this._schedule(), M.tickMs);
  }

  stop() {
    if (!this._running) return;
    this._running = false;
    clearInterval(this._timer);
    this._timer = 0;
    const t = this.ctx.currentTime;
    if (this._layers) {
      for (const g of this._layers.gains) {
        g.gain.cancelScheduledValues(t);
        g.gain.setTargetAtTime(0, t, 0.4);
      }
    }
    // let the fade finish before tearing the oscillators down
    this._teardownAt = setTimeout(() => {
      if (!this._running && !this._disposed) this._teardownLayers();
    }, 1400);
  }

  setPaused(p) {
    if (this._paused === !!p) return;
    this._paused = Boolean(p);
    this._applyGains();
  }

  /* ---- State inputs (AudioManager funnels game events here) ---- */

  setIntensity(v) {
    const x = Math.max(0, Math.min(1, v));
    if (Math.abs(x - this._intensity) < 0.01) return; // change-gated: no param spam
    this._intensity = x;
    this._applyGains();
  }

  setBoss(b) {
    const x = Boolean(b);
    if (x === this._boss) return;
    this._boss = x;
    if (x) this._phase = 1; // re-entering a fight starts at phase 1
    this._applyGains();
  }

  setPhase(p) {
    const x = p >= 2 ? 2 : 1;
    if (x === this._phase) return;
    this._phase = x;
    this._applyGains();
  }

  /** hp ratio 0..1 — the tension layer wakes under lowHpAt. */
  setHp(r) {
    const x = Math.max(0, Math.min(1, r ?? 1));
    if (Math.abs(x - this._hp) < 0.01) return;
    this._hp = x;
    this._applyGains();
  }

  /* ---- Gain automation: state → layer levels ---- */

  _applyGains() {
    const L = this._layers;
    if (!L) return;
    const t = this.ctx.currentTime;
    const idle = this._paused || !this._running || this._disposed;
    const I = this._intensity;
    const ramp = (g, v) => {
      g.gain.cancelScheduledValues(t);
      g.gain.setTargetAtTime(idle ? 0.0001 : Math.max(0.0001, v), t, idle ? M.rampFast : M.rampSlow);
    };
    ramp(L.drone, 0.5);
    ramp(L.pad, 0.42 - sm(I, 0.7, 1) * 0.1);
    ramp(L.pulse, sm(I, M.pulseAt, M.pulseAt + 0.3) * 0.85);
    ramp(L.drums, sm(I, M.drumsAt, M.drumsAt + 0.35) * 0.9);
    ramp(L.strings, sm(I, M.stringsAt, M.stringsAt + 0.4) * 0.85);
    ramp(L.bossNotes, this._boss ? 0.6 : 0.0001);
    ramp(L.choir, this._boss ? 0.5 : 0.0001);
    ramp(L.hp, sm(this._hp, M.lowHpAt, M.lowHpFull) * 0.9);
    // pad filter opens with intensity — brighter = more urgent
    if (L.padLp) L.padLp.frequency.setTargetAtTime(320 + I * 1100 + (this._phase >= 2 ? 400 : 0), t, 0.6);
  }

  /* ---- Lookahead scheduler ---- */

  _schedule() {
    if (!this._running || this._disposed) return;
    const ctx = this.ctx;
    // suspended (tab hidden / autoplay hold): don't queue — and clamp so a
    // resume doesn't dump every overdue step at once
    if (ctx.state !== 'running' || this._paused) return;
    const now = ctx.currentTime;
    if (this._nextT < now) this._nextT = now;
    const stepDur = 60 / M.bpm / 4;
    while (this._nextT < now + M.lookahead) {
      this._step(this._stepIdx, this._nextT);
      this._stepIdx += 1;
      this._nextT += stepDur;
    }
  }

  /** One 16th-note step: schedule every event that lands on it. */
  _step(i, t) {
    const L = this._layers;
    if (!L) return;
    const s = i % 16;
    const bar = Math.floor(i / 16);
    const root = PROG[Math.floor(i / M.chordEvery) % PROG.length];
    const I = this._intensity;
    const boss = this._boss;
    const d = Math.max(0, t - this.ctx.currentTime); // delay for the synth helpers

    // chord change → glide the continuous layers (no clicks, portamento)
    if (i % M.chordEvery === 0) this._retune(root, t);

    // ---- pulse: 8th-note root/fifth plucks
    if (I > M.pulseAt && s % 2 === 0) {
      const semi = PULSE[(s / 2) % PULSE.length];
      tone(this.ctx, L.pulse, {
        freq: root * 2 * Math.pow(2, semi / 12), dur: rnd(0.13, 0.19),
        type: 'triangle', vol: rnd(0.1, 0.15), delay: d, attack: 0.006,
      });
    }

    // ---- drums
    if (I > M.drumsAt) {
      const kicks = boss ? (this._phase >= 2 ? P2_KICK : BOSS_KICK) : KICK;
      const drums = boss ? (this._phase >= 2 ? P2_DRUM : BOSS_DRUM) : DRUM;
      if (kicks.includes(s)) this._kick(t, boss ? 0.55 : 0.42);
      if (drums.includes(s)) this._frameDrum(t, boss ? 0.34 : 0.26);
      // 4-bar fill: tom run into the phrase restart
      if (s === 14 && bar % 4 === 3) {
        for (let k = 0; k < 3; k += 1) {
          this._tom(t + k * 0.07, 150 - k * 25, 0.2 + k * 0.08);
        }
      }
    }

    // ---- boss layer: driving 16th ostinato + bar-head brass stab
    if (boss) {
      const semi = OST[s];
      tone(this.ctx, L.bossNotes, {
        freq: root * Math.pow(2, semi / 12), dur: rnd(0.1, 0.15),
        type: 'sawtooth', vol: rnd(0.06, 0.09), delay: d, attack: 0.004,
      });
      if (s === 0 && bar % 2 === 0) {
        // brass stab: root + tritone — hostile by construction
        [root * 2, root * 2 * Math.pow(2, 6 / 12)].forEach((f) => {
          tone(this.ctx, L.bossNotes, {
            freq: f, dur: rnd(0.4, 0.55), type: 'sawtooth',
            vol: 0.07, delay: d, attack: 0.02,
          });
        });
      }
    }

    // ---- low-HP heartbeat: interval tightens as health drops
    if (this._hp < M.lowHpAt) {
      const gap = this._hp < 0.08 ? 4 : this._hp < 0.2 ? 6 : 8;
      if (s % gap === 0) this._heartbeat(t, L.hp);
    }
  }

  /** Glide every continuous layer to the new chord (called on chord change). */
  _retune(root, t) {
    const L = this._layers;
    const tc = 0.3;
    L.chord.forEach((o, i) => {
      const mult = [1, MIN3, PERF5, 2][i];
      o.frequency.setTargetAtTime(root * mult, t, tc);
    });
    if (L.str) {
      L.str[0].frequency.setTargetAtTime(root * 4, t, tc);
      L.str[1].frequency.setTargetAtTime(root * 4 * PERF5, t, tc);
    }
    if (L.choirOscs) {
      L.choirOscs.forEach((o, i) => {
        const mult = [2, 2 * MIN3, 2 * PERF5][i];
        o.frequency.setTargetAtTime(root * mult, t, tc);
      });
    }
  }

  /* ---- Percussion voices (scheduled on layer gains) ---- */

  _kick(t, vol) {
    const ctx = this.ctx;
    const d = Math.max(0, t - ctx.currentTime);
    tone(ctx, L_or(this, 'drums'), {
      freq: rnd(115, 135), freqEnd: rnd(42, 48), dur: 0.16, type: 'sine', vol, delay: d, attack: 0.004,
    });
    noiseBurst(ctx, this.cache, L_or(this, 'drums'), {
      dur: 0.03, vol: vol * 0.3, f0: 3000, type: 'highpass', delay: d,
    });
  }

  _frameDrum(t, vol) {
    const ctx = this.ctx;
    const d = Math.max(0, t - ctx.currentTime);
    // skin: bandpassed noise + a pitched body
    noiseBurst(ctx, this.cache, L_or(this, 'drums'), {
      dur: 0.12, vol: vol * 0.8, f0: rnd(500, 700), f1: rnd(280, 380), type: 'bandpass', Q: 1.4, delay: d,
    });
    tone(ctx, L_or(this, 'drums'), {
      freq: rnd(88, 104), freqEnd: rnd(60, 72), dur: 0.14, type: 'sine', vol, delay: d, attack: 0.004,
    });
  }

  _tom(t, freq, vol) {
    const ctx = this.ctx;
    const d = Math.max(0, t - ctx.currentTime);
    tone(ctx, L_or(this, 'drums'), {
      freq, freqEnd: freq * 0.55, dur: 0.22, type: 'sine', vol, delay: d, attack: 0.004,
    });
  }

  _heartbeat(t, dest) {
    const ctx = this.ctx;
    const d = Math.max(0, t - ctx.currentTime);
    // lub-dub: two low thumps, the second quieter and close behind
    tone(ctx, dest, { freq: 62, freqEnd: 40, dur: 0.12, type: 'sine', vol: 0.5, delay: d, attack: 0.01 });
    tone(ctx, dest, { freq: 58, freqEnd: 38, dur: 0.1, type: 'sine', vol: 0.32, delay: d + 0.17, attack: 0.01 });
  }

  /* ---- Stings (musical, fire outside the grid) ---- */

  /**
   * Fire a one-shot musical sting on the music bus.
   * 'phase2' — timpani roll into a dissonant brass stab + crash:
   * the score spikes and the pattern switches to the phase-2 sets.
   */
  sting(name) {
    if (!this._running || this._disposed || this.ctx.state !== 'running') return 0;
    const ctx = this.ctx;
    const root = PROG[Math.floor(this._stepIdx / M.chordEvery) % PROG.length];
    let dur = 0;
    if (name === 'phase2') {
      // accelerating timpani roll
      let at = 0.03;
      for (let k = 0; k < 5; k += 1) {
        tone(ctx, this.dest, {
          freq: rnd(90, 110), freqEnd: rnd(55, 66), dur: 0.18, type: 'sine',
          vol: 0.14 + k * 0.05, delay: at, attack: 0.004,
        });
        at += 0.1 - k * 0.012;
      }
      // brass stab: root + tritone + fifth stack
      [root * 2, root * 2 * Math.pow(2, 6 / 12), root * 2 * PERF5].forEach((f, i) => {
        tone(ctx, this.dest, {
          freq: f, dur: 1.1, type: 'sawtooth', vol: 0.1 - i * 0.02, delay: at, attack: 0.03,
        });
      });
      // crash
      noiseBurst(ctx, this.cache, this.dest, {
        dur: 1.0, vol: 0.1, f0: 7000, f1: 3000, type: 'highpass', delay: at, attack: 0.01,
      });
      metalCluster(ctx, this.dest, { base: 460, dur: 1.2, vol: 0.08, partials: [1, 1.53, 2.27, 3.11], delay: at });
      dur = 2.4;
    }
    if (name === 'tension') {
      // rising dissonant swell used when combat re-engages
      [root, root * Math.pow(2, 6 / 12)].forEach((f) => {
        tone(ctx, this.dest, { freq: f, dur: 1.4, type: 'sawtooth', vol: 0.07, attack: 0.6 });
      });
      dur = 1.8;
    }
    return dur;
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    clearInterval(this._timer);
    this._timer = 0;
    clearTimeout(this._teardownAt);
    this._teardownLayers();
  }
}

/* small accessor so the percussion helpers read the drums layer
   without threading it through every call */
function L_or(self, key) {
  return self._layers ? self._layers[key] : self.dest;
}
