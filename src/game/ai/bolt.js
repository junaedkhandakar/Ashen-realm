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
   ============================================================ */

import { MeshBuilder } from '@babylonjs/core';
import { terrainHeight } from '../systems/terrain.js';
import { standardMat, setEmissive } from '../core/babylonKit.js';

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

  /* ---- visuals: bright core + soft halo (one shared material each) ---- */
  const core = MeshBuilder.CreateSphere('boltCore', { diameter: 0.3 * scale, segments: 8 }, scene);
  const coreMat = standardMat(scene, { name: 'boltCoreMat', color: 0x0a0410, unlit: false });
  setEmissive(coreMat, color, 2.4);
  coreMat.disableLighting = true; // emissive-only — survives night fog
  core.material = coreMat;
  core.isPickable = false;

  const halo = MeshBuilder.CreateSphere('boltHalo', { diameter: 0.62 * scale, segments: 8 }, scene);
  const haloMat = standardMat(scene, {
    name: 'boltHaloMat', color, alpha: 0.28, unlit: true,
  });
  haloMat.disableDepthWrite = true;
  halo.material = haloMat;
  halo.isPickable = false;
  halo.parent = core; // one transform to move

  const len = Math.hypot(dirX, dirZ) || 1;
  const state = {
    x, y, z,
    vx: (dirX / len) * speed,
    vy: 0,
    vz: (dirZ / len) * speed,
    t: 0,
    life,
    dead: false,
  };

  core.position.set(x, y, z);

  return {
    mesh: core,

    /**
     * Advance one frame. Returns 'hit' | 'dead' | null.
     * player: { position, radius? } — chest height derived from feet y.
     */
    update(dt, player, colliders) {
      if (state.dead) return 'dead';
      state.t += dt;
      if (state.t >= state.life) return 'dead';

      /* ---- homing: turn the velocity toward the player's chest,
         capped at `turn` rad/s so a well-timed roll escapes ---- */
      if (turn > 0 && player) {
        const tx = player.position.x - state.x;
        const tz = player.position.z - state.z;
        const ty = (player.position.y ?? 0) + 1.05 - state.y;
        const dl = Math.hypot(tx, tz) || 1;
        const wantX = (tx / dl) * speed;
        const wantZ = (tz / dl) * speed;
        const wantY = Math.max(-speed * 0.5, Math.min(speed * 0.5, ty * 3));
        // Max change per frame = turn rad/s of heading ≈ turn·speed m/s
        const maxD = turn * speed * dt;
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
        if (dx * dx + dz * dz <= (hitRadius + pr) * (hitRadius + pr) && Math.abs(dy) < 1.35) {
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

    dispose() {
      state.dead = true;
      halo.parent = null; // child first, then parent — both dispose their geometry
      halo.dispose(false, false);
      core.dispose(false, false);
      coreMat.dispose();
      haloMat.dispose();
    },
  };
}
