/* ============================================================
   music.js — adaptive synthesized score for THE LAST COMMIT
   (agent:ashen-audio). No audio files: every layer is built
   from oscillators and filtered noise, scheduled on a
   lookahead clock (setInterval only PLAYS CATCH-UP scheduling;
   the AudioContext clock does the actual timing).

   TONE RULES (the previous score broke all of these, which is
   why it grated):
     • no bright waveforms. Pads and the drone are sine/triangle
       behind a lowpass; the one sawtooth left (the boss ostinato)
       sits under a 520 Hz lowpass, which is what makes it read as
       a bowed low string instead of a buzz.
     • no constant pulse. Combat adds WEIGHT (low drums), never
       a faster grid; the grid never changes.
     • chords CROSSFADE (each chord is its own long envelope that
       overlaps the next) instead of gliding — portamento on
       sustained oscillators sounds like a siren.
     • nothing sits above ~4 kHz except a soft bell partial.
     • every layer stays in D natural minor. Dissonance is
       reserved for the phase-2 sting alone.

   Layers, all summed into the music bus through one shared
   lowpass that opens slightly with intensity:
     drone    — D pedal (sine sub + filtered triangle), always on
     pad      — slow open-voiced chords, 4 bars each, overlapping
     melody   — sparse bell phrases from D minor pentatonic
     pulse    — deep war-drum on the half notes (combat)
     drums    — soft shaker + off-beat drum (heavy combat)
     boss     — low cello-like ostinato in eighths (boss mode)
     hp       — heartbeat that quickens as health drops
     sting    — always-on bus for the one-shot musical stings
   ============================================================ */

import { AUDIO } from './tuning.js';
import { rnd, sm, noiseBurst, bellFM } from './synth.js';

const M = AUDIO.music;

const D2 = 73.42;
const hz = (semi) => D2 * Math.pow(2, semi / 12);

/* i – VI – III – VII in D minor. Voiced open on purpose: no two
   pad notes sit a semitone apart in the low mids, which is what
   turns a pad into mud. Semitones are relative to D2. */
const CHORDS = [
  { bass: 0, pad: [7, 12, 15, 26] },   // Dm(add9)  — D  A  D  F  E
  { bass: -4, pad: [3, 12, 19] },      // Bbmaj7    — Bb F  D  A
  { bass: 3, pad: [10, 15, 17] },      // F(add9)   — F  C  F  G
  { bass: -2, pad: [5, 12, 17] },      // Csus2     — C  G  D  G
];

/* Melody phrases: D minor pentatonic (D F G A C), as semitones
   above D4, with the step (16th) each note starts on. Sparse by
   design — a phrase is a breath, not a line. */
const D4 = hz(24);
const PHRASES = [
  [[7, 0], [10, 4], [7, 8], [5, 14]],
  [[12, 0], [10, 6], [7, 12]],
  [[3, 0], [5, 4], [7, 8], [3, 18]],
  [[10, 0], [7, 4], [5, 10]],
  [[0, 2], [3, 6], [7, 12], [5, 20]],
];

/* Boss ostinato — eighth notes around the chord root, in the low
   register. Stays diatonic; the menace comes from the register
   and the repetition, not from a tritone. */
