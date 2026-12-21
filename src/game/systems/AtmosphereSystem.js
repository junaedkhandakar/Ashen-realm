/* ============================================================
   AtmosphereSystem — global drifting ash & cinders.
   One ParticleSystem lives in an axis-aligned box that follows
   the player, so the mote field tracks the camera without ever
   allocating per frame. Pure ambience: no gameplay effect, no
   lights, one draw call. All counts/speeds in CONFIG.atmosphere.
   ============================================================ */

import { ParticleSystem, Vector3 } from '@babylonjs/core';
import { CONFIG } from '../config.js';
import { canvasTexture, color4FromHex } from '../core/babylonKit.js';

/** Soft grey mote sprite (procedural only). */
function makeMoteTexture() {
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
  return canvasTexture(canvas, { alpha: true });
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

export class AtmosphereSystem {
  /**
   * @param {BABYLON.Scene} scene
   * @param {() => {x:number,y:number,z:number}|null} getTarget player-position getter
   */
  constructor(scene, getTarget) {
    const cfg = CONFIG.atmosphere;
    this._getTarget = getTarget;
    // prefers-reduced-motion: fewer motes, slower drift — they are ambient
    // motion, not gameplay, so calming them is the whole point.
    const reduced = prefersReducedMotion();
    const count = Math.max(40, Math.round(cfg.motes * (reduced ? cfg.reducedMotionFactor : 1)));
    const drift = reduced ? cfg.reducedMotionFactor : 1;

    this._ps = new ParticleSystem('ashMotes', count, scene);
    this._ps.particleTexture = makeMoteTexture();
    const B = cfg.boxRadius;
    this._ps.minEmitBox = new Vector3(-B, 1.2, -B);
    this._ps.maxEmitBox = new Vector3(B, cfg.height, B);
    this._ps.color1 = color4FromHex(0x9aa2b0, 0.40);   // cold ash
    this._ps.color2 = color4FromHex(0xc79a68, 0.34);   // a few warm cinders
    this._ps.colorDead = color4FromHex(0x6a7080, 0);
    this._ps.minSize = cfg.minSize;
    this._ps.maxSize = cfg.maxSize;
    this._ps.minLifeTime = 7;
    this._ps.maxLifeTime = 15;
    this._ps.emitRate = count / 11;    // ≈ `count` motes alive at once
    this._ps.direction1 = new Vector3(-cfg.wind, -cfg.fallSpeed, -cfg.wind * 0.4);
    this._ps.direction2 = new Vector3(cfg.wind, -cfg.fallSpeed * 0.45, cfg.wind * 0.4);
    this._ps.gravity = new Vector3(0, -0.015, 0);
    this._ps.minEmitPower = drift;
    this._ps.maxEmitPower = drift;
    this._ps.updateSpeed = 0.012;
    this._ps.start();
  }

  update() {
    // The emit box is relative to `emitter`; player.position is mutated in
    // place each frame, so keeping the reference centered is one write.
    const p = this._getTarget?.();
    if (p) this._ps.emitter = p;
  }

  dispose() {
    this._ps.dispose();
  }
}
