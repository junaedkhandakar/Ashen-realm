/* ============================================================
   AudioManager — fully synthesized Web Audio soundscape.
   Zero audio files: ambience, adaptive music, swings, impacts,
   footsteps, roars, stingers and UI foley are all generated
   with oscillators and filtered noise.

   This file is the PUBLIC FACADE (engine.audio.<method>()).
   Everything underneath lives in src/game/audio/:
     tuning.js    — every audio tunable (this agent owns it)
     synth.js     — DSP primitives (envelopes, noise, formants, IR)
     mixer.js     — buses, limiter, procedural reverb, panning
     oneshots.js  — the one-shot sound palette
     music.js     — adaptive synthesized score
     emitters.js  — persistent spatial fires / fog-gate hum

   CONTRACT: every public method is safe to call at any time —
   before the context exists (nothing happens), while the context
   is suspended (one-shots are dropped instead of queueing a burst
   for resume), during pause (mix ducks, UI still sounds) and
   after dispose() (all methods no-op). Never throws into the
   game loop: synthesis errors are swallowed per voice.

   The context is only created after a user gesture (Start button
   click → ensure()). A 250 ms house tick decays combat heat and
   schedules emitter crackle; per-frame state (listener pose,
   footsteps, zones, vitals) arrives through update().
   ============================================================ */

import { CONFIG } from '../config.js';
import { AUDIO } from '../audio/tuning.js';
import { NoiseCache, rnd, clamp, tone, noiseBurst } from '../audio/synth.js';
import { createMixer } from '../audio/mixer.js';
import { AdaptiveMusic } from '../audio/music.js';
import { EmitterField } from '../audio/emitters.js';
import * as SFX from '../audio/oneshots.js';

export class AudioManager {
  constructor() {
    this.ctx = null;
    this.mixer = null;
    this.music = null;
    this.emitters = null;
    this.cache = null;
    this.ambienceNodes = null;   // wind/rumble bed (kept for stopAmbience)
    this.volume = AUDIO.master.defaultVolume;
    this.busVolumes = { ...AUDIO.buses };
    this.reverbAmount = AUDIO.reverb.amount;
    this._disposed = false;
    this._voices = 0;            // concurrent one-shot budget
    this._timer = 0;             // 250 ms house tick
    this._gustTimer = 0;         // random wind gusts
    this._docListeners = [];     // delegated UI foley + visibility/gesture

    /* ---- Combat heat → adaptive music intensity ---- */
    this._heat = 0;
    this._heatFloor = 0;         // explicit "n engaged" floor from update()
    this._bossHeatT = 0;         // seconds left on the roar latch
    this._bossLatch = false;     // arena sealed / boss intro → fight is on
    this._bossOffT = 0;          // time since the boss layer went quiet
    this._phaseSeen = 0;         // last phase pushed to the music engine
    this._dead = false;          // death screen: no heartbeat, no heat
    this._hpRatio = 1;
    this._paused = false;

    /* ---- Listener / world state (fed by update) ---- */
    this._poseSeen = false;      // true once a camera pose arrives → spatial on
    this._listener = { x: 0, y: 1.6, z: 0 };
    this._fwd = { x: 0, y: 0, z: -1 };
    this._zone = 'open';
    this._worldLive = false;     // startAmbience() ran → emitters + music run

    /* ---- Footstep stride accumulator ---- */
    this._lastFoot = null;
    this._strideAcc = 0;
    this._stepFlip = 1;          // alternates L/R with the walk cycle
    this._lastStepT = 0;

    /* ---- Stinger dedupe windows ---- */
    this._lastPlayed = new Map();
  }

  /* ===================== LIFECYCLE ===================== */

