/* ============================================================
   Horse — the knight's spectral steed (Elden Ring style).
   Press H: summon beneath you (mount). Press H again: dismount
   and it vanishes. No persistent follower — it exists only while
   summoned. Mount RULES (cooldown, combat states, stamina, boss
   rings, sanctum) are enforced in summon()/update() because the
   controller flips Player.mounted itself after calling us.

   Primary visual is the rigged+textured GLB "Low Poly Horse
   (Rigged)" by Yanez Designs (CC BY 4.0) at /models/horse.glb —
   auto-scaled to CONFIG.horse.height, driven by its baked stride
   sub-range while moving and a breathe/sway sub-range when still
   (the take merges idle/walk/attack, so we never loop it whole).
   If that file is missing it falls back to a procedural low-poly
   horse so the mount never disappears.

   Faces -Z at rest (same convention as the knight GLB), so
   model.rotation.y = facing - PI lines the body up with travel.
   ============================================================ */

import { MeshBuilder, TransformNode, Vector3 } from '@babylonjs/core';
import { CONFIG, PlayerState } from '../config.js';
import { standardMat } from '../core/babylonKit.js';
import { loadGlbActor } from './GlbActor.js';

export class Horse {
  constructor(scene, colliders, spawn = { x: 0, z: 0 }) {
    this.scene = scene;
    this.colliders = colliders;
    this.position = new Vector3(spawn.x, 0, spawn.z);
    this.facing = 0;
    this.mounted = false;
    this.active = false;      // summoned into the world

    // ---- Mount-rule state (agent:ashen-prog) ----
    this._rider = null;       // last player seen in update() — summon() has no player ref
    this._denyQueued = false; // a refused summon: undo the controller's unconditional mount next frame
    this._cooldownT = 0;      // seconds until the steed may be called again
    this._wasMounted = false; // detects an action-dismount (attack/heal) so the steed vanishes

    // Wrapper we move/rotate every frame (GLB or fallback is parented under it)
    this.model = new TransformNode('horse_root', scene);
    this.model.setEnabled(false);

    this.glb = null;          // GlbActor once the real model loads
    this.fallback = false;    // true once the procedural horse is built
    this._legs = [];
    this._walkPhase = 0;
    this._moving = false;

    this._loadGlb();
  }

  /* ---------------- real rigged model ---------------- */
  async _loadGlb() {
    const cfg = CONFIG.horse;
    const actor = await loadGlbActor('/models/horse.glb', {
      scene: this.scene,
      targetHeight: cfg.height,
      yawOffset: cfg.yawOffset,
      // The glTF ships ONE merged take ("Take 001"); either keyword finds it.
      clips: { walk: ['take', 'walk', 'run'], idle: ['take', 'idle'] },
    });
    if (!actor) { this._buildFallback(); return; }

    this.glb = actor;
    actor.root.parent = this.model;
    actor.root.position.set(0, 0, 0);
    // Force _animate() to start the right sub-range on the next update —
    // goToFrame() is a no-op on a stopped group (virtual sampling), so the
    // ranges in CONFIG.horse.{idleRange,walkRange} are applied via start().
    this._animRange = null;
    if (this.active) this.model.setEnabled(true);
    this._syncModel();
  }

  /* ---------------- summon / dismiss ---------------- */
  /**
   * Summon beneath the rider: appear at their spot, already mounted.
   * RULES (H contract unchanged — Engine still calls this then flips
   * Player.mounted itself, so a refusal queues `_denyQueued` and the
   * next update() undoes the mount instead of fighting the caller):
   *   • not mid-swing / mid-stagger / mid-sip / dead (no panic-mounting)
   *   • not with an empty stamina bar (the steed spares the exhausted)
   *   • never inside a sealed guardian ring or past the sanctum fog
   *     gate — the steed waits OUTSIDE the fight (arena checkpoint
   *     fires sit at g.z + 14, comfortably outside sealRadius + 1)
   *   • CONFIG.horse.summonCooldown after the last call (no H mashing)
   */
  summon(pos, facing) {
    if (this._cooldownT > 0 || !this._canMount(this._rider)) {
      this._denyQueued = true;
      return;
    }
    this.active = true;
    this.mounted = true;
    this._wasMounted = true;
    this._cooldownT = CONFIG.horse.summonCooldown;
    this.position.set(pos.x, 0, pos.z);
    this.facing = facing;
    this.model.setEnabled(true);
    this._syncModel();
  }