const OST = [0, 0, 7, 0, 3, 0, 7, 5];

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

  /* ---- Layer graph ---- */

  _buildLayers() {
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const L = { oscs: [], nodes: [], gains: [] };

    /* One shared output lowpass: this is the "never harsh" guard.
       It opens a little with intensity, but never past M.toneHot. */
    const outLp = ctx.createBiquadFilter();
    outLp.type = 'lowpass';
    outLp.frequency.value = M.toneRest;
    outLp.Q.value = 0.5;
    outLp.connect(this.dest);
    L.outLp = outLp;
    L.nodes.push(outLp);

    const mkGain = (name, v) => {
      const g = ctx.createGain();
      g.gain.value = v;
      g.connect(outLp);
      L.gains.push(g);
      L[name] = g;
      return g;
    };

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

    // ---- drone: a D pedal that breathes. Sub sine + a triangle
    // an octave up behind a 180 Hz lowpass (no beating pair).
    mkGain('drone', 0.0001);
    const droneLp = ctx.createBiquadFilter();
    droneLp.type = 'lowpass';
    droneLp.frequency.value = 180;
    droneLp.connect(L.drone);
    L.nodes.push(droneLp);
    const sub = ctx.createGain();
    sub.gain.value = 0.6;
    sub.connect(L.drone);
    L.nodes.push(sub);
    mkOsc('sine', hz(-12), 0, sub);
    mkOsc('triangle', hz(0), 0, droneLp);
    // Slow LFO on the sub's gain so the pedal swells in and out instead
    // of sitting as a constant hum. It rides `sub`, NOT the layer gain:
    // the layer gain is automated to ~0 on pause, and an LFO summing
    // into that would push it negative (audible, phase-inverted).
    const breathDepth = ctx.createGain();
    breathDepth.gain.value = 0.12;
    breathDepth.connect(sub.gain);
    L.nodes.push(breathDepth);
    mkOsc('sine', 0.07, 0, breathDepth);

    // ---- event buses (scheduled voices land here)
    mkGain('pad', 0.0001);
    mkGain('melody', 0.0001);
    mkGain('pulse', 0.0001);
    mkGain('drums', 0.0001);
    mkGain('bossNotes', 0.0001);
    mkGain('hp', 0.0001);
    // Stings must never be swallowed by a layer that happens to be
    // faded out (the phase-2 sting fires exactly when the boss layer
    // is still ramping up), so they get their own always-on bus.
    mkGain('stingBus', 1);

    this._layers = L;
  }

  _teardownLayers() {
    const L = this._layers;
    if (!L) return;
    for (const o of L.oscs) {
      try { o.stop(); } catch { /* already stopped */ }
      try { o.disconnect(); } catch { /* gone */ }
    }
    for (const n of [...L.nodes, ...L.gains]) {
      try { n.disconnect(); } catch { /* gone */ }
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
    ramp(L.drone, 0.34);
    ramp(L.pad, 0.6);
    ramp(L.melody, 0.75);
    // Combat adds weight, never a faster grid.
    ramp(L.pulse, sm(I, M.pulseAt, M.pulseAt + 0.25) * 0.7);
    ramp(L.drums, sm(I, M.drumsAt, M.drumsAt + 0.3) * 0.6);
    ramp(L.bossNotes, this._boss ? 0.55 : 0.0001);
    ramp(L.hp, sm(this._hp, M.lowHpAt, M.lowHpFull) * 0.8);
    // The sting bus only follows the pause/stop fade — never a layer
    // level — so a sting is audible whenever the score is running.
    if (idle) {
      L.stingBus.gain.cancelScheduledValues(t);
      L.stingBus.gain.setTargetAtTime(0.0001, t, M.rampFast);
    } else {
      L.stingBus.gain.cancelScheduledValues(t);
      L.stingBus.gain.setTargetAtTime(1, t, M.rampFast);
    }
    if (L.outLp) {
      L.outLp.frequency.setTargetAtTime(
        M.toneRest + I * (M.toneHot - M.toneRest) + (this._phase >= 2 ? 300 : 0), t, 0.8
      );
    }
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
    const I = this._intensity;
    const boss = this._boss;
    const d = Math.max(0, t - this.ctx.currentTime); // delay for the synth helpers
    const stepDur = 60 / M.bpm / 4;

    // ---- chord change: a fresh, overlapping chord every M.chordEvery steps
    if (i % M.chordEvery === 0) {
      const chord = CHORDS[Math.floor(i / M.chordEvery) % CHORDS.length];
      const hold = M.chordEvery * stepDur;
      this._padChord(chord, d, hold);

      // A phrase is a breath: only some chords get one, and never two
      // in a row while the player is deep in a fight.
      if (Math.random() < M.motifChance && I < 0.8) {
        const phrase = PHRASES[(Math.random() * PHRASES.length) | 0];
        for (const [semi, at] of phrase) {
          this._bell(D4 * Math.pow(2, semi / 12), d + at * stepDur, rnd(1.6, 2.4));
        }
      }
    }

    // ---- pulse: a deep war-drum on the half notes. Two hits per bar.
    if (I > M.pulseAt) {
      if (s === 0) this._drum(L.pulse, d, 0.5, 78);
      else if (s === 8) this._drum(L.pulse, d, 0.32, 70);
    }

    // ---- drums: soft shaker on the off-beats + a pickup hit
    if (I > M.drumsAt) {
      if (s % 4 === 2) this._shaker(d, 0.05);
      if (s === 12 && bar % 2 === 1) this._drum(L.drums, d, 0.26, 96);
      if (this._phase >= 2 && s % 2 === 1) this._shaker(d, 0.03);
    }

    // ---- boss: low ostinato in eighths, on the chord root
    if (boss && s % 2 === 0) {
      const chord = CHORDS[Math.floor(i / M.chordEvery) % CHORDS.length];
      const semi = OST[(s / 2) % OST.length];
      this._cello(hz(chord.bass) * Math.pow(2, semi / 12), d, stepDur * 1.9);
    }

    // ---- low-HP heartbeat: interval tightens as health drops
    if (this._hp < M.lowHpAt) {
      const gap = this._hp < 0.08 ? 4 : this._hp < 0.2 ? 6 : 8;
      if (s % gap === 0) this._heartbeat(d, L.hp);
    }
  }

  /* ---- Voices ---- */

  /** One soft sustained note: two detuned triangles behind a lowpass. */
  _padNote(freq, delay, hold, vol, dest = this._layers.pad) {
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const atk = Math.min(2.4, hold * 0.35);
    const rel = 3.2; // overlaps the next chord — this IS the crossfade
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    lp.Q.value = 0.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + atk);
    g.gain.setValueAtTime(vol, t0 + hold);
    g.gain.linearRampToValueAtTime(0.0001, t0 + hold + rel);
    lp.connect(g);
    g.connect(dest);

    for (const detune of [-4, 5]) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = freq;
      o.detune.value = detune;
      o.connect(lp);
      o.start(t0);
      o.stop(t0 + hold + rel + 0.1);
    }
    // Linear envelopes never reach zero, so the stop() above is what
    // actually frees the node; disconnect on end to drop the graph.
    const end = (hold + rel + 0.2) * 1000;
    setTimeout(() => { try { g.disconnect(); } catch { /* gone */ } }, end);
  }

  _padChord(chord, delay, hold) {
    // Bass: one sine an octave below the pad, felt more than heard.
    this._padNote(hz(chord.bass), delay, hold, 0.11);
    chord.pad.forEach((semi, i) => {
      // Upper voices a touch quieter so the top note never pokes out.
      this._padNote(hz(semi), delay + i * 0.08, hold, 0.075 - i * 0.008);
    });
  }

  /** Sparse melody voice: a mellow FM bell (low index = no clang). */
  _bell(freq, delay, dur) {
    bellFM(this.ctx, this._layers.melody, {
      freq, dur, vol: 0.05, ratio: 2.0, index: 0.9, delay, attack: 0.02,
    });
  }

  /** Deep drum: a sine that falls in pitch + a muffled thud. */
  _drum(dest, delay, vol, freq) {
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq, t0);
    o.frequency.exponentialRampToValueAtTime(freq * 0.55, t0 + 0.45);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.55);
    o.connect(g);
    g.connect(dest);
    o.start(t0);
    o.stop(t0 + 0.7);
    setTimeout(() => { try { g.disconnect(); } catch { /* gone */ } }, 900);
    noiseBurst(ctx, this.cache, dest, {
      dur: 0.09, vol: vol * 0.25, f0: 240, f1: 120, type: 'lowpass', delay,
    });
  }

  _shaker(delay, vol) {
    noiseBurst(this.ctx, this.cache, this._layers.drums, {
      dur: 0.05, vol, f0: rnd(4200, 5200), type: 'bandpass', Q: 1.2, delay, attack: 0.004,
    });
  }

  /** Low bowed-string-ish note for the boss ostinato. A triangle body
   *  plus a quiet sawtooth an octave up, both under a 520 Hz lowpass:
   *  the saw supplies the bowed edge, the filter removes the buzz. */
  _cello(freq, delay, dur) {
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 520;
    lp.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(0.085, t0 + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    lp.connect(g);
    g.connect(this._layers.bossNotes);

    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.value = freq;
    body.connect(lp);
    body.start(t0);
    body.stop(t0 + dur + 0.1);

    const edge = ctx.createOscillator();
    edge.type = 'sawtooth';
    edge.frequency.value = freq * 2;
    const edgeGain = ctx.createGain();
    edgeGain.gain.value = 0.25;
    edge.connect(edgeGain);
    edgeGain.connect(lp);
    edge.start(t0);
    edge.stop(t0 + dur + 0.1);

    setTimeout(() => { try { g.disconnect(); } catch { /* gone */ } }, (dur + 0.3) * 1000);
  }

  _heartbeat(delay, dest) {
    const ctx = this.ctx;
    const thump = (at, vol) => {
      const t0 = ctx.currentTime + at;
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(58, t0);
      o.frequency.exponentialRampToValueAtTime(38, t0 + 0.14);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(vol, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
      o.connect(g);
      g.connect(dest);
      o.start(t0);
      o.stop(t0 + 0.3);
      setTimeout(() => { try { g.disconnect(); } catch { /* gone */ } }, 500);
    };
    thump(delay, 0.42);          // lub
    thump(delay + 0.19, 0.26);   // dub
  }

  /* ---- Stings (musical, fire outside the grid) ---- */

  /**
   * Fire a one-shot musical sting on the music bus.
   * 'phase2' — a drum roll into a low bell cluster and a breath of
   * noise. Dark, not loud.
   * 'tension' — a slow swell on root + fifth when combat re-engages.
   */
  sting(name) {
    if (!this._running || this._disposed || this.ctx.state !== 'running') return 0;
    const ctx = this.ctx;
    const chord = CHORDS[Math.floor(this._stepIdx / M.chordEvery) % CHORDS.length];
    const root = hz(chord.bass);
    let dur = 0;
    if (name === 'phase2') {
      let at = 0.03;
      for (let k = 0; k < 4; k += 1) {
        this._drum(this._layers.stingBus, at, 0.2 + k * 0.07, 84 - k * 4);
        at += 0.16 - k * 0.02;
      }
      // Root + minor second + fifth, low and soft: unease without a shriek.
      [1, Math.pow(2, 1 / 12), Math.pow(2, 7 / 12)].forEach((r, i) => {
        bellFM(ctx, this._layers.stingBus, {
          freq: root * 2 * r, dur: 2.2, vol: 0.07 - i * 0.015,
          ratio: 1.41, index: 1.4, delay: at, attack: 0.01,
        });
      });
      noiseBurst(ctx, this.cache, this._layers.stingBus, {
        dur: 1.4, vol: 0.04, f0: 900, f1: 300, type: 'lowpass', delay: at, attack: 0.3,
      });
      dur = 2.6;
    }
    if (name === 'tension') {
      [1, Math.pow(2, 7 / 12)].forEach((r) => {
        this._padNote(root * r, 0, 1.2, 0.06, this._layers.stingBus);
      });
      dur = 2.0;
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
