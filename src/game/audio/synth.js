/* ============================================================
   synth.js — low-level Web Audio DSP primitives for THE LAST
   COMMIT (agent:ashen-audio). Nothing here knows about buses or
   game state: every function takes an explicit ctx + destination
   node and schedules itself. Variation is MANDATORY — every
   one-shot helper randomizes pitch/filter/envelope inside the
   ranges the caller passes, so no two plays are bit-identical.
   ============================================================ */

/* ---- Random helpers (every sound is nudged per play) ---- */

/** Uniform random in [a, b). */
export function rnd(a, b) {
  return a + Math.random() * (b - a);
}

/** Random element of an array. */
export function pick(arr) {
  return arr[(Math.random() * arr.length) | 0];
}

/** Multiply v by (1 ± pct) — cheap per-play pitch/timbre jitter. */
export function jitter(v, pct) {
  return v * (1 + rnd(-pct, pct));
}

export function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

/** Smoothstep-style ramp of v from a→b clamped to 0..1 (inverted if a>b). */
export function sm(v, a, b) {
  const t = a === b ? (v >= b ? 1 : 0) : (v - a) / (b - a);
  return clamp(t, 0, 1);
}

/* ---- Noise buffer cache ----
   Generating white noise per one-shot wastes CPU and churns GC.
   Buffers are bucketed to 0.25 s and reused for the context's life. */
export class NoiseCache {
  constructor(ctx) {
    this.ctx = ctx;
    this.map = new Map();
  }

  get(dur = 1) {
    const key = Math.min(4, Math.max(0.25, Math.ceil(dur * 4) / 4));
    let buf = this.map.get(key);
    if (!buf) {
      const sr = this.ctx.sampleRate;
      const len = Math.max(1, Math.floor(sr * key));
      buf = this.ctx.createBuffer(1, len, sr);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i += 1) d[i] = Math.random() * 2 - 1;
      this.map.set(key, buf);
    }
    return buf;
  }

  clear() {
    this.map.clear();
  }
}

/* ---- Primitive: fully scheduled amplitude envelope ----
   Returns a GainNode whose gain ramps 0 → peak (attack) → 0 (decay)
   starting at t0. exponential ramps never touch zero, hence the
   0.0001 floor (Web Audio throws on exponentialRampTo(0)). */
export function ampEnv(ctx, t0, peak, attack, decay) {
  const g = ctx.createGain();
  const p = Math.max(peak, 0.0002);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(p, t0 + Math.max(attack, 0.001));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(attack, 0.001) + Math.max(decay, 0.01));
  return g;
}

/* ---- Primitive: one oscillator with optional pitch glide ----
   p: { freq, freqEnd?, dur, type?, vol, delay?, detune?, attack? }
   Returns the total scheduled duration so callers can chain/track. */
export function tone(ctx, dest, p) {
  const delay = p.delay || 0;
  const t0 = ctx.currentTime + delay;
  const dur = Math.max(p.dur, 0.02);
  const atk = p.attack ?? 0.008;
  const osc = ctx.createOscillator();
  osc.type = p.type || 'sine';
  osc.frequency.setValueAtTime(Math.max(1, p.freq), t0);
  if (p.freqEnd != null) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, p.freqEnd), t0 + dur);
  }
  if (p.detune) osc.detune.value = p.detune;
  const g = ampEnv(ctx, t0, p.vol, atk, dur);
  osc.connect(g);
  g.connect(dest);
  osc.start(t0);
  osc.stop(t0 + atk + dur + 0.06);
  return atk + dur + 0.06 + delay;
}

/* ---- Primitive: filtered noise burst with optional sweep ----
   p: { dur, vol, f0, f1?, type?, Q?, delay?, attack?, pan? } */
export function noiseBurst(ctx, cache, dest, p) {
  const delay = p.delay || 0;
  const t0 = ctx.currentTime + delay;
  const dur = Math.max(p.dur, 0.015);
  const atk = p.attack ?? 0.006;
  const src = ctx.createBufferSource();
  src.buffer = cache.get(dur + 0.1);
  src.playbackRate.value = rnd(0.92, 1.08); // per-play tape speed → never identical
  const f = ctx.createBiquadFilter();
  f.type = p.type || 'bandpass';
  f.frequency.setValueAtTime(Math.max(20, p.f0), t0);
  if (p.f1 != null) f.frequency.exponentialRampToValueAtTime(Math.max(20, p.f1), t0 + dur);
  if (p.Q != null) f.Q.value = p.Q;
  const g = ampEnv(ctx, t0, p.vol, atk, dur);
  src.connect(f);
  if (p.pan != null && ctx.createStereoPanner) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = p.pan;
    f.connect(pan);
    pan.connect(g);
  } else {
    f.connect(g);
  }
  g.connect(dest);
  src.start(t0, rnd(0, 0.4)); // random offset into the noise → another variation axis
  src.stop(t0 + atk + dur + 0.06);
  return atk + dur + 0.06 + delay;
}