  /** Dismount + vanish. */
  despawn() {
    this.active = false;
    this.mounted = false;
    this._wasMounted = false;
    this.model.setEnabled(false);
  }

  /** May the rider call the steed right now? (see summon() for the why) */
  _canMount(player) {
    if (!player) return false;
    const s = player.state;
    if (
      s === PlayerState.DEAD
      || s === PlayerState.HIT
      || s === PlayerState.ATTACKING
      || s === PlayerState.HEALING
      || s === PlayerState.GUARD_BREAK
    ) return false;
    if (player.stamina <= 0) return false;
    return !this._inForbiddenZone(player.position);
  }

  /**
   * Guardian seal rings + the Sovereign's throne precinct: on foot only.
   * The precinct box is NOT the whole half-plane north of the gate — the
   * grand wall at z = -112 ends at |x| ≈ 210, so the far-north wayfire
   * (6, −254) and the north flask shard sit behind it and are reached
   * around the flanks; banning every z < gateZ would gut the steed in the
   * outer ring. Box = fog-gate line (+4 m of grace, so the wayfire at
   * gateZ+4 still allows a mount) down to just past the throne walk
   * (cliff lines end at z −170), across the walls' inner face (|x| ≤ 66
   * clears the ±42..±62 precinct rocks).
   */
  _inForbiddenZone(p) {
    const seal = CONFIG.arena.sealRadius + 1;
    for (const g of CONFIG.guardians) {
      if (Math.hypot(p.x - g.x, p.z - g.z) < seal) return true;
    }
    const gateZ = CONFIG.boss.sanctumGateZ;
    return p.z < gateZ + 4 && p.z > gateZ - 64 && Math.abs(p.x) <= 66;
  }

  /* ---------------- per-frame ---------------- */
  update(dt, player) {
    if (player) this._rider = player;
    this._cooldownT = Math.max(0, this._cooldownT - dt);

    // A refused summon must undo the controller's unconditional mount
    // even though the horse itself never activated (invisible rider
    // otherwise). Runs before the active gate on purpose.
    if (this._denyQueued) {
      this._denyQueued = false;
      if (this._rider?.mounted) this._rider.dismount();
      return;
    }

    if (!this.active) return;

    // Rule re-checks while mounted: death mid-ride, or riding INTO a
    // sealed arena / past the gate (summon was allowed outside, the
    // line is crossed later) — drop the rider and vanish.
    if (this.mounted && player) {
      if (player.state === PlayerState.DEAD || this._inForbiddenZone(player.position)) {
        player.dismount();
        this.despawn();
        return;
      }
      // Action-dismount (attack/heal from the saddle, Player._consumeActions)
      // leaves `active` true — the steed stops where it stands, then
      // vanishes on this frame so it never follows on foot.
      if (this._wasMounted && !this.mounted) {
        this.despawn();
        return;
      }
      this._wasMounted = this.mounted;
    }

    const px = this.position.x;
    const pz = this.position.z;
    if (this.mounted && player) {
      // Mirror the rider in ALL axes — y follows too so the whole mount
      // (horse + knight) jumps as one unit instead of the knight popping
      // off while the steed stays grounded.
      this.position.set(player.position.x, player.position.y, player.position.z);
      this.facing = player.facing;
    }
    // movement = how far the sync moved us this frame (the rider drives it)
    this._moving = Math.hypot(this.position.x - px, this.position.z - pz) > 1e-4;
    this._syncModel();
    this._animate(dt);
  }

  _syncModel() {
    this.model.position.set(this.position.x, this.position.y, this.position.z);
    this.model.rotation.y = this.facing - Math.PI;
  }

