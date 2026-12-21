/* ============================================================
   BossValkyr — VALKYR, THE ASHEN WEAVER (Boss 2).
   Arena: South-East Megalith Sanctum (guardian anchor, see
   CONFIG.guardians — defaults to x = 84, z = 58).
   An ethereal ashen wraith gliding above the ground: hooded
   void face, tattered cloak, twin bone blades.
   Model: KayKit "Skeleton_Rogue" (CC0, hooded + cloaked,
  95 embedded animation clips incl. dodge/spellcast/awaken),
   scaled to 2.8m with a hovering offset. Twin Skeleton_Blade
   props attach to the handslot.r/l bones. ONE emissive accent:
   cyan. Procedural rig kept as load fallback.
   ============================================================ */

import {
  Vector3,
  TransformNode,
  MeshBuilder,
  Engine,
  Mesh,
} from '@babylonjs/core';
import { standardMat, unlitMat, hexToColor3 } from '../core/babylonKit.js';
import { CONFIG, PlayerState, threatMults } from '../config.js';
import { Progress } from '../systems/Progress.js';
import { loadGlbActor, loadGlbProp } from './GlbActor.js';
import { resolveCircleColliders, separateCircles } from '../systems/collision.js';

function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function easeOut(p) {
  return 1 - (1 - p) * (1 - p);
}

function easeInOut(p) {
  return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
}

/**
 * THREE-style material facade over a Babylon material so the hit-flash,
 * death-fade and phase-accent code below stays identical to the GlbActor
 * CompatMaterial API the GLB path uses (m.emissive.getHex()/setHex(),
 * m.emissiveIntensity, m.opacity, m.transparent, m.userData).
 * Idempotent — safe on shared materials.
 */
function facadeMat(m) {
  if (m._facade) return m;
  m._facade = true;
  m.userData = m.userData || {};
  m.maxSimultaneousLights = 6; // Babylon caps shader lights; scene has ~30
  m._emHex = 0;
  m._emI = 1;
  m.emissive = {
    getHex: () => m._emHex,
    setHex: (h) => {
      m._emHex = h;
      m.emissiveColor = hexToColor3(h).scale(m._emI);
    },
  };
  Object.defineProperty(m, 'emissiveIntensity', {
    get: () => m._emI,
    set: (v) => {
      m._emI = v;
      if (m._emHex) m.emissive.setHex(m._emHex);
    },
    configurable: true,
  });
  Object.defineProperty(m, 'opacity', {
    get: () => m.alpha,
    set: (v) => { m.alpha = v; },
    configurable: true,
  });
  Object.defineProperty(m, 'transparent', {
    get: () => m.alpha < 1 || m._transparent === true,
    set: (v) => {
      m._transparent = v;
      if (v) m.alphaMode = Engine.ALPHA_COMBINE;
    },
    configurable: true,
  });
  return m;
}