/* ---- Primitive: inharmonic metal cluster (clangs, gongs, chimes) ----
   Real metal rings at non-integer partial ratios; the slight random
   detune per partial plus per-play base jitter means a guard clang
   is never the same sample twice.
   p: { base, dur, vol, delay?, partials?, spread?, attack? } */
export function metalCluster(ctx, dest, p) {
  const delay = p.delay || 0;
  const t0 = ctx.currentTime + delay;
  const dur = Math.max(p.dur, 0.05);
  const partials = p.partials || [1, 1.71, 2.43, 3.19, 4.62];
  const spread = p.spread ?? 0.03;
  const atk = p.attack ?? 0.003;
  let total = 0;
  partials.forEach((ratio, i) => {
    const freq = p.base * ratio * (1 + rnd(-spread, spread));
    if (freq > 18000) return;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    // higher partials die first — that's what makes metal read as metal
    const d = dur * Math.pow(0.72, i) * rnd(0.85, 1.15);
    const g = ampEnv(ctx, t0, (p.vol / (1 + i * 0.85)) * rnd(0.8, 1.2), atk, d);
    osc.connect(g);
    g.connect(dest);
    osc.start(t0);
    osc.stop(t0 + atk + d + 0.06);
    total = Math.max(total, atk + d + 0.06);
  });
  return total + delay;
}

/* ---- Primitive: FM bell (chimes, pickups, level-up sparkle) ----
   Non-integer modulator ratio → inharmonic bell spectrum.
   p: { freq, dur, vol, ratio?, index?, delay?, attack? } */
export function bellFM(ctx, dest, p) {
  const delay = p.delay || 0;
  const t0 = ctx.currentTime + delay;
  const dur = Math.max(p.dur, 0.1);
  const ratio = p.ratio ?? rnd(2.7, 3.9);
  const index = p.index ?? rnd(2.4, 4.2);
  const carrier = ctx.createOscillator();
  carrier.type = 'sine';
  carrier.frequency.value = p.freq;
  const mod = ctx.createOscillator();
  mod.type = 'sine';
  mod.frequency.value = p.freq * ratio;
  const modGain = ctx.createGain();
  modGain.gain.setValueAtTime(p.freq * index, t0);
  modGain.gain.exponentialRampToValueAtTime(Math.max(1, p.freq * 0.15), t0 + dur * 0.7);
  mod.connect(modGain);
  modGain.connect(carrier.frequency); // FM index sweep = metallic strike → pure ring
  const g = ampEnv(ctx, t0, p.vol, p.attack ?? 0.004, dur);
  carrier.connect(g);
  g.connect(dest);
  carrier.start(t0);
  mod.start(t0);
  carrier.stop(t0 + dur + 0.1);
  mod.stop(t0 + dur + 0.1);
  return dur + 0.1 + delay;
}

/* ---- Primitive: formant roar voice (bosses, guardians) ----
   The character of a roar comes from vowel formants (resonant bands
   of the throat), not from the raw oscillator. Chain:
     sawtooth (pitch env + growl AM) ┐
     noise (breath)                 ┴→ 3 parallel bandpass formants
                                       → soft-clip grit → out
   p: { f0, dur, vol, deep?, delay?, growl?, variant? } */
