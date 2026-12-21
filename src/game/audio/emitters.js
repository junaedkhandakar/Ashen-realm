/* ============================================================
   emitters.js — persistent spatial sound sources for THE LAST
   COMMIT (agent:ashen-audio): bonfires, wayfires, road and arena
   braziers (kind 'fire') and the sanctum fog gate (kind 'fog').

   Each emitter owns a PannerNode (equalpower — there are ~55 of
   them) on the ambience bus. Emitters within `emitterRadius` of
   the listener "activate": their bed (flame roar / fog hum) fades
   in and a randomized crackle/wisp scheduler runs. Everything is
   gated by distance so only the nearest handful ever make sound —
   the panner already rolls the rest off audibly; this is the CPU
   gate. Deactivation fades the bed out and releases the nodes.

   The field runs off listener updates (AudioManager.update) and
   its own 250 ms tick — it never needs the render loop directly.
   ============================================================ */

import { AUDIO } from './tuning.js';
import { rnd, noiseBurst, tone } from './synth.js';

export class EmitterField {
  /**
   * @param {AudioContext} ctx
   * @param {ReturnType<import('./mixer.js').createMixer>} mixer
   * @param {import('./synth.js').NoiseCache} cache
   */
  constructor(ctx, mixer, cache) {
    this.ctx = ctx;
    this.mixer = mixer;
    this.cache = cache;
    this.emitters = new Map();   // id → emitter record
    this.listener = { x: 0, y: 0, z: 0 };
    this.enabled = false;        // gate: only runs while the world is live
    this._disposed = false;
    // shared looping flame-roar buffer (one buffer for every fire)
    this._loopNoise = null;
  }

  _noiseLoop() {
    if (!this._loopNoise) this._loopNoise = this.cache.get(4);
    return this._loopNoise;
  }

  /** Register an emitter. Safe to call before/after the context runs. */
  add(id, { x = 0, y = 1.2, z = 0, kind = 'fire', gain = 1 } = {}) {
    if (this._disposed || !id) return;
    this.remove(id); // re-registration replaces, never stacks
    const panner = this.mixer.makePanner({ x, y, z }, 'ambience', AUDIO.spatial.emitterModel);
    this.emitters.set(id, {
      id, kind, gain,
      pos: { x, y, z },
      panner,
      active: false,
      bed: null,        // { gain, nodes[] } while active
      nextCrackle: 0,
      nextWisp: 0,
    });
  }

  move(id, x, y, z) {
    const e = this.emitters.get(id);
    if (!e) return;
    e.pos.x = x;
    if (y != null) e.pos.y = y;
    e.pos.z = z;
    this.mixer.setPannerPos(e.panner, e.pos);
  }

  remove(id) {
    const e = this.emitters.get(id);
    if (!e) return;
    this._deactivate(e, 0.15);
    try { e.panner.disconnect(); } catch { /* already gone */ }
    this.emitters.delete(id);
  }

  clear() {
    for (const id of [...this.emitters.keys()]) this.remove(id);
  }

  /** Listener pose (from AudioManager.update) — re-runs activation. */
  setListener(x, y, z) {
    this.listener.x = x;
    this.listener.y = y;
    this.listener.z = z;
    this._activatePass();
  }

  /* ---- Activation: nearest emitters inside the radius run their beds ---- */

  _activatePass() {
    if (!this.enabled || this._disposed) return;
    const R = AUDIO.spatial.emitterRadius;
    const R2 = R * R;
    const cand = [];
    for (const e of this.emitters.values()) {
      const dx = e.pos.x - this.listener.x;
      const dz = e.pos.z - this.listener.z;
      const d2 = dx * dx + dz * dz;
      if (e.active) {
        if (d2 > (R + 6) * (R + 6)) this._deactivate(e);
      } else if (d2 < R2) {
        cand.push({ e, d2 });
      }
    }
    // nearest first, hard cap — a bonfire-dense plaza can't run 20 beds
    cand.sort((a, b) => a.d2 - b.d2);
    const activeCount = [...this.emitters.values()].filter((e) => e.active).length;
    let slots = Math.max(0, AUDIO.spatial.maxActiveEmitters - activeCount);
    for (const { e } of cand) {
      if (slots <= 0) break;
      this._activate(e);
      slots -= 1;
    }
  }