export class BossValkyr {
  constructor(scene, colliders, hooks = {}) {
    this.scene = scene;
    this.colliders = colliders;
    this.hooks = hooks; // { onRoar, onStrike, onTeleport, onDeath, onPhase2 }
    this.name = 'VALKYR, THE ASHEN WEAVER';

    // Vigil post comes from the guardian layout so the boss, the checkpoint
    // fire, the arena seal and the Commit orb all agree on one anchor.
    const guardian = CONFIG.guardians.find((g) => g.id === 'valkyr') || { x: 84, z: 58 };
    this.spawn = { x: guardian.x, z: guardian.z };
    this.position = new Vector3(this.spawn.x, 0, this.spawn.z);
    // Vigil facing: toward the central plaza (0,0) so the boss greets arrivals.
    this._vigilFacing = Math.atan2(-this.spawn.x, -this.spawn.z);
    this.facing = this._vigilFacing;

    // Level-scaled boss HP (CONFIG.ai.threat.bossHpPerLevel).
    this._baseMaxHealth = 280;
    this.maxHealth = Math.round(this._baseMaxHealth * threatMults(Progress.level).bossHp);
    this.health = this.maxHealth;
    this.phase = 1;
    this.dead = false;
    this.radius = 1.0;

    this.state = 'idle'; // 'idle' | 'chase' | 'windup' | 'strike' | 'teleport' | 'recover' | 'hit' | 'dead'
    this.stateT = 0;
    this._attackCount = 0;
    this._currentAttack = 'cross_scythe';
    this._strikeDidHit = false;
    this._strikeDir = { x: 0, z: 0 };
    this.flashT = 0;
    this._deathT = 0;
    this._victoryFired = false;
    this._idleT = 0;
    // Tactical state: combos, weave-teleports, delayed windups
    this._windupDelay = 0;
    this._strikeSpeed = 6.5;
    this._backstepDir = { x: 0, z: 0 };
    this._strafeSide = Math.random() < 0.5 ? -1 : 1;
    this._strafeFlipT = 1.6 + Math.random() * 2;
    this._teleported = false;

    /* ---- Procedural dark-fantasy rig — VALKYR, 2.8m ashen wraith.
       Legless hovering figure: open-bottom cone robe with a tattered
       hem ring, hooded void face, skeletal arms and twin scythes.
       No bones, no GLB. ONE emissive accent: cyan (0x06b6d4).
       (X/Y rotation terms are sign-flipped vs the Three rig — Babylon
       left-handed, see port conventions §2.) ---- */
    const root = new TransformNode('valkyr_model', scene);
    const robeMat = facadeMat(standardMat(scene, { color: 0x141c2a, roughness: 0.92, doubleSided: true }));
    const boneMat = facadeMat(standardMat(scene, { color: 0x8f98a6, roughness: 0.7 })); // ashen bone
    const steelMat = facadeMat(standardMat(scene, { color: 0x6d7787, metalness: 0.85, roughness: 0.35 }));
    const voidMat = facadeMat(unlitMat(scene, { color: 0x01030a }));
    const cyanAura = facadeMat(standardMat(scene, { color: 0x081828, roughness: 0.3 }));
    cyanAura.emissive.setHex(0x06b6d4); // Bright cyan weave
    cyanAura.emissiveIntensity = 1.4;

    /* Tall open-bottom cone robe (hovers — no legs)
       (Babylon cylinders are capped; the hem disc sits inside the
       robe and is hidden by the tatters + hover offset.) */
    const skirt = MeshBuilder.CreateCylinder('val_skirt', { diameterTop: 0, diameterBottom: 1.5, height: 1.95, tessellation: 9 }, scene);
    skirt.material = robeMat;
    skirt.position.y = 0.975;
    skirt.parent = root;

    /* Tattered hem — ring of jagged thin planes */
    const hem = new TransformNode('val_hem', scene);
    hem.position.y = 0.14;
    hem.parent = root;
    for (let i = 0; i < 10; i += 1) {
      const a = (i / 10) * Math.PI * 2;
      const len = 0.24 + (i % 3) * 0.1;
      const tatter = MeshBuilder.CreateBox('val_tatter', { width: 0.26, height: len, depth: 0.03 }, scene);
      tatter.material = robeMat;
      tatter.position.set(Math.cos(a) * 0.68, -len * 0.5 + 0.1, Math.sin(a) * 0.68);
      tatter.rotation.y = a;
      tatter.rotation.x = -0.28;
      tatter.parent = hem;
    }

    /* Torso group — leaning it sways the whole upper body */
    const torso = new TransformNode('val_torso', scene);
    torso.position.y = 1.9;
    torso.parent = root;

    const chest = MeshBuilder.CreateBox('val_chest', { width: 0.6, height: 0.72, depth: 0.36 }, scene);
    chest.material = robeMat;
    chest.position.y = 0.28;
    chest.parent = torso;
    // Cyan emissive chest-core
    const core = MeshBuilder.CreateBox('val_core', { width: 0.16, height: 0.16, depth: 0.08 }, scene);
    core.material = cyanAura;
    core.position.set(0, 0.3, 0.19);
    core.rotation.z = Math.PI / 4;
    core.parent = torso;

    /* Hood — cone shell around a dark void face + 2 ember eyes */
    const head = new TransformNode('val_head', scene);
    head.position.y = 0.78;
    head.parent = torso;
    const hood = MeshBuilder.CreateCylinder('val_hood', { diameterTop: 0, diameterBottom: 0.8, height: 0.82, tessellation: 8 }, scene);
    hood.material = robeMat;
    hood.rotation.x = -0.16; // tipped forward
    hood.parent = head;
    const face = MeshBuilder.CreateSphere('val_face', { diameter: 0.46, segments: 8 }, scene);
    face.material = voidMat;
    face.position.set(0, -0.08, 0.05);
    face.parent = head;
    for (const s of [-1, 1]) {
      const eye = MeshBuilder.CreateBox('val_eye', { width: 0.06, height: 0.035, depth: 0.03 }, scene);
      eye.material = cyanAura;
      eye.position.set(s * 0.08, -0.05, 0.24);
      eye.parent = head;
    }

    /* Skeletal arms + twin scythes */
    const mkScytheArm = (side) => {
      const arm = new TransformNode('val_arm', scene);
      arm.position.set(side * 0.48, 0.42, 0);
      arm.parent = torso;

      const upper = MeshBuilder.CreateCylinder('val_upper', { diameterTop: 0.09, diameterBottom: 0.08, height: 0.52, tessellation: 6 }, scene);
      upper.material = boneMat;
      upper.position.y = -0.26;
      upper.parent = arm;
      const fore = MeshBuilder.CreateCylinder('val_fore', { diameterTop: 0.076, diameterBottom: 0.068, height: 0.46, tessellation: 6 }, scene);
      fore.material = boneMat;
      fore.position.y = -0.74;
      fore.parent = arm;
      const hand = MeshBuilder.CreateBox('val_hand', { width: 0.09, height: 0.1, depth: 0.09 }, scene);
      hand.material = boneMat;
      hand.position.y = -1.0;
      hand.parent = arm;

      const scythe = new TransformNode('val_scythe', scene);
      scythe.position.set(0, -1.0, 0.08);
      scythe.parent = arm;

      const shaft = MeshBuilder.CreateCylinder('val_scythe_shaft', { diameterTop: 0.07, diameterBottom: 0.07, height: 1.8, tessellation: 6 }, scene);
      shaft.material = steelMat;
      shaft.position.y = -0.2;
      shaft.parent = scythe;

      // Curved blade — 3 angled thin boxes sweeping outward
      const bladeSegs = [
        { y: 0.62, x: 0.14, rz: -1.25 },
        { y: 0.78, x: 0.36, rz: -0.85 },
        { y: 0.86, x: 0.58, rz: -0.45 },
      ];
      for (const seg of bladeSegs) {
        const piece = MeshBuilder.CreateBox('val_scythe_piece', { width: 0.3, height: 0.09, depth: 0.025 }, scene);
        piece.material = steelMat;
        piece.position.set(side * seg.x, seg.y, 0);
        piece.rotation.z = side * seg.rz;
        piece.parent = scythe;
      }

      return arm;
    };

    const armL = mkScytheArm(-1);
    const armR = mkScytheArm(1);

    this.model = root;
    this.parts = { torso, head, armL, armR, skirt, hem, core };

    // Park the visual at the vigil immediately (she hovers at 0.25): _syncModel()
    // only runs from update(), which never fires in title mode, so the model
    // would otherwise sit at the world origin and stack with the other bosses.
    this.model.position.set(this.position.x, 0.25, this.position.z);
    this.model.rotation.set(0, this.facing - Math.PI, 0);
    this.cyanMaterial = cyanAura;

    // Blob shadow (flat disc on the ground)
    this.shadow = MeshBuilder.CreateDisc('valkyr_shadow', { radius: 0.85, tessellation: 20 }, scene);
    this.shadow.material = facadeMat(unlitMat(scene, { color: 0x000000, alpha: 0.55 }));
    this.shadow.material.disableDepthWrite = true;
    this.shadow.rotation.x = Math.PI / 2;
    this.shadow.position.y = 0.013;
    this.shadow.isPickable = false; // visual only — never blocks game rays

    // Every emissive-capable material joins the hit-flash + death-fade lists.
    this._mats = [];
    this.model.traverse((obj) => {
      if (!obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach((m) => {
        if (this._mats.includes(m)) return;
        m.userData.baseOpacity = m.opacity ?? 1;
        m.userData.baseEmissive = m.emissive ? m.emissive.getHex() : 0x000000;
        m.userData.baseEmissiveIntensity = m.emissiveIntensity ?? 0;
        if (!m.transparent) {
          m.transparent = true;
          m.opacity = 1;
        }
        this._mats.push(m);
      });
    });
    this._flashing = false;

    // Real rigged+animated GLB (async). Until it lands the
    // procedural rig above shows; on load failure it stays forever.
    this.glb = null;
    this._loadGlb();
  }

  /* ----------------------------------------------------------
     GLB: KayKit Skeleton_Rogue (CC0) — hooded, cloaked skeleton
     with95 embedded clips. Twin Skeleton_Blade props attach to
     handslot.r / handslot.l (authored socket convention).
     ---------------------------------------------------------- */
  _loadGlb() {
    loadGlbActor('/models/skeleton_rogue.glb', {
      scene: this.scene, // explicit target — see importAsync()
      targetHeight: 2.8, // ethereal ashen wraith
      yawOffset: 0,
      colorMultiply: { r: 0.64, g: 0.68, b: 0.8 }, // ashen, cold blue-grey
      clips: {
        idle: ['Idle_Combat', 'Idle'],
        combatIdle: ['Idle_Combat', 'Idle'],
        walk: ['Walking_B', 'Walking_A'],
        run: ['Running_B', 'Running_A'],
        attack: ['1H_Melee_Attack_Slice_Horizontal'],
        lunge: ['1H_Melee_Attack_Chop', '1H_Melee_Attack_Slice_Diagonal'],
        hit: ['Hit_B', 'Hit_A'],
        death: ['Death_B', 'Death_A'],
        dodge: ['Dodge_Backward', 'Dodge_Forward'],
        spell: ['Spellcast_Raise'],
      },
    }).then((actor) => {
      if (!actor) return; // fallback rig stays visible
      this.glb = actor;
      // Hide the procedural fallback meshes (kept as fallback).
      // (was `!actor.object.getObjectById(obj.id)` in Three — same
      // "not part of the loaded actor" membership test, via parents.)
      const isInActor = (n) => {
        for (let p = n; p; p = p.parent) if (p === actor.root) return true;
        return false;
      };
      this.model.traverse((obj) => {
        if (obj instanceof Mesh && !isInActor(obj)) obj.setEnabled(false);
      });
      actor.root.parent = this.model;
      this._mats = [];
      actor.materials.forEach((m) => {
        m.userData.baseOpacity = m.opacity ?? 1;
        if (!m.transparent) { m.transparent = true; m.opacity = 1; }
        this._mats.push(m);
      });
      this._setGlbAccent();
      actor.play('idle');
      this._attachBlades(actor);
    });
  }

  /** Twin bone blades in handslot.r / handslot.l + cyan spectral sheen. */
  async _attachBlades(actor) {
    // Blender sanitizes dots out of node names on GLB export.
    const bone = actor.object.getObjectByName('handslot.r')
      || actor.object.getObjectByName('handslotr')
      || actor.object.getObjectByName('hand_r')
      || actor.object.getObjectByName('handr');
    if (!bone) return;
    const prop = await loadGlbProp('/models/weapons/Skeleton_Blade.gltf', this.scene);
    if (!prop || !bone) return;
    prop.traverse((o) => {
      if (o instanceof Mesh) {
        o.castShadow = false; // ignored by Babylon; shadow renderList excludes props
        if (o.material) {
          // Keep the bone texture, add a faint cyan spectral edge.
          const m = facadeMat(o.material);
          m.emissive.setHex(0x06b6d4);
          m.emissiveIntensity = 0.35;
          m.transparent = true;
          m.opacity = 1;
          m.userData.baseOpacity = 1;
          m.userData.baseEmissive = 0x06b6d4;
          m.userData.baseEmissiveIntensity = 0.35;
          this._mats.push(m);
        }
      }
    });
    prop.parent = bone;
    // Twin: clone for the left hand. (Babylon clone(name) recurses by
    // default and shares materials — same as Three's clone(true).)
    const boneL = actor.object.getObjectByName('handslot.l')
      || actor.object.getObjectByName('handslotl')
      || actor.object.getObjectByName('hand_l')
      || actor.object.getObjectByName('handl');
    if (boneL && prop.clone) {
      const prop2 = prop.clone(prop.name + '_l');
      if (prop2) prop2.parent = boneL;
    }
  }

  /** Tint the rogue's eye-glow material to Valkyr's cyan accent. */
  _setGlbAccent() {
    if (!this.glb) return;
    const p2 = this.phase === 2;
    const hex = p2 ? 0x38bdf8 : 0x06b6d4;
    for (const m of this.glb.materials) {
      if (!m.emissive) continue;
      // Only accent materials that actually GLOW (non-black emissive).
      // emissiveIntensity defaults to 1 on every material, so it cannot
      // be used as the glow test — the stored base COLOR can.
      if (m.userData.baseEmissive === 0 || m.userData.baseEmissive === undefined) continue;
      const base = Math.max(m.userData.baseEmissiveIntensity ?? 1, 1);
      m.emissive.setHex(hex);
      m.emissiveIntensity = p2 ? base * 1.7 : base;
      m.userData.baseEmissive = m.emissive.getHex();
      m.userData.baseEmissiveIntensity = m.emissiveIntensity;
    }
  }

  /** Drive the GLB by state machine (called instead of _animate). */
  _animateGlb(dt) {
    const g = this.glb;
    if (!g) return;
    g.update(dt);
    switch (this.state) {
      case 'windup':
        g.play('combatIdle', { fade: 0.14 });
        break;
      case 'strike':
        g.play(this._currentAttack === 'sky_lunge' ? 'lunge' : 'attack',
          { once: true, fade: 0.05, timeScale: 1.35 });
        break;
      case 'recover':
      case 'cooldown':
        g.play('combatIdle', { fade: 0.18 });
        break;
      case 'hit':
        g.play('hit', { once: true, fade: 0.05 });
        break;
      case 'backstep':
        g.play('dodge', { once: true, fade: 0.06 });
        break;
      case 'chase': {
        const p = this.player;
        const far = p && Math.hypot(this.position.x - p.position.x, this.position.z - p.position.z) > 9;
        g.play('run', { fade: 0.18, timeScale: far ? (this.phase === 2 ? 1.35 : 1.2) : 1.05 });
        break;
      }
      default:
        if (this._returning) g.play('walk', { fade: 0.22 });
        else g.play('idle', { fade: 0.25 });
    }
  }

  _setState(s) {
    this.state = s;
    this.stateT = 0;
    if (s !== 'idle') this._deaggroT = 0;
  }

  /**
   * LEASH RETURN — when de-aggroed for >2s while more than 2.5m from the vigil
   * post, drift back to `this.spawn`. Attack AI is untouched: this only runs
   * from the `idle` branch. Returns true while it is moving.
   */
  _leashReturn(dt) {
    this._deaggroT = (this._deaggroT || 0) + dt;
    const dx = this.spawn.x - this.position.x;
    const dz = this.spawn.z - this.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 2.5 || this._deaggroT <= 2) {
      this._returning = false;
      return false;
    }
    const sp = (this.phase === 2 ? 4.2 : 3.2) * 0.8;
    this.position.x += (dx / d) * sp * dt;
    this.position.z += (dz / d) * sp * dt;
    this.facing = lerpAngle(this.facing, Math.atan2(dx, dz), Math.min(1, 8 * dt));
    this._returning = true;
    return true;
  }

