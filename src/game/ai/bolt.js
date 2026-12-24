/* ============================================================
   AI — Projectiles (hexer bolts / Valkyr weave-bolts). Owned by
   agent:ashen-ai.

   A single bolt is a small self-contained object:

     spawnBolt(scene, opts) → { update(dt, player, colliders), dispose() }

   update() returns null (flying), 'hit' (player struck — the
   CALLER applies damage through player.takeDamage so parry/guard/
   i-frame rules stay in one place) or 'dead' (terrain, wall or
   lifetime — caller splices + disposes).

   Feel: soft homing (turn-limited, so sidesteps and rolls beat it —
   a bolt you cannot dodge is a bolt that feels like cheating), a
   chest-height flight path, emissive core + halo that reads at
   night without a per-bolt PointLight (lights would push scene
   materials over maxSimultaneousLights and trigger shader
   recompiles mid-fight).

   PERFORMANCE (graphics pass): a bolt used to build two spheres and
   two materials on every cast and dispose them on impact — a hexer
   pack in a long fight churned dozens of GPU buffers a minute. The
   meshes are now POOLED per scene and the materials are cached per
   colour, so casting allocates nothing and `dispose()` just parks
   the bolt for the next caster.
   ============================================================ */

import { MeshBuilder } from '@babylonjs/core';
import { terrainHeight } from '../systems/terrain.js';
import { standardMat, setEmissive } from '../core/babylonKit.js';

/** Max simultaneous bolts before the oldest is recycled. A hexer casts
 *  every few seconds and a bolt lives ~3 s; 12 is far above anything a
 *  pack or Valkyr's volley can hold at once. */
const POOL_SIZE = 12;

/* One pool per scene. WeakMap so a disposed scene's bolts are collected
   with it (the meshes themselves are freed by scene.dispose()). */
const _pools = new WeakMap();

function getPool(scene) {
  let pool = _pools.get(scene);
  if (pool) return pool;

  const materials = new Map();   // colour hex → { core, halo }
  const bolts = [];
  for (let i = 0; i < POOL_SIZE; i += 1) {
    /* ---- visuals: bright core + soft halo (one shared material each) ---- */
    const core = MeshBuilder.CreateSphere('boltCore', { diameter: 0.3, segments: 8 }, scene);
    core.isPickable = false;
    const halo = MeshBuilder.CreateSphere('boltHalo', { diameter: 0.62, segments: 8 }, scene);
    halo.isPickable = false;
    halo.parent = core; // one transform to move
    core.setEnabled(false);
    bolts.push({
      core,
      halo,
      live: false,
      state: {
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, t: 0, life: 0, dead: false,
        speed: 0, turn: 0, hitRadius: 0,
      },
    });
  }
  pool = { bolts, materials };
  _pools.set(scene, pool);
  return pool;
}

/** Materials for a bolt colour, created once and reused by every bolt. */
function materialsFor(scene, pool, color) {
  let pair = pool.materials.get(color);
  if (pair) return pair;

  const coreMat = standardMat(scene, { name: 'boltCoreMat', color: 0x0a0410, unlit: false });
  setEmissive(coreMat, color, 2.4);
  coreMat.disableLighting = true; // emissive-only — survives night fog

  const haloMat = standardMat(scene, {
    name: 'boltHaloMat', color, alpha: 0.28, unlit: true,
  });
  haloMat.disableDepthWrite = true;

  pair = { core: coreMat, halo: haloMat };
  pool.materials.set(color, pair);
  return pair;
}

/**
 * Fire a bolt. Options:
 *   x,y,z     spawn point (y ≈ caster chest height)
 *   dirX,dirZ initial direction (normalized-ish)
 *   speed     m/s          color     core colour hex
 *   damage    applied by the caller on 'hit'
 *   turn      max rad/s of homing (0 = pure straight shot)
 *   life      seconds before it fizzles
 *   hitRadius metres added to the player radius for the hit test
 */
