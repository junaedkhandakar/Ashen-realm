/* ============================================================
   Bonfire — the checkpoint.
   Procedural: stone cairn, a broken sword planted
   in it, layered flame cones, flickering point
   light and rising embers. Walking into its
   radius rests: full health, full estus, and
   the respawn checkpoint for the player.
   ============================================================ */

import {
  MeshBuilder,
  ParticleSystem,
  PointLight,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import { CONFIG } from '../config.js';
import { standardMat, unlitMat, hexToColor3, canvasTexture, color4FromHex } from '../core/babylonKit.js';

/** Tiny soft orange dot used as the ember sprite (procedural only). */
function makeEmberTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  return canvasTexture(canvas, { alpha: true });
}

export class Bonfire {
  /**
   * @param {{position?: {x:number,z:number}, checkpoint?: boolean}} opts
   *   position — where the fire stands (defaults to the main bonfire)
   *   checkpoint — arena fires lit by the player with Y (set respawn)
   */
  constructor(scene, colliders, opts = {}) {
    const { x, z } = opts.position || CONFIG.bonfire.position;
    this.isCheckpoint = Boolean(opts.checkpoint);
    this._lightScale = this.isCheckpoint ? 0.65 : 1;
    this.position = new Vector3(x, 0, z);
    this.restRadius = 2.4;
    this._rested = false;
    this._surgeT = 0;
    this._scene = scene;

    const group = new TransformNode('bonfire', scene);

    const matStone = standardMat(scene, {
      name: 'bonfire_stone', color: 0x2a2d36, roughness: 0.9,
    });
    matStone.maxSimultaneousLights = 6;
    const matBlade = standardMat(scene, {
      name: 'bonfire_blade', color: 0x8a94a8, metalness: 0.8, roughness: 0.35,
    });
    matBlade.maxSimultaneousLights = 6;

    /* ---- Stone cairn ---- */
    const base = MeshBuilder.CreateCylinder('base', {
      diameterTop: 2.2, diameterBottom: 2.8, height: 0.5, tessellation: 10,
    }, scene);
    base.material = matStone;
    base.convertToFlatShadedMesh(); // low-poly faceted look
    base.position.y = 0.25;
    base.parent = group;

    const base2 = MeshBuilder.CreateCylinder('base2', {
      diameterTop: 1.6, diameterBottom: 2.0, height: 0.35, tessellation: 10,
    }, scene);
    base2.material = matStone;
    base2.convertToFlatShadedMesh();
    base2.position.y = 0.62;
    base2.parent = group;

    /* ---- Broken sword planted in the cairn ---- */
    const blade = MeshBuilder.CreateBox('blade', { width: 0.09, height: 1.5, depth: 0.03 }, scene);
    blade.material = matBlade;
    blade.position.set(0.1, 1.35, 0);
    blade.rotation.z = 0.14;
    blade.parent = group;

    const guard = MeshBuilder.CreateBox('guard', { width: 0.34, height: 0.05, depth: 0.06 }, scene);
    guard.material = matBlade;
    guard.position.set(0.02, 0.85, 0);
    guard.rotation.z = 0.14;
    guard.parent = group;

    const hilt = MeshBuilder.CreateCylinder('hilt', {
      diameterTop: 0.07, diameterBottom: 0.07, height: 0.3, tessellation: 6,
    }, scene);
    hilt.material = matStone;
    hilt.convertToFlatShadedMesh();
    hilt.position.set(-0.06, 0.68, 0);
    hilt.rotation.z = 0.14;
    hilt.parent = group;

    /* ---- Flames: layered cones, animated ---- */
    // MeshBasicMaterial → unlitMat: an unlit flame renders exactly like the
    // old basic-material flame (full-bright colour, no scene lighting).
    this._flames = [];
    const flameColors = [0xff5a1a, 0xff8a30, 0xffc060];
    for (let i = 0; i < 3; i += 1) {
      const flame = MeshBuilder.CreateCylinder('flame', {
        diameterTop: 0,
        diameterBottom: (0.52 - i * 0.13) * 2,
        height: 1.15 - i * 0.22,
        tessellation: 8,
      }, scene);
      flame.convertToFlatShadedMesh();
      flame.material = unlitMat(scene, {
        name: `bonfire_flame${i}`,
        color: flameColors[i],
        alpha: 0.85 - i * 0.18,
      });
      flame.position.y = 1.0 + i * 0.12;
      flame.parent = group;
      this._flames.push(flame);
    }

    /* ---- Flickering light ---- */
    // (budget: exactly one PointLight here — unchanged flicker logic below)
    this.light = new PointLight('bonfireLight', new Vector3(x, 1.7, z), scene);
    this.light.diffuse = hexToColor3(0xff6a2a);
    this.light.intensity = CONFIG.bonfire.lightIntensity * this._lightScale;
    this.light.range = CONFIG.bonfire.lightDistance * (this.isCheckpoint ? 0.7 : 1); // decay 2 = Babylon default falloff
    this.light.renderPriority = 60; // gameplay tier (see SceneBuilder slot budget)

    /* ---- Rising embers ---- */
    // (was THREE.Points + per-frame BufferGeometry morphing; Babylon
    // ParticleSystem owns the particle motion now. The emitter keeps the
    // ORIGINAL hierarchy: local (x, 0, z) inside the group at (x, 0, z).)
    this.emberCount = this.isCheckpoint ? 20 : 36;
    const emberNode = new TransformNode('bonfireEmbers', scene);
    emberNode.position.set(x, 0, z);
    emberNode.parent = group;
    this.emberGeo = this._makeEmberSystem(emberNode); // was THREE.BufferGeometry

    /* ---- Block bodies from walking through the cairn ---- */
    colliders.push({ x, z, r: 1.35 });

    group.position.set(x, 0, z);
    this.group = group;

    this._t = Math.random() * 10;
  }