  takeDamage(amount, dirX, dirZ, knockback = 0) {
    if (this.dead) return false;

    // If struck mid-weave, snap her back into the visible world
    if (!this.model.isEnabled()) {
      this.model.setEnabled(true);
      this._teleported = true;
    }

    this.health -= amount;
    this.flashT = 0.12;

    if (this.health <= 0) {
      this.health = 0;
      this.dead = true;
      this._setState('dead');
      this._deathT = 0;
      return true;
    }

    // Phase 2 transition at 50% HP
    if (this.phase === 1 && this.health <= this.maxHealth * 0.5) {
      this.phase = 2;
      this.cyanMaterial.emissive.setHex(0x38bdf8);
      this.cyanMaterial.emissiveIntensity = 2.4;
      this._setGlbAccent();
      this.hooks.onPhase2?.(this);
      this.hooks.onRoar?.();
    }

    if (amount >= 32 && this.state !== 'windup') {
      this._setState('hit');
    }
    return true;
  }

  /** Heal-punish aggro (CONFIG.ai.bossHealAggro): estus in our face ends the vigil. */
  wake() {
    if (!this.dead && this.state === 'idle') {
      this._setState('chase');
      this.hooks.onRoar?.();
    }
  }

  update(dt, player, playerRadius) {
    this.player = player;
    this.stateT += dt;
    this._idleT += dt;
    this.flashT = Math.max(0, this.flashT - dt);
    this._updateFlash();

    if (this.dead) {
      if (this.glb) {
        this.glb.update(dt);
        this.glb.play('death', { once: true, fade: 0.06, retrigger: false });
      }
      this._updateDead(dt);
      this._syncModel();
      return;
    }

    const playerDead = player.state === 'dead';
    const dx = player.position.x - this.position.x;
    const dz = player.position.z - this.position.z;
    const dist = Math.hypot(dx, dz);
    const dirX = dist > 1e-4 ? dx / dist : 0;
    const dirZ = dist > 1e-4 ? dz / dist : 0;
    const speed = this.phase === 2 ? 4.2 : 3.2;

    // Arena boundary tether — the guardian NEVER leaves its ring. Clamp
    // the body centre to sealRadius − radius so the whole boss stays
    // inside the fighting circle (was 16m — i.e. 5m PAST the barrier).
    const arenaR = CONFIG.arena.sealRadius - this.radius;
    const distFromSpawn = Math.hypot(this.position.x - this.spawn.x, this.position.z - this.spawn.z);
    if (distFromSpawn > arenaR) {
      const angle = Math.atan2(this.position.z - this.spawn.z, this.position.x - this.spawn.x);
      this.position.x = this.spawn.x + Math.cos(angle) * arenaR;
      this.position.z = this.spawn.z + Math.sin(angle) * arenaR;
    }
    // Player distance from the ARENA CENTRE: wake/leash tests ask "did
    // you step into the ring", never "are you near the boss".
    const pdArena = Math.hypot(player.position.x - this.spawn.x, player.position.z - this.spawn.z);

    // Floating hover animation
    this.model.position.y = 0.25 + Math.sin(this._idleT * 2.5) * 0.15;

    switch (this.state) {
      case 'idle':
        // Wake only when the player steps INSIDE the ring — resting at
        // a checkpoint ~14-16m out must not start the fight.
        if (!playerDead && pdArena < CONFIG.arena.sealRadius) {
          this._setState('chase');
          this.hooks.onRoar?.();
          break;
        }
        // De-aggroed: after 2s, drift back to the vigil post if we drifted.
        this._leashReturn(dt);
        break;

      case 'chase':
        // Hold aggro while the player is in the ring (the seal keeps them
        // there); step out or fall and the vigil resumes.
        if (playerDead || pdArena > CONFIG.arena.sealRadius + 1.5) {
          this._setState('idle');
          break;
        }
        this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, 8 * dt));
        this._strafeFlipT -= dt;
        if (this._strafeFlipT <= 0) {
          this._strafeFlipT = 1.8 + Math.random() * 2.2;
          this._strafeSide *= -1;
        }
        // The Ashen Weaver weaves: far away, dissolve and reappear beside prey
        if (dist > 8.5 && (this.stateT > 0.45 && Math.random() < dt * 0.8)) {
          this._teleported = false;
          this._setState('teleport');
          this.hooks.onTeleport?.();
          break;
        }
        if (dist > 3.0) {
          // Sidestep-blend approach — never a straight line
          const ax = dirX + -dirZ * this._strafeSide * 0.45;
          const az = dirZ + dirX * this._strafeSide * 0.45;
          const al = Math.hypot(ax, az) || 1;
          this.position.x += (ax / al) * speed * dt;
          this.position.z += (az / al) * speed * dt;
        } else if (this.stateT > 0.15) {
          // In reach: usually cut, sometimes drift back to re-space
          if (Math.random() < CONFIG.ai.bossBackstepChance) {
            this._backstepDir = { x: -dirX, z: -dirZ };
            this._setState('backstep');
          } else {
            this._pickAttack(dist);
          }
        }
        break;

