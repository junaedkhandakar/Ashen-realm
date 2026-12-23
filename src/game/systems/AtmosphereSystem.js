/* ============================================================
   AtmosphereSystem — layered night ambience that follows the player.

   Three pooled particle systems, each riding an axis-aligned emit box
   centered on the player (one reference write per frame — no per-frame
   allocation):

     • ash motes   — cold grey cinders drifting down out of the dark
                     (the original layer, unchanged in spirit),
     • embers      — warm sparks rising off the ground, the fire-lit
                     counterpoint to the falling ash,
     • ground mist — huge, slow, near-transparent wisps hugging the
                     floor so the world feels damp and low-lit.

   Layer counts come from the graphics tier (graphicsConfig.atmosphere
   = { embers, mist }): 'low' never constructs this system at all,
   'medium' runs roughly half density, 'high' everything. prefers-
   reduced-motion calms all three (fewer particles, slower drift) —
   they are ambient motion, not gameplay. Every system is disposed by
   dispose(); scene.dispose() releases the shared sprite textures.
   ============================================================ */

import { ParticleSystem, Vector3 } from '@babylonjs/core';
import { CONFIG } from '../config.js';
import { canvasTexture, color4FromHex } from '../core/babylonKit.js';

/** Soft radial mote sprite (procedural only) — tinted per layer by
 *  color1/color2, so one canvas shape serves ash, embers and mist. */
function makeMoteTexture(name) {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.5)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  const tex = canvasTexture(canvas, { alpha: true });
  tex.name = name;
  return tex;
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