  /**
   * Continuous ember stream tuned to the old fixed pool: rise speed
   * 0.45..0.97 (was 0.45 + (i%5)*0.13), y respawn band 0.5..3.4,
   * ~emberCount embers alive at once.
   */
  _makeEmberSystem(emitterNode) {
    const ps = new ParticleSystem('bonfireEmbers', this.emberCount, this._scene);
    ps.particleTexture = makeEmberTexture();
    ps.emitter = emitterNode;
    ps.color1 = color4FromHex(0xffa050, 0.9);
    ps.color2 = color4FromHex(0xffa050, 0.9);
    ps.minSize = 0.09;
    ps.maxSize = 0.09;
    ps.minEmitBox = new Vector3(-0.35, 0.5, -0.35);
    ps.maxEmitBox = new Vector3(0.35, 3.1, 0.35);
    // small side drift ≈ the old sin-sway
    ps.direction1 = new Vector3(-0.06, 0.45, -0.06);
    ps.direction2 = new Vector3(0.06, 0.97, 0.06);
    ps.minLifeTime = 3.0; // ~2.9 units of rise at ~0.97/s
    ps.maxLifeTime = 6.4; // ...at 0.45/s
    ps.emitRate = this.emberCount / 4.5;
    ps.start();
    return ps;
  }

  get rested() {
    return this._rested;
  }

  /** Briefly intensify the flames (a rest or kindle moment). */
  surge() {
    this._surgeT = 1.0;
  }

  update(dt) {
    this._t += dt;
    const t = this._t;

    // Flame flicker (y-spin negated for Babylon's left-handed frame)
    this._flames.forEach((f, i) => {
      const s = 1
        + Math.sin(t * (9 + i * 3) + i * 2) * 0.12
        + Math.sin(t * 23 + i * 5) * 0.05;
      f.scaling.set(1, s, 1);
      f.rotation.y -= dt * (0.6 + i * 0.35);
    });

    // Light flicker + rest surge (identical math — light budget unchanged)
    let intensity = CONFIG.bonfire.lightIntensity * this._lightScale
      * (0.9 + Math.sin(t * 11) * 0.06 + Math.sin(t * 27) * 0.04);
    if (this._surgeT > 0) {
      this._surgeT = Math.max(0, this._surgeT - dt);
      intensity *= 1 + this._surgeT * 1.8;
      const fs = 1 + this._surgeT * 0.5;
      this._flames.forEach((f) => f.scaling.scaleInPlace(fs * 0.2 + 0.8));
    }
    this.light.intensity = intensity;

    // Rising embers are simulated by the ParticleSystem (continuous loop
    // with the original rise band), so there is no per-frame morph left.
  }

  isNear(playerPosition) {
    const dx = playerPosition.x - this.position.x;
    const dz = playerPosition.z - this.position.z;
    return Math.hypot(dx, dz) < this.restRadius;
  }

  /** Rest: full health + estus. Returns true on a fresh rest. */
  tryRest(player) {
    if (this._rested || !this.isNear(player.position)) return false;
    this._rested = true;
    this._surgeT = 1.0;
    player.fullRestore();
    return true;
  }

  /** Called when the player leaves the radius — re-arms the rest. */
  playerLeft() {
    this._rested = false;
  }
}