  _animate(dt) {
    if (this.glb) {
      const g = this.glb.animationGroups[0];
      if (g) {
        // Loop ONLY a clean sub-range of the merged take. Playing it whole
        // made the horse freeze (frames 64-80, 144-160) and flail the attack
        // (164-199) once per cycle while galloping.
        const key = this._moving ? 'walk' : 'idle';
        if (this._animRange !== key || !g.isPlaying) {
          this._animRange = key;
          const r = this._moving ? CONFIG.horse.walkRange : CONFIG.horse.idleRange;
          g.stop();
          g.start(true, this._moving ? CONFIG.horse.gallopTimeScale : 1, r[0], r[1]);
        }
      }
    } else if (this.fallback) {
      this._walkPhase += dt * (this._moving ? 13 : 2.5);
      const s = this._moving ? 0.7 : 0.05;
      const p = this._walkPhase;
      this._legs[0].rotation.x = Math.sin(p) * s;
      this._legs[1].rotation.x = Math.sin(p + 0.4) * s;
      this._legs[2].rotation.x = Math.sin(p + Math.PI) * s;
      this._legs[3].rotation.x = Math.sin(p + Math.PI + 0.4) * s;
      const bob = this._moving ? Math.abs(Math.sin(p)) * 0.05 : 0;
      this.model.position.y = this.position.y + bob;
    }
  }

  /* ---------------- procedural fallback ---------------- */
  _buildFallback() {
    if (this.fallback || this.glb) return;
    this.fallback = true;
    const scene = this.scene;
    const cfg = CONFIG.horse;
    const coat = standardMat(scene, { name: 'horse_coat', color: cfg.color, emissive: cfg.emissive, roughness: 0.8 });
    coat.maxSimultaneousLights = 6;
    const dark = standardMat(scene, { name: 'horse_mane', color: cfg.mane, emissive: cfg.emissive, roughness: 0.9 });
    dark.maxSimultaneousLights = 6;

    const box = (name, w, h, d, mat, x, y, z) => {
      const m = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
      m.material = mat; m.position.set(x, y, z); m.parent = this.model; return m;
    };

    box('horse_barrel', 0.55, 0.62, 1.95, coat, 0, 1.06, 0);
    box('horse_chest', 0.6, 0.66, 0.5, coat, 0, 1.06, -0.72);
    box('horse_rump', 0.6, 0.64, 0.55, coat, 0, 1.07, 0.72);
    const neck = box('horse_neck', 0.3, 0.82, 0.34, coat, 0, 1.5, -1.0);
    neck.rotation.x = -0.55;
    box('horse_head', 0.26, 0.3, 0.56, coat, 0, 1.86, -1.36);
    box('horse_muzzle', 0.2, 0.2, 0.26, dark, 0, 1.78, -1.64);
    box('horse_ear_l', 0.06, 0.16, 0.06, dark, -0.1, 2.04, -1.2);
    box('horse_ear_r', 0.06, 0.16, 0.06, dark, 0.1, 2.04, -1.2);
    box('horse_mane', 0.09, 0.62, 0.5, dark, 0, 1.66, -0.92);
    const tail = box('horse_tail', 0.12, 0.55, 0.12, dark, 0, 1.15, 1.05);
    tail.rotation.x = 0.5;

    this._legs = [];
    [[-0.2, -0.65], [0.2, -0.65], [-0.21, 0.65], [0.21, 0.65]].forEach(([lx, lz], i) => {
      const pivot = new TransformNode(`horse_legpivot${i}`, scene);
      pivot.position.set(lx, 0.9, lz);
      pivot.parent = this.model;
      const upper = MeshBuilder.CreateBox(`horse_leg${i}`, { width: 0.13, height: 0.44, depth: 0.15 }, scene);
      upper.material = coat; upper.position.set(0, -0.22, 0); upper.parent = pivot;
      const lower = MeshBuilder.CreateBox(`horse_shin${i}`, { width: 0.1, height: 0.42, depth: 0.11 }, scene);
      lower.material = dark; lower.position.set(0, -0.62, 0.02); lower.parent = pivot;
      this._legs.push(pivot);
    });

    if (this.active) this.model.setEnabled(true);
  }

  reset() {
    this.despawn();
    this._walkPhase = 0;
    this._cooldownT = 0;     // a fresh life may call the steed immediately
    this._denyQueued = false;
    this._rider = null;
  }

  dispose() {
    this.glb?.dispose();
    this.model?.dispose(false, false);
  }
}