export class AtmosphereSystem {
  /**
   * @param {BABYLON.Scene} scene
   * @param {() => {x:number,y:number,z:number}|null} getTarget player-position getter
   * @param {{embers:number, mist:number}} tier particle counts from the
   *   active graphics profile (graphics/graphicsConfig.js)
   */
  constructor(scene, getTarget, tier = null) {
    const cfg = CONFIG.atmosphere;
    this._getTarget = getTarget;
    // Key Engine compares against to decide whether a quality change
    // actually needs a rebuild (see Engine._syncAtmosphere).
    this.tierKey = `${tier?.embers ?? 150}:${tier?.mist ?? 14}`;

    const reduced = prefersReducedMotion();
    const drift = reduced ? cfg.reducedMotionFactor : 1;
    const countScale = reduced ? cfg.reducedMotionFactor : 1;

    // Density dial: 'high' (embers 150) = full cfg.motes ash field,
    // 'medium' (embers 70) ≈ half. Clamped so a future tier can't zero
    // the base layer while the system still exists.
    const density = tier ? Math.min(1, Math.max(0.3, tier.embers / 150)) : 1;
    const ashCount = Math.max(40, Math.round(cfg.motes * density * countScale));
    const emberCount = Math.max(0, Math.round((tier?.embers ?? 150) * countScale));
    const mistCount = Math.max(0, Math.round((tier?.mist ?? 14) * (reduced ? 0.5 : 1)));

    this._layers = [];

    /* ---- Layer 1: falling ash motes (original behaviour, retuned) ---- */
    const ash = new ParticleSystem('ashMotes', ashCount, scene);
    ash.particleTexture = makeMoteTexture('ashMotes_tex');
    const B = cfg.boxRadius;
    ash.minEmitBox = new Vector3(-B, 1.2, -B);
    ash.maxEmitBox = new Vector3(B, cfg.height, B);
    ash.color1 = color4FromHex(0x9aa2b0, 0.40);   // cold ash
    ash.color2 = color4FromHex(0xc79a68, 0.34);   // a few warm cinders
    ash.colorDead = color4FromHex(0x6a7080, 0);
    ash.minSize = cfg.minSize;
    ash.maxSize = cfg.maxSize;
    ash.minLifeTime = 7;
    ash.maxLifeTime = 15;
    ash.emitRate = ashCount / 11;    // ≈ `count` motes alive at once
    ash.direction1 = new Vector3(-cfg.wind, -cfg.fallSpeed, -cfg.wind * 0.4);
    ash.direction2 = new Vector3(cfg.wind, -cfg.fallSpeed * 0.45, cfg.wind * 0.4);
    ash.gravity = new Vector3(0, -0.015, 0);
    ash.minEmitPower = drift;
    ash.maxEmitPower = drift;
    ash.updateSpeed = 0.012;
    ash.start();
    this._layers.push(ash);
    this._ps = ash;   // legacy alias (dispose + follow target)

    /* ---- Layer 2: rising embers — warm sparks lifting off the ground ----
       Opposite direction to the ash (up, not down) and additive, so they
       read as fire-lit cinders carried on the heat. Emit box sits low:
       the player walks THROUGH them instead of under them. */
    if (emberCount > 0) {
      const embers = new ParticleSystem('risingEmbers', emberCount, scene);
      embers.particleTexture = makeMoteTexture('risingEmbers_tex');
      embers.blendMode = ParticleSystem.BLENDMODE_ADD;
      const EB = B * 0.75;
      embers.minEmitBox = new Vector3(-EB, 0.1, -EB);
      embers.maxEmitBox = new Vector3(EB, 4.5, EB);
      embers.color1 = color4FromHex(0xffb066, 0.85);
      embers.color2 = color4FromHex(0xff7a2e, 0.6);
      embers.colorDead = color4FromHex(0x8a2f10, 0);
      embers.minSize = 0.035;
      embers.maxSize = 0.11;
      embers.minLifeTime = 4;
      embers.maxLifeTime = 9;
      embers.emitRate = emberCount / 6;
      // Up with a lateral sway — `fallSpeed` inverted = buoyant drift.
      embers.direction1 = new Vector3(-cfg.wind * 1.6, cfg.fallSpeed * 2.4, -cfg.wind);
      embers.direction2 = new Vector3(cfg.wind * 1.6, cfg.fallSpeed * 4.2, cfg.wind);
      embers.gravity = new Vector3(0, 0.05, 0);   // keeps them climbing
      embers.minEmitPower = drift;
      embers.maxEmitPower = drift * 1.8;
      embers.updateSpeed = 0.014;
      embers.addColorGradient(0, color4FromHex(0xffc07a, 0.9));
      embers.addColorGradient(1, color4FromHex(0x8a2f10, 0));
      embers.start();
      this._layers.push(embers);
    }

    /* ---- Layer 3: ground-mist wisps — big, slow, barely-there ----
       Normal (not additive) blending: fog must GREY the scene, not glow
       in it. Sizes in metres — these are 5-12m clouds hugging the floor,
       drifting a fraction of a metre per second. */
    if (mistCount > 0) {
      const mist = new ParticleSystem('groundMist', mistCount, scene);
      mist.particleTexture = makeMoteTexture('groundMist_tex');
      const MB = B * 1.1;
      mist.minEmitBox = new Vector3(-MB, 0.05, -MB);
      mist.maxEmitBox = new Vector3(MB, 2.6, MB);
      mist.color1 = color4FromHex(0x8fa2c4, 0.075);
      mist.color2 = color4FromHex(0x5f6f92, 0.05);
      mist.colorDead = color4FromHex(0x39415a, 0);
      mist.minSize = 5;
      mist.maxSize = 12;
      mist.minLifeTime = 14;
      mist.maxLifeTime = 26;
      mist.emitRate = mistCount / 18;
      mist.direction1 = new Vector3(-cfg.wind * 0.5, 0.01, -cfg.wind * 0.3);
      mist.direction2 = new Vector3(cfg.wind * 0.5, 0.05, cfg.wind * 0.3);
      mist.gravity = Vector3.Zero();
      mist.minEmitPower = drift * 0.4;
      mist.maxEmitPower = drift * 0.8;
      mist.updateSpeed = 0.008;   // slow crawl — mist never hurries
      mist.addColorGradient(0, color4FromHex(0x8fa2c4, 0));
      mist.addColorGradient(0.35, color4FromHex(0x8fa2c4, 0.075));
      mist.addColorGradient(1, color4FromHex(0x39415a, 0));
      mist.start();
      this._layers.push(mist);
    }
  }

  update() {
    // The emit boxes are relative to `emitter`; player.position is mutated
    // in place each frame, so recentering every layer is one write each.
    const p = this._getTarget?.();
    if (!p) return;
    for (let i = 0; i < this._layers.length; i += 1) {
      this._layers[i].emitter = p;
    }
  }

  dispose() {
    // Each layer owns its own sprite texture; ParticleSystem.dispose()
    // releases it, and scene.dispose() is a harmless second pass.
    for (let i = 0; i < this._layers.length; i += 1) {
      this._layers[i].dispose();
    }
    this._layers = [];
    this._ps = null;
  }
}