export function roarVoice(ctx, dest, cache, p) {
  const delay = p.delay || 0;
  const t0 = ctx.currentTime + delay;
  const dur = Math.max(p.dur, 0.5);
  const deep = p.deep ?? 0.35;              // 0 = humanoid, 1 = colossus
  const f0 = Math.max(28, p.f0 * (1 + rnd(-0.08, 0.08)));
  const growlRate = rnd(24, 40) * (1 - deep * 0.35);

  // ---- source: glottal saw with pitch envelope (leap up, fall into growl)
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(f0 * 1.25, t0);
  osc.frequency.exponentialRampToValueAtTime(f0, t0 + 0.12);
  osc.frequency.exponentialRampToValueAtTime(f0 * 0.82, t0 + dur);
  // breath layer: noise through the same formants reads as exhaled roar
  const breath = ctx.createBufferSource();
  breath.buffer = cache.get(dur + 0.2);
  breath.playbackRate.value = rnd(0.85, 1.1);
  const breathGain = ctx.createGain();
  breathGain.gain.value = 0.35;

  // ---- growl: fast amplitude modulation = vocal fry power
  const preGain = ctx.createGain();
  preGain.gain.value = 1;
  const lfo = ctx.createOscillator();
  lfo.type = 'sawtooth';
  lfo.frequency.value = growlRate;
  const lfoDepth = ctx.createGain();
  lfoDepth.gain.value = 0.45; // depth of the AM — deeper = more gargle
  lfo.connect(lfoDepth);
  lfoDepth.connect(preGain.gain);

  osc.connect(preGain);
  breath.connect(breathGain);
  breathGain.connect(preGain);

  // ---- formant bank: F1/F2/F3 vowel bands, jittered per play
  const vowel = p.variant != null
    ? [[300, 870, 2400], [350, 1000, 2600], [260, 790, 2250]][p.variant % 3]
    : null;
  const f1 = (vowel ? vowel[0] : rnd(260, 380)) * (1 - deep * 0.28);
  const f2 = (vowel ? vowel[1] : rnd(790, 1050)) * (1 - deep * 0.22);
  const f3 = (vowel ? vowel[2] : rnd(2200, 2750));
  const mix = ctx.createGain();
  mix.gain.value = 1;
  [[f1, 1.0, 7], [f2, 0.62, 9], [f3, 0.3, 11]].forEach(([ff, lvl, q]) => {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = ff;
    bp.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = lvl;
    preGain.connect(bp);
    bp.connect(g);
    g.connect(mix);
  });

  // ---- grit: soft-clip waveshaper (tanh curve) for corrupted-throat edge
  const shaper = ctx.createWaveShaper();
  shaper.curve = softClipCurve(2.6);
  shaper.oversample = '2x';
  mix.connect(shaper);

  // ---- overall envelope: fast attack, long body, exhale release
  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, t0);
  out.gain.exponentialRampToValueAtTime(Math.max(p.vol, 0.0002), t0 + 0.05);
  out.gain.setValueAtTime(Math.max(p.vol, 0.0002), t0 + dur * 0.72);
  out.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  shaper.connect(out);
  out.connect(dest);

  osc.start(t0);
  breath.start(t0, rnd(0, 0.5));
  lfo.start(t0);
  osc.stop(t0 + dur + 0.1);
  breath.stop(t0 + dur + 0.1);
  lfo.stop(t0 + dur + 0.1);
  return dur + 0.1 + delay;
}

/* ---- Primitive: tanh soft-clip curve for WaveShaperNode ----
   Symmetric saturation — catches transient overshoots the dynamics
   compressor lets through so the master never hard-clips. */
let _curveCache = null;
export function softClipCurve(drive = 1.5) {
  if (_curveCache && _curveCache._drive === drive) return _curveCache;
  const n = 2048;
  const curve = new Float32Array(n);
  const k = drive;
  for (let i = 0; i < n; i += 1) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  curve._drive = drive;
  _curveCache = curve;
  return curve;
}

/* ---- Primitive: procedural impulse response ----
   Noise × exponential decay through a one-pole lowpass, plus sparse
   early reflections. Fully deterministic per zone+seed — no audio
   files, no fetches. Zones differ by length, decay rate and how
   dark the tail is (crypt = long + muffled, open = short + bright).
   z: { dur, decay, cutoff, predelay } */
export function impulseResponse(ctx, z, seed = 1) {
  const sr = ctx.sampleRate;
  const len = Math.max(64, Math.floor(sr * z.dur));
  const buf = ctx.createBuffer(2, len, sr);
  const a = 1 - Math.exp((-2 * Math.PI * z.cutoff) / sr); // one-pole coefficient
  const pre = Math.floor(z.predelay * sr);
  // deterministic-ish per zone: seed the RNG so regenerating the same
  // zone produces a stable room (Math.random would shimmer on every swap)
  let s = seed * 9301 + 49297;
  const rand = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
  for (let ch = 0; ch < 2; ch += 1) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i += 1) {
      if (i < pre) { d[i] = 0; continue; }
      const t = (i - pre) / sr;
      const v = (rand() * 2 - 1) * Math.exp(-t * z.decay);
      lp += a * (v - lp);
      // 1 ms fade-in kills the DC click at the head
      d[i] = lp * Math.min(1, i / (sr * 0.001));
    }
    // early reflections: 6 sparse taps in the first 90 ms — this is what
    // tells the ear "stone room" vs "curtain closet"
    const taps = 6;
    for (let k = 0; k < taps; k += 1) {
      const at = Math.floor((0.008 + rand() * 0.08) * sr);
      if (at < len) d[at] += (rand() > 0.5 ? 1 : -1) * (0.5 - k * 0.06);
    }
  }
  return buf;
}