      case 'backstep':
        this.position.x += this._backstepDir.x * 3.6 * dt;
        this.position.z += this._backstepDir.z * 3.6 * dt;
        this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, 8 * dt));
        if (this.stateT >= 0.3) {
          this._setState('chase');
        }
        break;

      case 'teleport': {
        // Dissolve into embers, re-weave flanking the player
        if (this.stateT < 0.22) {
          this.model.position.y = 0.25 + (this.stateT / 0.22) * 1.2;
          if (this.stateT > 0.1) this.model.setEnabled(false);
        } else if (!this._teleported) {
          this._teleported = true;
          const a = Math.atan2(
            player.position.x - this.position.x,
            player.position.z - this.position.z
          ) + this._strafeSide * 1.15;
          this.position.x = player.position.x - Math.sin(a) * 4.2;
          this.position.z = player.position.z - Math.cos(a) * 4.2;
          this.model.setEnabled(true);
          this.facing = Math.atan2(
            player.position.x - this.position.x,
            player.position.z - this.position.z
          );
        }
        if (this.stateT >= 0.42) {
          this._setState('chase');
        }
        break;
      }

      case 'windup': {
        const base = this._currentAttack === 'sky_lunge' ? 0.7 : 0.55;
        const windupTime = (base + this._windupDelay) * (this.phase === 2 ? 0.85 : 1);
        // Tracks for the early windup only — readable and dodgeable
        if (this.stateT < windupTime * 0.6) {
          this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, 4 * dt));
        }
        if (this.stateT >= windupTime) {
          this._strikeDidHit = false;
          this._strikeDir = { x: Math.sin(this.facing), z: Math.cos(this.facing) };
          this._strikeSpeed = this._currentAttack === 'sky_lunge' ? 9.5 : 6.5;
          this._setState('strike');
          this.hooks.onStrike?.(this._currentAttack);
        }
        break;
      }

      case 'strike': {
        // Scythe cut, or a lunging dash-thrust
        this.position.x += this._strikeDir.x * this._strikeSpeed * dt;
        this.position.z += this._strikeDir.z * this._strikeSpeed * dt;

        // Resample the hit every frame until it lands or the window closes
        // (was: one sample at 0.06s, which consumed sky_lunge's only chance
        // 0.57m into a 9.5m/s dash — the gap-close always whiffed).
        const strikeDur = this._currentAttack === 'sky_lunge' ? 0.38 : 0.24;
        if (!this._strikeDidHit && this.stateT >= 0.06 && this.stateT < strikeDur) {
          const range = this._currentAttack === 'sky_lunge' ? 4.2 : 3.4;
          const dmg = this._currentAttack === 'sky_lunge' ? 26 : 24;
          if (!playerDead && dist < range) {
            // Hit only if the cut actually faces the target (same arc test
            // as Boss/Husk) — stepping behind the weaver whiffs.
            const arc = this._currentAttack === 'sky_lunge' ? 0.5 : 1.2;
            const toPlayerAngle = Math.atan2(dirX, dirZ);
            let angleDiff = Math.abs(toPlayerAngle - this.facing) % (Math.PI * 2);
            if (angleDiff > Math.PI) angleDiff = Math.PI * 2 - angleDiff;
            if (angleDiff < arc || dist < 1.0) {
              this._strikeDidHit = true; // latch only once it connects
              const res = player.takeDamage(dmg, dirX, dirZ, 5.0);
              if (res === 'parry') {
                this._setState('hit');
                this.stateT = -0.8;
              }
            }
          }
        }
        if (this.stateT >= strikeDur) {
          this._setState('recover');
        }
        break;
      }

      case 'recover': {
        let rec = this.phase === 2 ? 0.4 : 0.65;
        // Heal-punish (CONFIG.ai): estus mid-fight cuts our recovery.
        if (this.player?.state === PlayerState.HEALING) {
          rec = Math.max(0.1, rec - CONFIG.ai.bossPunishDelay);
        }
        if (this.stateT >= rec) {
          // Combo pressure: chain a follow-up instead of resetting
          const comboChance = this.phase === 2 ? 0.55 : 0.3;
          if (!playerDead && dist < 5.5 && Math.random() < comboChance) {
            this._pickAttack(dist, true);
          } else {
            this._setState('chase');
          }
        }
        break;
      }

      case 'hit':
        if (this.stateT >= 0.3) {
          this._setState('chase');
        }
        break;

      default:
        break;
    }

    resolveCircleColliders(this.position, this.radius, this.colliders, CONFIG.arena.radius);
    if (!playerDead) {
      separateCircles(this.position, this.radius, player.position, playerRadius);
    }
    this._animate(dt);
    this._syncModel();
  }

  /** Hit flash: every emissive-capable material flares red, then restores. */
  _updateFlash() {
    const flashing = this.flashT > 0;
    if (this._flashing && !flashing) {
      // Re-apply the accent color the flash overwrote (phase-aware).
      this.cyanMaterial.emissive.setHex(this.phase === 2 ? 0x38bdf8 : 0x06b6d4);
      this.cyanMaterial.emissiveIntensity = this.phase === 2 ? 2.4 : 1.4;
    }
    this._flashing = flashing;
    for (const m of this._mats) {
      if (!m.emissive) continue;
      if (flashing) {
        m.emissive.setHex(0x9a2020);
        m.emissiveIntensity = 0.9;
      } else if (m !== this.cyanMaterial) {
        m.emissive.setHex(m.userData.baseEmissive);
        m.emissiveIntensity = m.userData.baseEmissiveIntensity;
      }
    }
  }

  _pickAttack(dist = 3, chained = false) {
    this._attackCount += 1;
    // Range-appropriate cuts — the long lunging thrust punishes mid-range
    let pool;
    if (dist > 5.5) pool = ['sky_lunge', 'sky_lunge', 'cross_scythe'];
    else if (this.phase === 2) pool = ['cross_scythe', 'cross_scythe', 'sky_lunge'];
    else pool = ['cross_scythe', 'cross_scythe'];
    this._currentAttack = pool[(Math.random() * pool.length) | 0];
    // Mixup: hold the windup to punish panic rolls
    this._windupDelay = Math.random() < 0.3 ? 0.2 + Math.random() * 0.18 : 0;
    if (chained) this._windupDelay *= 0.5; // combos come out quicker
    this._setState('windup');
  }

  _updateDead(dt) {
    this._deathT += dt;
    const p = Math.min(this._deathT / 1.8, 1);
    // The wraith unravels: topple, sink, then fade into ash.
    this.model.rotation.x = (Math.PI / 2) * easeOut(Math.min(p * 1.3, 1));
    this.model.position.y = -0.9 * easeOut(p);
    const fade = 1 - Math.max(0, (p - 0.45) / 0.55);
    for (const m of this._mats) {
      m.opacity = (m.userData.baseOpacity ?? 1) * fade;
    }
    this.shadow.material.opacity = 0.42 * fade;

    if (this._deathT >= 2.2 && !this._victoryFired) {
      this._victoryFired = true;
      this.hooks.onDeath?.(this);
    }
  }

  /** Animation — GLB path when loaded, procedural part-pivot otherwise. */
  _animate(dt) {
    if (this.glb) { this._animateGlb(dt); return; }
    const P = this.parts;
    const t = this._idleT;
    const p2 = this.phase === 2;

    // Explicit baselines so no state leaks rotation into the next
    // (X/Y rotation terms sign-flipped vs the Three rig — port conventions §2)
    P.torso.rotation.x = 0;
    P.torso.rotation.y = 0;
    P.torso.rotation.z = 0;
    P.head.rotation.x = 0;
    P.head.rotation.y = 0;

    switch (this.state) {
      case 'windup': {
        // Both scythes cross overhead — the weave tightens
        const p = Math.min(this.stateT / 0.55, 1);
        const raise = easeOut(p);
        P.armR.rotation.x = 1.8 * raise;
        P.armL.rotation.x = 1.8 * raise;
        P.armR.rotation.z = -0.8 * raise;
        P.armL.rotation.z = 0.8 * raise;
        P.torso.rotation.x = 0.12 * raise;
        break;
      }

      case 'strike': {
        // Scythe cross-cut / lunge-thrust
        const p = Math.min(this.stateT / 0.22, 1);
        const cross = easeOut(p);
        P.armR.rotation.x = 1.8 - 2.6 * cross;
        P.armL.rotation.x = 1.8 - 2.6 * cross;
        P.armR.rotation.z = -0.8 + 1.4 * cross;
        P.armL.rotation.z = 0.8 - 1.4 * cross;
        P.torso.rotation.x = -0.14 * cross;
        break;
      }

      case 'recover': {
        // Follow-through drifts back to guard
        const p = Math.min(this.stateT / 0.65, 1);
        P.armR.rotation.x = -0.8 + 1.1 * p;
        P.armL.rotation.x = -0.8 + 1.1 * p;
        P.armR.rotation.z = 0.6 - 0.9 * p;
        P.armL.rotation.z = -0.6 + 0.9 * p;
        P.torso.rotation.x = -0.14 + 0.14 * p;
        break;
      }

      case 'hit': {
        // Flinch — reels sideways under the blow
        const p = Math.max(0, 1 - this.stateT / 0.3);
        P.torso.rotation.z = 0.3 * p;
        P.torso.rotation.x = 0.15 * p;
        P.armR.rotation.x = -0.4 * p;
        P.armL.rotation.x = -0.4 * p;
        break;
      }

      case 'teleport': {
        // Arms spread wide as she unravels into embers
        const p = Math.min(this.stateT / 0.22, 1);
        P.armR.rotation.z = -1.2 * p;
        P.armL.rotation.z = 1.2 * p;
        P.armR.rotation.x = 0.5 * p;
        P.armL.rotation.x = 0.5 * p;
        break;
      }

      case 'chase':
      case 'backstep': {
        // Legless glide: she leans into the drift, hem trailing
        const rate = this.state === 'backstep' ? 5.5 : 3.4;
        const w = Math.sin(t * rate);
        P.torso.rotation.x = this.state === 'backstep' ? 0.18 - w * 0.04 : -0.14 - w * 0.05;
        P.torso.rotation.z = w * 0.07;
        P.armR.rotation.x = 0.3 - w * 0.14;
        P.armL.rotation.x = 0.3 + w * 0.14;
        P.armR.rotation.z = -0.3;
        P.armL.rotation.z = 0.3;
        break;
      }

      default: {
        if (this._returning) {
          // Leash return: drift back toward the vigil post
          const w = Math.sin(t * 3.0);
          P.torso.rotation.x = -0.1 - w * 0.04;
          P.armR.rotation.x = 0.3 - w * 0.1;
          P.armL.rotation.x = 0.3 + w * 0.1;
          P.armR.rotation.z = -0.3;
          P.armL.rotation.z = 0.3;
        } else {
          // Hovering idle: slow sway, hood drifting
          P.armR.rotation.x = 0.3 - Math.sin(t * 2.0) * 0.1;
          P.armL.rotation.x = 0.3 + Math.sin(t * 2.0) * 0.1;
          P.armR.rotation.z = -0.3;
          P.armL.rotation.z = 0.3;
          P.head.rotation.y = -Math.sin(t * 0.5) * 0.3;
        }
        break;
      }
    }

    // Core pulse — brighter in phase 2, flaring mid-cut
    const base = p2 ? 2.4 : 1.4;
    let flare = Math.sin(t * (p2 ? 5.0 : 2.5)) * (p2 ? 0.5 : 0.25);
    if (this.state === 'windup') {
      flare += easeOut(Math.min(this.stateT / 0.55, 1)) * (p2 ? 1.4 : 0.8);
    } else if (this.state === 'strike') {
      flare += 1.2;
    }
    if (!this._flashing) this.cyanMaterial.emissiveIntensity = base + flare;
  }

  _syncModel() {
    this.model.position.set(this.position.x, this.model.position.y, this.position.z);
    // Boss GLB authored -Z (offset π): face `facing` via model.rotation.y = facing − π.
    this.model.rotation.y = this.facing - Math.PI;
    this.shadow.position.set(this.position.x, 0.013, this.position.z);
  }

  reset() {
    this.position.set(this.spawn.x, 0, this.spawn.z);
    this.facing = this._vigilFacing;
    // Re-read the threat curve — the player may have leveled since last rest.
    this.maxHealth = Math.round(this._baseMaxHealth * threatMults(Progress.level).bossHp);
    this.health = this.maxHealth;
    this.phase = 1;
    this.dead = false;
    this._setState('idle');
    this._victoryFired = false;
    this._deathT = 0;
    this._windupDelay = 0;
    this._teleported = false;
    this.flashT = 0;
    this._flashing = false;
    this.model.setEnabled(true);
    this.cyanMaterial.emissive.setHex(0x06b6d4);
    this.cyanMaterial.emissiveIntensity = 1.4;
    for (const m of this._mats) {
      m.opacity = m.userData.baseOpacity ?? 1;
    }
    this.shadow.material.opacity = 0.42;
    this.model.rotation.set(0, this.facing - Math.PI, 0);
    this.model.position.set(this.position.x, 0.25, this.position.z);
    if (this.glb) {
      this.glb.stop();
      this._setGlbAccent();
      this.glb.play('idle', { fade: 0 });
    }
  }

  dispose() {
    if (this.glb) this.glb.dispose();
    this.model.traverse((obj) => {
      if (obj instanceof Mesh) obj.dispose(false, true); // covers geometry + materials
    });
    this.model.dispose();
    this.shadow.dispose(false, true);
  }
}