export function spawnBolt(scene, opts = {}) {
  const {
    x = 0, y = 1.2, z = 0,
    dirX = 0, dirZ = 1,
    speed = 24,
    color = 0xb14cff,
    turn = 3.0,
    life = 3.2,
    hitRadius = 1.05,
    scale = 1,
  } = opts;

  const pool = getPool(scene);

  // Free slot, else recycle the bolt that has been flying the longest.
  let bolt = null;
  for (let i = 0; i < pool.bolts.length; i += 1) {
    const b = pool.bolts[i];
    if (!b.live) { bolt = b; break; }
    if (!bolt || b.state.t > bolt.state.t) bolt = b;
  }

  const { core, halo, state } = bolt;
  const mats = materialsFor(scene, pool, color);
  core.material = mats.core;
  halo.material = mats.halo;
  core.scaling.set(scale, scale, scale);
  halo.scaling.set(1, 1, 1);

  const len = Math.hypot(dirX, dirZ) || 1;
  state.x = x; state.y = y; state.z = z;
  state.vx = (dirX / len) * speed;
  state.vy = 0;
  state.vz = (dirZ / len) * speed;
  state.t = 0;
  state.life = life;
  state.dead = false;
  state.speed = speed;
  state.turn = turn;
  state.hitRadius = hitRadius;
  // A recycled slot invalidates every wrapper still holding it: their
  // update() reports 'dead' and their dispose() is a no-op, so an old
  // caster can never park a bolt a newer one is flying.
  bolt.gen = (bolt.gen || 0) + 1;
  const gen = bolt.gen;

  core.position.set(x, y, z);
  core.setEnabled(true);
  bolt.live = true;

  return {
    mesh: core,

    /**
     * Advance one frame. Returns 'hit' | 'dead' | null.
     * player: { position, radius? } — chest height derived from feet y.
     */
    update(dt, player, colliders) {
      if (state.dead || bolt.gen !== gen) return 'dead';
      state.t += dt;
      if (state.t >= state.life) return 'dead';

      /* ---- homing: turn the velocity toward the player's chest,
         capped at `turn` rad/s so a well-timed roll escapes ---- */
      if (state.turn > 0 && player) {
        const tx = player.position.x - state.x;
        const tz = player.position.z - state.z;
        const ty = (player.position.y ?? 0) + 1.05 - state.y;
        const dl = Math.hypot(tx, tz) || 1;
        const wantX = (tx / dl) * state.speed;
        const wantZ = (tz / dl) * state.speed;
        const wantY = Math.max(-state.speed * 0.5, Math.min(state.speed * 0.5, ty * 3));
        // Max change per frame = turn rad/s of heading ≈ turn·speed m/s
        const maxD = state.turn * state.speed * dt;
        const dvx = wantX - state.vx;
        const dvy = wantY - state.vy;
        const dvz = wantZ - state.vz;
        const dLen = Math.hypot(dvx, dvy, dvz);
        if (dLen > maxD && dLen > 1e-6) {
          const k = maxD / dLen;
          state.vx += dvx * k;
          state.vy += dvy * k;
          state.vz += dvz * k;
        } else {
          state.vx = wantX;
          state.vy = wantY;
          state.vz = wantZ;
        }
      }

      state.x += state.vx * dt;
      state.y += state.vy * dt;
      state.z += state.vz * dt;

      core.position.set(state.x, state.y, state.z);
      // Pulse the halo — sells "live magic" without extra lights
      const pulse = 1 + Math.sin(state.t * 22) * 0.18;
      halo.scaling.set(pulse, pulse, pulse);

      /* ---- impacts ---- */
      // Terrain (ground slope or a downhill it never cleared)
      const gy = terrainHeight(state.x, state.z) + 0.12;
      if (state.y <= gy) return 'dead';

      // Static colliders — big geometry only (props don't stop magic;
      // keeps bolts from dying on the braziers they fly over)
      if (colliders) {
        for (const c of colliders) {
          const r = c.r || 0;
          if (r < 1.4) continue;
          const ox = state.x - c.x;
          const oz = state.z - c.z;
          if (ox * ox + oz * oz < r * r) return 'dead';
        }
      }

      // Player hit — horizontal distance + a generous vertical band
      // (rolls stay safe: Player's dodge i-frames apply inside takeDamage)
      if (player && player.state !== 'dead') {
        const pr = player.radius ?? 0.55;
        const dx = state.x - player.position.x;
        const dz = state.z - player.position.z;
        const dy = state.y - ((player.position.y ?? 0) + 0.95);
        const reach = state.hitRadius + pr;
        if (dx * dx + dz * dz <= reach * reach && Math.abs(dy) < 1.35) {
          state.dead = true;
          return 'hit';
        }
      }
      return null;
    },

    /** Direction of travel at impact — caller feeds it to takeDamage. */
    dir() {
      const l = Math.hypot(state.vx, state.vz) || 1;
      return { x: state.vx / l, z: state.vz / l };
    },

    /** Current world position (for spatial impact SFX/VFX). */
    pos() {
      return { x: state.x, y: state.y, z: state.z };
    },

    /** Park the bolt back in the pool (was: dispose meshes + materials).
     *  A wrapper whose slot was already recycled is a no-op. */
    dispose() {
      if (bolt.gen !== gen) return;
      state.dead = true;
      bolt.live = false;
      core.setEnabled(false);
    },
  };
}