  /** Must be called from a user gesture (Start button click). Idempotent. */
  ensure() {
    if (this._disposed) return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
    } catch {
      return; // autoplay policy / no audio device — the game plays on silently
    }
    this.cache = new NoiseCache(this.ctx);
    this.mixer = createMixer(this.ctx);
    // apply whatever settings arrived before the context existed
    this.mixer.setMasterVolume(this.volume);
    for (const [k, v] of Object.entries(this.busVolumes)) this.mixer.setBusVolume(k, v);
    this.mixer.setReverbAmount(this.reverbAmount);
    this.mixer.setZone('open', 0.01); // initial room (near-instant crossfade)
    this.music = new AdaptiveMusic(this.ctx, this.mixer.buses.music.input, this.cache);
    this.emitters = new EmitterField(this.ctx, this.mixer, this.cache);
    this._registerDefaultEmitters();

    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    this._bindDomHelpers();
    this._startTick();
  }

  /** Resilient against a suspended context: resumes on the next gesture. */
  _bindDomHelpers() {
    const add = (type, fn, opts) => {
      document.addEventListener(type, fn, opts);
      this._docListeners.push([type, fn, opts]);
    };
    // Delegated gothic UI foley — GameButtons are plain <button>s and the
    // View layer must never import the engine, so the click is caught here
    // instead of wiring every menu (see the agent report for the explicit
    // alternative if the UI later wants its own hooks).
    this._onDocClick = (e) => {
      const el = e.target;
      if (!el || typeof el.closest !== 'function') return;
      if (el.closest('button, [role="button"], input[type="checkbox"], .ash-seg')) this.uiClick();
    };
    // range inputs tick once on release ('change'), not per pixel of drag
    this._onDocChange = (e) => {
      const el = e.target;
      if (el && el.type === 'range') this.uiTick();
    };
    // tab hidden → suspend (stops the clock, no queued-event burst on return)
    this._onVis = () => {
      if (!this.ctx || this._disposed) return;
      if (document.hidden) this.ctx.suspend().catch(() => {});
      else this.ctx.resume().catch(() => {});
    };
    // safety net if the initial resume() was blocked by autoplay policy
    this._onGesture = () => {
      if (this.ctx && this.ctx.state === 'suspended' && !document.hidden) {
        this.ctx.resume().catch(() => {});
      }
    };
    add('click', this._onDocClick, true);
    add('change', this._onDocChange, true);
    add('visibilitychange', this._onVis);
    add('pointerdown', this._onGesture, true);
    add('keydown', this._onGesture, true);
  }

  _startTick() {
    clearInterval(this._timer);
    this._timer = setInterval(() => this._tick(), 250);
  }

  /** House tick: combat-heat decay, music state push, emitter crackle. */
  _tick() {
    if (!this.ctx || this._disposed) return;
    const dt = 0.25;
    const H = AUDIO.heat;
    if (this._heat > 0) this._heat = Math.max(0, this._heat - dt * H.decay);
    if (this._heatFloor > 0) this._heatFloor = Math.max(0, this._heatFloor - dt * H.floorDecay);
    if (this._bossHeatT > 0) this._bossHeatT = Math.max(0, this._bossHeatT - dt);

    const boss = this._bossLatch || this._bossHeatT > 0;
    if (boss) {
      this._bossOffT = 0;
    } else {
      this._bossOffT += dt;
      // fight conclusively over → allow a fresh phase-2 sting next time
      if (this._bossOffT > 6) this._phaseSeen = 0;
    }
    const I = clamp(Math.max(this._heat, this._heatFloor, boss ? 0.55 : 0), 0, 1);
    if (this.music) {
      this.music.setIntensity(I);
      this.music.setBoss(boss);
      this.music.setHp(this._dead ? 1 : this._hpRatio);
      if (!boss) this.music.setPhase(1);
    }
    this.emitters?.update();
  }

  /* ---- Settings ---- */

  /** Master volume (settings.masterVolume) — pre-context safe. */
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.ctx && this.mixer && !this._disposed) this.mixer.setMasterVolume(this.volume);
  }

  /** Per-bus volume (music/sfx/ambience/ui) — pre-context safe. */
  setBusVolume(name, v) {
    if (!this.busVolumes || !(name in this.busVolumes)) return;
    this.busVolumes[name] = Math.max(0, Math.min(2, v));
    if (this.mixer && !this._disposed) this.mixer.setBusVolume(name, this.busVolumes[name]);
  }

  /** Global reverb wet amount 0..2. */
  setReverb(v) {
    this.reverbAmount = Math.max(0, Math.min(2, v));
    if (this.mixer && !this._disposed) this.mixer.setReverbAmount(this.reverbAmount);
  }

  /**
   * Apply a settings object (Engine.updateSettings should call this with
   * the FULL settings). Unknown/absent keys keep current values, so the
   * existing controller works unchanged — new keys (musicVolume, …) light
   * up when the UI adds them; they persist in `ashen-realm-settings` for
   * free because the controller saves the whole object.
   */
  applySettings(s = {}) {
    if (s.masterVolume != null) this.setVolume(s.masterVolume);
    for (const k of ['music', 'sfx', 'ambience', 'ui']) {
      if (s[`${k}Volume`] != null) this.setBusVolume(k, s[`${k}Volume`]);
    }
    if (s.reverb != null) this.setReverb(s.reverb);
  }

  /* ===================== PER-FRAME STATE ===================== */

  /**
   * Per-frame hook (Engine.update, playing branch). Everything is
   * optional — the manager degrades to "non-spatial, no footsteps,
   * default zone" until it is wired.
   *
   * @param {number} dt seconds since last frame
   * @param {object} state {
   *   camPos, camFwd,      // listener pose (Vector3-like {x,y,z})
   *   playerPos,           // stride + surface + reverb zone
   *   hp, maxHp,           // low-HP tension layer
   *   engaged,             // count of engaged enemies → intensity floor
   *   mounted,             // gallop stride + hoof clops
   *   bossPhase,           // 1|2, change-detected (phase-2 sting)
   * }
   */
  update(dt = 0, state = {}) {
    if (!this.ctx || this._disposed) return;
    // An update tick means the simulation is running again → clear the
    // pause fade without waiting for explicit resume wiring.
    if (this._paused) this.setPaused(false);

    const camPos = state.camPos || state.cam;
    if (camPos) {
      const f = state.camFwd || state.forward;
      this.setListener(camPos.x, camPos.y ?? 1.6, camPos.z, f?.x ?? 0, f?.y ?? 0, f?.z ?? -1);
    }

    const p = state.playerPos || state.player;
    if (p) {
      this._stride(dt, p, state);
      const zone = this._zoneAt(p.x, p.z);
      if (zone !== this._zone) {
        this._zone = zone;
        this.mixer?.setZone(zone);
      }
    }

    if (state.hp != null && state.maxHp) {
      this._hpRatio = clamp(state.hp / state.maxHp, 0, 1);
      if (state.hp > 0) this._dead = false;
    }
    if (state.engaged != null) {
      const floor = Math.min(1, AUDIO.heat.engagedFloor + state.engaged * AUDIO.heat.perEngaged);
      this._heatFloor = Math.max(this._heatFloor, floor);
    }
    if (state.bossPhase != null) this.bossPhase(state.bossPhase);
  }

  /** Listener pose — enables spatialization for every later one-shot. */
  setListener(x, y = 1.6, z, fx = 0, fy = 0, fz = -1) {
    if (!this.ctx || this._disposed) return;
    this._poseSeen = true;
    this._listener.x = x;
    this._listener.y = y;
    this._listener.z = z;
    this._fwd.x = fx;
    this._fwd.y = fy;
    this._fwd.z = fz;
    this.mixer.setListener(this._listener, this._fwd);
    this.emitters?.setListener(x, y, z);
  }

  /* ---- Footsteps: stride accumulation + surface derivation ---- */

  _stride(dt, p, state) {
    const hp = state.hp ?? this._hpRatio;
    if (this._dead || hp <= 0) {
      this._lastFoot = null;
      this._strideAcc = 0;
      return;
    }
    if (!this._lastFoot) {
      this._lastFoot = { x: p.x, z: p.z };
      return; // first frame: establish the origin, don't step
    }
    const dx = p.x - this._lastFoot.x;
    const dz = p.z - this._lastFoot.z;
    const d = Math.hypot(dx, dz);
    this._lastFoot.x = p.x;
    this._lastFoot.z = p.z;
    if (d <= 0) return;
    const speed = dt > 0 ? d / dt : 0;
    if (speed < AUDIO.footsteps.minSpeed) return; // idle / shuffling
    const F = AUDIO.footsteps;
    const stride = state.mounted ? F.strideGallop : speed > 6.5 ? F.strideSprint : F.strideRun;
    this._strideAcc += d;
    const now = this.ctx.currentTime;
    if (this._strideAcc >= stride && now - this._lastStepT >= F.stepCooldown) {
      this._strideAcc = Math.min(this._strideAcc - stride, stride * 0.9);
      this._lastStepT = now;
      const mat = state.mounted ? 'hoof' : this._surfaceAt(p.x, p.z);
      this._stepFlip = -this._stepFlip;
      this.footstep(mat, {
        vol: clamp(0.4 + speed * 0.07, 0.4, 1.1),
        pan: this._stepFlip * 0.25,       // walk-cycle alternation
        pos: { x: p.x, y: 0.12, z: p.z }, // spatial once the pose is wired
      });
    }
  }

  /** Ground material under (x, z) — mirrors the world layout in CONFIG. */
  _surfaceAt(x, z) {
    for (const g of CONFIG.guardians) {
      if ((x - g.x) ** 2 + (z - g.z) ** 2 < 14 * 14) return 'stone'; // arena floor
    }
    if (z < -104 && Math.abs(x) < 50) return 'stone';                 // sanctum precinct
    if (x * x + z * z < 20 * 20) return 'stone';                      // rune plaza
    if (Math.abs(x) < 5.5 && z > -115 && z < 150) return 'dirt';      // pilgrim road
    if (x * x + (z - 150) ** 2 < 18 * 18) return 'dirt';              // rise yard
    return 'grass';
  }

  /** Reverb zone under (x, z) — drives the convolver crossfade. */
  _zoneAt(x, z) {
    for (const g of CONFIG.guardians) {
      if ((x - g.x) ** 2 + (z - g.z) ** 2 < 14 * 14) return 'crypt';
    }
    if (z < -104 && Math.abs(x) < 50) return 'sanctum';
    if (x * x + z * z < 20 * 20) return 'stone';
    if (x * x + (z - 150) ** 2 < 18 * 18) return 'stone';
    return 'open';
  }

  /** Manual reverb-zone override (skips the position derivation). */
  setZone(name) {
    if (!this.ctx || this._disposed) return;
    this._zone = name;
    this.mixer.setZone(name);
  }

  /* ===================== VOICE ROUTING ===================== */

  /** Context exists, not disposed, and actually running (not suspended). */
  _ok() {
    return Boolean(this.ctx && !this._disposed && this.ctx.state === 'running');
  }

  /** Stinger dedupe: returns false when the same sound fired within ms. */
  _dedupe(key, ms) {
    const now = performance.now();
    const last = this._lastPlayed.get(key) || 0;
    if (now - last < ms) return false;
    this._lastPlayed.set(key, now);
    return true;
  }

  _bump(v) {
    this._heat = clamp(this._heat + v, 0, 1);
  }

  /**
   * Route one sound: optional spatial panner when a position is given AND
   * a camera pose has arrived (before wiring, positional calls degrade to
   * a centered bus voice). Returns the scheduled duration (0 = dropped).
   */
  _run(bus, pos, playFn, force = false) {
    if (!this._ok()) return 0;
    if (!force && this._voices >= AUDIO.voices.cap) return 0; // budget
    let dest = this.mixer.buses[bus].input;
    let panner = null;
    if (pos && this._poseSeen) {
      try {
        panner = this.mixer.makePanner(pos, bus);
        dest = panner;
      } catch {
        panner = null; // panner creation failed → centered fallback
      }
    }
    let dur = 0.3;
    try {
      dur = playFn(dest) || 0.3;
    } catch {
      /* a synthesis error must never break the game loop */
    }
    this._voices += 1;
    const ms = Math.min(8000, dur * 1000 + 120);
    setTimeout(() => {
      this._voices = Math.max(0, this._voices - 1);
      if (panner) {
        try { panner.disconnect(); } catch { /* already gone */ }
      }
    }, ms);
    return dur;
  }

  /* ===================== SFX: COMBAT ===================== */

  /** Sword swing — pass opts.vel (0..1) for a velocity-shaped whoosh. */
  swing(heavy = false, opts = {}) {
    this._bump(heavy ? AUDIO.heat.swingHeavy : AUDIO.heat.swing);
    this._run('sfx', opts.pos, (d) => SFX.swing(this.ctx, this.cache, d, {
      heavy, vel: opts.vel ?? 1,
    }));
  }

  hit(opts = {}) {
    this._bump(AUDIO.heat.hit);
    this._run('sfx', opts.pos, (d) => SFX.fleshHit(this.ctx, this.cache, d, { heavy: false }));
  }

  heavyHit(opts = {}) {
    this._bump(AUDIO.heat.hitHeavy);
    this._run('sfx', opts.pos, (d) => SFX.fleshHit(this.ctx, this.cache, d, { heavy: true }));
  }

  bladeClash(opts = {}) {
    this._bump(AUDIO.heat.clash);
    this._run('sfx', opts.pos, (d) => SFX.bladeClash(this.ctx, this.cache, d));
  }

  /** Shield guard clang. */
  block(opts = {}) {
    this._bump(AUDIO.heat.block);
    this._run('sfx', opts.pos, (d) => SFX.guardClang(this.ctx, this.cache, d));
  }

  /** Perfect parry — crystal chime, briefly ducks the ambience under it. */
  parry(opts = {}) {
    this._bump(AUDIO.heat.parry);
    this.mixer?.duckStinger(0.12, 0.5);
    this._run('sfx', opts.pos, (d) => SFX.parryChime(this.ctx, this.cache, d));
  }

  /** Riposte crunch — the punish after a stagger. */
  riposte(opts = {}) {
    this._bump(AUDIO.heat.riposte);
    this.mixer?.duckStinger(0.15, 0.6);
    this._run('sfx', opts.pos, (d) => SFX.riposteCrunch(this.ctx, this.cache, d));
  }

  /**
   * Guard break — shield/stance crushed (player stamina gone mid-guard,
   * or an enemy poise break). Woody/ceramic crack + rim rattle: distinct
   * from block()'s dull plate scrape and parry()'s bright chime.
   */
  guardBreak(opts = {}) {
    this._bump(AUDIO.heat.guardBreak);
    this._run('sfx', opts.pos, (d) => SFX.guardBreak(this.ctx, this.cache, d));
  }

  /** Hexer bolt impact — arcane sizzle + soft pop (projectile lands). */
  boltImpact(opts = {}) {
    this._bump(AUDIO.heat.boltImpact);
    this._run('sfx', opts.pos, (d) => SFX.boltImpact(this.ctx, this.cache, d));
  }

  /**
   * Backstab — the vicious critical from behind: deeper, wetter and more
   * transient-heavy than riposte(). Ducks the ambience like a riposte so
   * the beat lands.
   */
  backstab(opts = {}) {
    this._bump(AUDIO.heat.backstab);
    this.mixer?.duckStinger(0.18, 0.6);
    this._run('sfx', opts.pos, (d) => SFX.backstab(this.ctx, this.cache, d));
  }

  /** Ground shockwave (boss slams). */
  shockwave(opts = {}) {
    this._bump(AUDIO.heat.shockwave);
    this._run('sfx', opts.pos, (d) => SFX.shockwave(this.ctx, this.cache, d));
  }

  /* ===================== SFX: MOVEMENT ===================== */

  dodge(opts = {}) {
    this._bump(AUDIO.heat.dodge);
    this._run('sfx', opts.pos, (d) => SFX.dodgeWhoosh(this.ctx, this.cache, d));
  }

  jump(opts = {}) {
    this._run('sfx', opts.pos, (d) => SFX.jumpCloth(this.ctx, this.cache, d));
  }

  /**
   * Footstep by material ('stone' | 'dirt' | 'grass' | 'hoof' | 'wood').
   * opts: { vol, pan, pos } — pan alternates the walk cycle when the
   * listener pose isn't wired yet; pos localizes it once it is.
   */
  footstep(material = 'stone', opts = {}) {
    this._run('sfx', opts.pos, (d) => SFX.footstep(this.ctx, this.cache, d, material, {
      vol: opts.vol ?? 1,
      pan: opts.pan ?? 0,
    }));
  }

  /** Footstep at a world position — material + zone derived from CONFIG. */
  footstepAt(x, z, opts = {}) {
    this.footstep(this._surfaceAt(x, z), { ...opts, pos: opts.pos || { x, y: 0.12, z } });
  }

  /** Plate-armor jingle (standalone; also layered into steps/rolls). */
  armorJingle(strength = 0.5) {
    this._run('sfx', null, (d) => SFX.armorJingle(this.ctx, this.cache, d, strength));
  }

  /* ===================== SFX: PLAYER STATES ===================== */

  playerHurt(opts = {}) {
    this._bump(AUDIO.heat.hurt);
    this._run('sfx', opts.pos, (d) => SFX.playerHurt(this.ctx, this.cache, d));
  }

  heal() {
    this._run('sfx', null, (d) => SFX.estusHeal(this.ctx, this.cache, d));
  }

  /** Bonfire rest / kindle — warm flame chord, deduped against double-fires. */
  bonfire() {
    if (!this._dedupe('bonfire', AUDIO.dedupe.bonfire)) return;
    this._run('music', null, (d) => SFX.bonfireRest(this.ctx, this.cache, d), true);
  }

  lockOn(acquire = true) {
    this._run('ui', null, (d) => SFX.lockOn(this.ctx, this.cache, d, acquire));
  }

  /* ===================== SFX: ENEMIES ===================== */

  enemyDie(opts = {}) {
    this._bump(AUDIO.heat.death); // a kill visibly thins the fight
    this._run('sfx', opts.pos, (d) => SFX.enemyDie(this.ctx, this.cache, d));
  }

  /** Husk attack telegraph. */
  huskWindup(opts = {}) {
    this._bump(AUDIO.heat.windup);
    this._run('sfx', opts.pos, (d) => SFX.huskWindup(this.ctx, this.cache, d));
  }

  /**
   * Boss roar — formant voice. opts: { deep 0..1, phase, pos, big }.
   * A roar also latches the boss music layer for AUDIO.heat.roarLatch
   * seconds (roars only ever come from bosses — husks use windup).
   */
  roar(opts = {}) {
    this._bump(AUDIO.heat.roar);
    this._bossHeatT = AUDIO.heat.roarLatch;
    const phase = opts.phase ?? (this._phaseSeen || 1);
    this._run('sfx', opts.pos, (d) => SFX.bossRoar(this.ctx, this.cache, d, {
      deep: opts.deep ?? 0.35,
      phase,
      big: Boolean(opts.big),
    }));
  }

  /* ===================== SFX: WORLD / UI ===================== */

  /** Great Rune pickup — ascending bells (deduped vs the quest's own call). */
  commitPickup() {
    if (!this._dedupe('commitPickup', AUDIO.dedupe.commitPickup)) return;
    this._run('music', null, (d) => SFX.commitPickup(this.ctx, this.cache, d), true);
  }

  /** Gothic menu click (also fired by the delegated document listener). */
  uiClick() {
    this._run('ui', null, (d) => SFX.uiClick(this.ctx, this.cache, d));
  }

  /** Settings slider tick. */
  uiTick() {
    this._run('ui', null, (d) => SFX.uiTick(this.ctx, this.cache, d));
  }

  /* ===================== STINGERS ===================== */

  deathStinger() {
    if (!this._dedupe('deathStinger', AUDIO.dedupe.deathStinger)) return;
    this._dead = true;
    this._heat = 0;
    this._heatFloor = 0;
    this._bossHeatT = 0;
    this._bossLatch = false;
    this.mixer?.duckStinger(0.8, 1.6);
    this._run('music', null, (d) => SFX.deathStinger(this.ctx, this.cache, d), true);
  }

  victoryStinger() {
    if (!this._dedupe('victoryStinger', AUDIO.dedupe.victoryStinger)) return;
    this._heat = 0;
    this._heatFloor = 0;
    this._bossLatch = false;
    this.mixer?.duckStinger(0.6, 1.4);
    this._run('music', null, (d) => SFX.victoryStinger(this.ctx, this.cache, d), true);
  }

  /** All Great Runes collected — the sanctum fog gate opens. */
  gateStinger() {
    if (!this._dedupe('gateStinger', AUDIO.dedupe.gateStinger)) return;
    this._heat = 0;
    this.mixer?.duckStinger(0.7, 1.6);
    this._run('music', null, (d) => SFX.gateStinger(this.ctx, this.cache, d), true);
  }

  /** A guardian arena seals — gong + bars locking home. */
  arenaSealStinger() {
    this.mixer?.duckStinger(0.5, 1.2);
    this._run('music', null, (d) => SFX.arenaSealStinger(this.ctx, this.cache, d), true);
  }

  /** Checkpoint hint ('near') or kindle ('set'). */
  checkpointChime(kind = 'near') {
    const key = kind === 'set' ? 'checkpointSet' : 'checkpointNear';
    if (!this._dedupe(key, AUDIO.dedupe[key])) return;
    if (kind === 'set') this.mixer?.duckStinger(0.3, 0.9);
    this._run('music', null, (d) => SFX.checkpointChime(this.ctx, this.cache, d, kind), true);
  }

  levelUpStinger() {
    this.mixer?.duckStinger(0.4, 1.0);
    this._run('music', null, (d) => SFX.levelUpStinger(this.ctx, this.cache, d), true);
  }

  bossSlainStinger() {
    if (!this._dedupe('bossSlain', AUDIO.dedupe.bossSlain)) return;
    this._bossLatch = false;
    this._bossHeatT = 0;
    this._heat *= 0.4;
    this.mixer?.duckStinger(0.6, 1.4);
    this._run('music', null, (d) => SFX.bossSlainStinger(this.ctx, this.cache, d), true);
  }

  bossIntroStinger() {
    this._bossLatch = true;
    this._heat = Math.max(this._heat, 0.7);
    this.mixer?.duckStinger(0.5, 1.2);
    this._run('music', null, (d) => SFX.bossIntroStinger(this.ctx, this.cache, d), true);
  }

  /** Bonfire menu opened — a warm swell under the level-up UI. */
  bonfireMenuSwell() {
    if (!this._dedupe('bonfireMenu', 400)) return;
    this._run('music', null, (d) => {
      let total = 0;
      [146.83, 220, 293.66].forEach((f, i) => {
        total = Math.max(total, tone(this.ctx, d, {
          freq: f, dur: 1.3, type: 'triangle', vol: 0.06 - i * 0.012,
          attack: 0.35,
        }));
      });
      for (let i = 0; i < 3; i += 1) {
        noiseBurst(this.ctx, this.cache, d, {
          dur: 0.04, vol: 0.06, f0: rnd(1800, 3800), type: 'bandpass', Q: 2.5, delay: rnd(0.1, 0.7),
        });
      }
      return total;
    });
  }

  /** Pilgrim message hint ('near') or the reading panel ('read'). */
  loreChime(kind = 'read') {
    if (kind === 'near' && !this._dedupe('tutorialNear', AUDIO.dedupe.tutorialNear)) return;
    this._run('ui', null, (d) => SFX.loreChime(this.ctx, this.cache, d, kind));
  }

  /* ===================== ADAPTIVE MUSIC STATE ===================== */

  /**
   * Boss phase change. Phase ≥ 2 spikes the score: phase-2 sting, heat
   * surge and the phase-2 drum/ostinato patterns. Change-detected —
   * safe to call from a per-frame update() or a one-shot hook.
   */
  bossPhase(phase = 1) {
    if (!this.ctx || this._disposed) return;
    const p = phase >= 2 ? 2 : 1;
    const prev = this._phaseSeen || 0;
    if (p === prev) return;
    this._phaseSeen = p;
    this.music?.setPhase(p);
    if (p >= 2) {
      this._heat = Math.max(this._heat, 0.75);
      this._bossHeatT = AUDIO.heat.roarLatch;
      this.mixer?.duckStinger(0.4, 1.2);
      this.music?.sting('phase2');
    }
  }

  /** Manual combat-intensity override 0..1 (tests / special beats). */
  setCombatIntensity(v) {
    this._heat = clamp(v, 0, 1);
  }

  /** Latch the boss layer without an event (direct wiring option). */
  setBossFight(on) {
    this._bossLatch = Boolean(on);
    if (on) this._bossHeatT = Math.max(this._bossHeatT, AUDIO.heat.roarLatch);
  }

  /**
   * Engine→controller event bridge. Wire ONE call site (controller
   * handleGameEvent or an Engine onEvent wrapper) and every event in
   * the engine contract gets its sound. Direct audio calls Engine.js
   * already makes are deduped inside the stinger methods.
   */
  handleEvent(name) {
    if (!this.ctx || this._disposed) return;
    switch (name) {
      case 'playerDeath':
        this._dead = true;
        this._heat = 0;
        this._heatFloor = 0;
        this._bossHeatT = 0;
        this._bossLatch = false;
        this.deathStinger(); // deduped vs Engine's direct onDeath call
        break;
      case 'bonfireRest':
        this.bonfire();
        break;
      case 'arenaSealed':
        this._bossLatch = true;
        this._heat = Math.max(this._heat, 0.55);
        this.arenaSealStinger();
        break;
      case 'checkpointNear':
        this.checkpointChime('near');
        break;
      case 'checkpointSet':
        this.checkpointChime('set');
        break;
      case 'levelUp':
        this.levelUpStinger();
        break;
      case 'commitCollected':
        this.commitPickup(); // deduped vs CommitQuest's direct call
        break;
      case 'gateUnsealed':
        this._heat = 0;
        this.gateStinger(); // deduped vs Engine's onGateUnsealed bonfire() call
        break;
      case 'tutorialNear':
        this.loreChime('near');
        break;
      case 'tutorialRead':
        this.loreChime('read');
        break;
      case 'bossSlain':
        this.bossSlainStinger();
        break;
      case 'bonfireMenu':
        this.bonfireMenuSwell();
        break;
      case 'victory':
        this.victoryStinger(); // deduped vs Engine's direct victoryStinger
        break;
      case 'bossIntro':
        this.bossIntroStinger();
        break;
      case 'runes':
        break; // HUD polls the counter — no sound per rune tick
      default:
        break;
    }
  }

  /* ===================== AMBIENCE ===================== */

  /** Wind + sub-rumble bed, adaptive music, world emitters. Idempotent. */
  startAmbience() {
    if (!this.ctx || this._disposed) return;
    this._worldLive = true;
    this.emitters?.setEnabled(true);
    this.music?.start();
    this._scheduleGust();
    if (this.ambienceNodes) return;

    const t0 = this.ctx.currentTime;
    const A = AUDIO.ambience;

    // slow wind: looping filtered noise with a wandering band
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.cache.get(4);
    windSrc.loop = true;
    windSrc.playbackRate.value = 0.9;
    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 420;
    windFilter.Q.value = 0.6;
    const windGain = this.ctx.createGain();
    windGain.gain.value = 0.0001;
    windGain.gain.setTargetAtTime(A.windGain, t0, 2.5);
    // LFO wanders the band so the wind never sounds like a loop
    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.09;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 160;
    lfo.connect(lfoGain);
    lfoGain.connect(windFilter.frequency);

    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(this.mixer.buses.ambience.input);
    windSrc.start(t0);
    lfo.start(t0);

    // sub rumble: the kingdom breathing under your feet
    const rumbleSrc = this.ctx.createBufferSource();
    rumbleSrc.buffer = this.cache.get(4);
    rumbleSrc.loop = true;
    rumbleSrc.playbackRate.value = 0.4;
    const rumbleLp = this.ctx.createBiquadFilter();
    rumbleLp.type = 'lowpass';
    rumbleLp.frequency.value = 80;
    const rumbleGain = this.ctx.createGain();
    rumbleGain.gain.value = 0.0001;
    rumbleGain.gain.setTargetAtTime(A.rumbleGain, t0, 3.0);
    rumbleSrc.connect(rumbleLp);
    rumbleLp.connect(rumbleGain);
    rumbleGain.connect(this.mixer.buses.ambience.input);
    rumbleSrc.start(t0, 1.2);

    this.ambienceNodes = { windSrc, windFilter, windGain, lfo, lfoGain, rumbleSrc, rumbleGain };
  }

  /** Random wind gusts keep the bed alive (self-timed, loop-free). */
  _scheduleGust() {
    clearTimeout(this._gustTimer);
    if (this._disposed) return;
    const [a, b] = AUDIO.ambience.gustEvery;
    this._gustTimer = setTimeout(() => {
      if (this._worldLive && this._ok()) {
        noiseBurst(this.ctx, this.cache, this.mixer.buses.ambience.input, {
          dur: rnd(2.2, 4.0),
          vol: AUDIO.ambience.gustGain * rnd(0.7, 1.3),
          f0: rnd(300, 520),
          f1: rnd(700, 1150),
          type: 'bandpass',
          Q: 0.7,
          attack: rnd(0.8, 1.5),
        });
      }
      this._scheduleGust();
    }, rnd(a, b) * 1000);
  }

  stopAmbience() {
    if (!this.ctx || this._disposed) return;
    this._worldLive = false;
    this.emitters?.setEnabled(false);
    this.music?.stop();
    clearTimeout(this._gustTimer);
    if (!this.ambienceNodes) return;
    const t0 = this.ctx.currentTime;
    const { windSrc, windGain, lfo, rumbleSrc, rumbleGain } = this.ambienceNodes;
    windGain.gain.setTargetAtTime(0.0001, t0, 0.4);
    rumbleGain.gain.setTargetAtTime(0.0001, t0, 0.4);
    setTimeout(() => {
      for (const n of [windSrc, lfo, rumbleSrc]) {
        try { n.stop(); } catch { /* already stopped */ }
        try { n.disconnect(); } catch { /* gone */ }
      }
      try { windGain.disconnect(); } catch { /* gone */ }
      try { rumbleGain.disconnect(); } catch { /* gone */ }
    }, 1400);
    this.ambienceNodes = null;
  }

  /** Title/pause fade for the whole world bed (wired to exitToTitle). */
  setGameplayActive(on) {
    if (on) this.startAmbience();
    else this.stopAmbience();
  }

  /* ===================== SPATIAL EMITTERS ===================== */

  /**
   * Register a persistent positional source.
   * @param {string} id unique id (re-adding replaces)
   * @param {{x:number,y?:number,z:number,kind?:'fire'|'fog',gain?:number}} o
   */
  addEmitter(id, o) {
    this.emitters?.add(id, o);
  }

  moveEmitter(id, x, y, z) {
    this.emitters?.move(id, x, y, z);
  }

  removeEmitter(id) {
    this.emitters?.remove(id);
  }

  clearEmitters() {
    this.emitters?.clear();
  }

  /** Fire/brazier/fog-gate sources derived from CONFIG (zero wiring). */
  _registerDefaultEmitters() {
    const E = this.emitters;
    if (!E) return;
    // the rise bonfire + every scattered wayfire
    E.add('spawn', { x: CONFIG.bonfire.position.x, z: CONFIG.bonfire.position.z, kind: 'fire', gain: 1 });
    CONFIG.bonfires.forEach((b, i) => {
      E.add(`way_${i}`, { x: b.x, z: b.z, kind: 'fire', gain: 0.8 });
    });
    // guardian checkpoint fires sit at (g.x, g.z + 14) — same anchor Engine
    // uses to build the Bonfire objects — plus the 4 arena corner braziers
    // (mirrors SceneBuilder's [45,135,225,315]° ring at arenaBrazierRadius)
    const R = CONFIG.world.arenaBrazierRadius;
    for (const g of CONFIG.guardians) {
      E.add(`cp_${g.id}`, { x: g.x, z: g.z + 14, kind: 'fire', gain: 0.8 });
      [45, 135, 225, 315].forEach((deg, k) => {
        const a = (deg * Math.PI) / 180;
        E.add(`ab_${g.id}_${k}`, {
          x: g.x + Math.cos(a) * R,
          z: g.z + Math.sin(a) * R,
          kind: 'fire',
          gain: 0.55,
        });
      });
    }
    // road braziers — coordinate mirror of SceneBuilder.brazierPositions
    // (see the agent report: SceneBuilder should expose world.audioEmitters
    // so this list can be deleted instead of kept in sync by hand)
    const ROAD = [
      [-6.5, 136], [6.5, 136], [-7, 112], [7, 112], [-7.5, 84], [7.5, 84],
      [-7.5, 46], [7.5, 46], [-8, 14], [8, 14], [-8, -96], [8, -96],
    ];
    ROAD.forEach(([x, z], i) => E.add(`br_${i}`, { x, z, kind: 'fire', gain: 0.5 }));
    // the sanctum fog gate hums on its own
    E.add('foggate', { x: 0, y: 2.6, z: CONFIG.boss.sanctumGateZ, kind: 'fog', gain: 1 });
  }

  /* ===================== PAUSE / DISPOSE ===================== */

  /**
   * Pause menu: music fades out, ambience drops to 30%, UI stays live.
   * update() auto-clears this on the next simulation frame, so explicit
   * resume wiring is optional.
   */
  setPaused(p) {
    if (!this.ctx || this._disposed) return;
    const x = Boolean(p);
    if (this._paused === x) return;
    this._paused = x;
    this.music?.setPaused(x);
    const amb = this.mixer.buses.ambience;
    const target = x ? 0.3 : (this.busVolumes.ambience ?? 1);
    amb.vol.gain.setTargetAtTime(target, this.ctx.currentTime, 0.3);
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    clearInterval(this._timer);
    this._timer = 0;
    clearTimeout(this._gustTimer);
    for (const [type, fn, opts] of this._docListeners) {
      try { document.removeEventListener(type, fn, opts); } catch { /* gone */ }
    }
    this._docListeners = [];
    // stop the ambience bed immediately (no fade on teardown)
    if (this.ambienceNodes) {
      const { windSrc, windGain, lfo, rumbleSrc, rumbleGain } = this.ambienceNodes;
      for (const n of [windSrc, lfo, rumbleSrc]) {
        try { n.stop(); } catch { /* already stopped */ }
        try { n.disconnect(); } catch { /* gone */ }
      }
      try { windGain.disconnect(); } catch { /* gone */ }
      try { rumbleGain.disconnect(); } catch { /* gone */ }
      this.ambienceNodes = null;
    }
    this.music?.dispose();
    this.emitters?.dispose();
    this.mixer?.dispose();
    this.cache?.clear();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.mixer = null;
    this.music = null;
    this.emitters = null;
    this.cache = null;
    this._voices = 0;
    this._lastPlayed.clear();
  }
}