  _activate(e) {
    if (e.active || this._disposed) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const out = e.panner;
    const bedGain = ctx.createGain();
    bedGain.gain.value = 0.0001;
    const nodes = [];

    if (e.kind === 'fog') {
      // fog gate: detuned drone pair through a resonant band + shimmer
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 300;
      bp.Q.value = 2.4;
      bp.connect(bedGain);
      [110, 110.7].forEach((f) => {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.connect(bp);
        o.start(t);
        nodes.push(o);
      });
      // ethereal top: quiet sine with slow tremolo
      const sh = ctx.createOscillator();
      sh.type = 'sine';
      sh.frequency.value = 880;
      const shG = ctx.createGain();
      shG.gain.value = 0.16;
      const shLfo = ctx.createOscillator();
      shLfo.frequency.value = 0.23;
      const shLfoG = ctx.createGain();
      shLfoG.gain.value = 0.14;
      shLfo.connect(shLfoG);
      shLfoG.connect(shG.gain);
      sh.connect(shG);
      shG.connect(bedGain);
      sh.start(t);
      shLfo.start(t);
      nodes.push(sh, shLfo);
      e.nextWisp = t + rnd(1.5, 5);
    } else {
      // fire: looping filtered-noise roar + low flame rumble
      const src = ctx.createBufferSource();
      src.buffer = this._noiseLoop();
      src.loop = true;
      src.playbackRate.value = rnd(0.85, 1.15);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = rnd(430, 540);
      src.connect(lp);
      lp.connect(bedGain);
      src.start(t, rnd(0, 3));
      nodes.push(src);
      const rumble = ctx.createOscillator();
      rumble.type = 'sine';
      rumble.frequency.value = rnd(52, 60);
      const rumbleG = ctx.createGain();
      rumbleG.gain.value = 0.35;
      rumble.connect(rumbleG);
      rumbleG.connect(bedGain);
      rumble.start(t);
      nodes.push(rumble);
      e.nextCrackle = t + rnd(0.05, 0.4);
    }

    bedGain.gain.setTargetAtTime(
      (e.kind === 'fog' ? AUDIO.emitters.fogHum : AUDIO.emitters.fireBed) * e.gain,
      t, 0.35
    );
    bedGain.connect(out);
    e.bed = { gain: bedGain, nodes };
    e.active = true;
  }

  _deactivate(e, fade = 0.5) {
    if (!e.active) return;
    const t = this.ctx.currentTime;
    const { gain, nodes } = e.bed;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setTargetAtTime(0.0001, t, fade * 0.4);
    const stopAt = setTimeout(() => {
      for (const n of nodes) {
        try { n.stop(); } catch { /* already stopped */ }
        try { n.disconnect(); } catch { /* gone */ }
      }
      try { gain.disconnect(); } catch { /* gone */ }
    }, fade * 1000 + 120);
    e.bed = { gain, nodes, stopAt };
    e.active = false;
  }

  /* ---- Per-tick: schedule crackles/wisps for active emitters ---- */

  update() {
    if (!this.enabled || this._disposed) return;
    const ctx = this.ctx;
    if (ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const [cMin, cMax] = AUDIO.emitters.crackleEvery;
    const [wMin, wMax] = AUDIO.emitters.fogWispEvery;
    for (const e of this.emitters.values()) {
      if (!e.active || !e.bed) continue;
      // distance check (listener may have moved since activation)
      const dx = e.pos.x - this.listener.x;
      const dz = e.pos.z - this.listener.z;
      if (dx * dx + dz * dz > (AUDIO.spatial.emitterRadius + 8) ** 2) {
        this._deactivate(e);
        continue;
      }
      if (e.kind === 'fog') {
        if (now >= e.nextWisp) {
          e.nextWisp = now + rnd(wMin, wMax);
          // a wisp of mist sliding past the gate
          noiseBurst(ctx, this.cache, e.panner, {
            dur: rnd(1.2, 2.2), vol: rnd(0.03, 0.06) * e.gain,
            f0: rnd(900, 1400), f1: rnd(2600, 3600),
            type: 'bandpass', Q: 1.4, attack: 0.5,
          });
        }
      } else if (now >= e.nextCrackle) {
        e.nextCrackle = now + rnd(cMin, cMax);
        // each pop is a micro burst of bright noise — randomized pitch,
        // length and level so the bed never loops audibly
        noiseBurst(ctx, this.cache, e.panner, {
          dur: rnd(0.015, 0.055), vol: rnd(0.04, 0.12) * e.gain,
          f0: rnd(1500, 4400), type: 'bandpass', Q: rnd(1.5, 4),
        });
        if (Math.random() < 0.22) {
          // occasional deeper pop — a log shifting in the coals
          tone(ctx, e.panner, { freq: rnd(160, 260), freqEnd: rnd(90, 140), dur: 0.05, type: 'triangle', vol: 0.05 * e.gain });
        }
      }
    }
  }

  /** World live? (start/stop gating from AudioManager.startAmbience/stopAmbience) */
  setEnabled(on) {
    if (this.enabled === !!on) return;
    this.enabled = Boolean(on);
    if (!this.enabled) {
      for (const e of this.emitters.values()) if (e.active) this._deactivate(e);
    } else {
      this._activatePass();
    }
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this.clear();
    this.emitters.clear();
    this._loopNoise = null;
  }
}
