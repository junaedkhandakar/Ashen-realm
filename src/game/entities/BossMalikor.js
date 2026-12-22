/* ============================================================
   BossMalikor — MALIKOR, THE CORRUPTED VANGUARD (Boss 1).
   Arena: South-East Sunken Crypts (guardian anchor, see
   CONFIG.guardians — defaults to x = -84, z = 58).
   A towering 3.2m chained demon brute wielding a spiked war-mace.
   Model: Quaternius "Bestiary" Imp (CC0, sculpted + textured,
   mace/chains/collar built into the mesh) with12 embedded
   clips from the CC0 Universal Animation Library (merged into
   imp_animated.glb — exact same humanoid rig). ONE emissive
   accent: violet eyes. Procedural rig kept as load fallback.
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
import { loadGlbActor } from './GlbActor.js';
import { resolveCircleColliders, separateCircles } from '../systems/collision.js';
import { Telegraph } from '../ai/telegraph.js';
import {
  BossMemory,
  CHAIN_RULES,
  hesitationDelay,
  showBossTelegraph,
} from '../ai/bossKit.js';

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

/* ---- Malikor's moveset table (agent:ashen-ai) — telegraph shapes +
   strike numbers for every attack the state machine can pick. The
   original three attacks kept their inline ternaries; this table
   centralises those AND adds the new keys (uppercut / roar /
   chain_grab / triple_slam) with `kind` driving the ground-decal
   dispatcher (undefined → swing wedge, 'lunge' → travel strip,
   'quake' → radial circle). ---- */
const MALIKOR_MOVES = {
  mace_cleave: { damage: 22, range: 3.2, arc: 1.2, speed: 5.5, dur: 0.28 },
  slam: { damage: 34, range: 3.6, arc: 1.2, speed: 4.2, dur: 0.28 },
  charge: { damage: 28, range: 3.4, arc: 0.5, speed: 10.5, dur: 0.42, kind: 'lunge' },
  uppercut: { damage: 30, range: 3.0, arc: 0.7, speed: 6.5, dur: 0.3 },
  roar: { damage: 16, range: 4.6, arc: Math.PI, speed: 0, dur: 0.34, kind: 'quake' },
  chain_grab: { damage: 42, range: 4.2, arc: 0.45, speed: 8.5, dur: 0.5, kind: 'lunge' },
  triple_slam: { damage: 34, range: 3.6, arc: 1.2, speed: 4.2, dur: 0.28 },
};

export class BossMalikor {
  constructor(scene, colliders, hooks = {}) {
    this.scene = scene;
    this.colliders = colliders;
    this.hooks = hooks; // { onRoar, onStrike, onShockwave, onDeath, onPhase2 }
    this.name = 'MALIKOR, THE CORRUPTED VANGUARD';

    // Vigil post comes from the guardian layout so the boss, the checkpoint
    // fire, the arena seal and the Commit orb all agree on one anchor.
    const guardian = CONFIG.guardians.find((g) => g.id === 'malikor') || { x: -84, z: 58 };
    this.spawn = { x: guardian.x, z: guardian.z };
    this.position = new Vector3(this.spawn.x, 0, this.spawn.z);
    // Vigil facing: toward the central plaza (0,0) so the boss greets arrivals.
    this._vigilFacing = Math.atan2(-this.spawn.x, -this.spawn.z);
    this.facing = this._vigilFacing;

    // Level-scaled boss HP (CONFIG.ai.threat.bossHpPerLevel).
    this._baseMaxHealth = 260;
    this.maxHealth = Math.round(this._baseMaxHealth * threatMults(Progress.level).bossHp);
    this.health = this.maxHealth;
    this.phase = 1;
    this.dead = false;
    this.radius = 1.1;

    this.state = 'idle'; // 'idle' | 'chase' | 'windup' | 'strike' | 'recover' | 'hit' | 'dead'
    this.stateT = 0;
    this._attackCount = 0;
    this._currentAttack = 'mace_cleave';
    this._strikeDidHit = false;
    this._slamVfxDone = false;
    this._strikeDir = { x: 0, z: 0 };
    this.flashT = 0;
    this._deathT = 0;
    this._victoryFired = false;
    this._idleT = 0;
    // Tactical state: combos, delayed windups, spacing
    this._windupDelay = 0;
    this._strikeSpeed = 5.0;
    this._backstepDir = { x: 0, z: 0 };
    this._strafeSide = Math.random() < 0.5 ? -1 : 1;
    this._strafeFlipT = 2 + Math.random() * 2;
    // AI layer (agent:ashen-ai): player memory (heal/roll/whiff reads +
    // pressure counters) + combo-string bookkeeping for heal-punish,
    // anti-chain desync and post-string breathers.
    this._mem = new BossMemory();
    this._tg = null;         // lazy Telegraph — windup ground decals
    this._desyncT = 0;       // forced retreat flag (anti-chain-lock)
    this._breatherT = 0;     // forced pause after a full combo string
    this._slamLeft = 0;      // triple-slam remaining hits (phase 2)

    /* ---- Procedural dark-fantasy rig — MALIKOR, 3.2m corrupted knight.
       Named part pivots (torso / arm groups / legs) drive all animation;
       no bones, no GLB. ONE emissive accent: violet veins (0x7c3aed).
       (X/Y rotation terms are sign-flipped vs the Three rig — Babylon
       left-handed, see port conventions §2.) ---- */
    const root = new TransformNode('malikor_model', scene);
    const iron = facadeMat(standardMat(scene, { color: 0x1e2128, metalness: 0.75, roughness: 0.5 }));
    const ironDark = facadeMat(standardMat(scene, { color: 0x121419, metalness: 0.65, roughness: 0.6 }));
    const hornMat = facadeMat(standardMat(scene, { color: 0x3a342e, roughness: 0.85 })); // desaturated bone
    const clothMat = facadeMat(standardMat(scene, { color: 0x241f2a, roughness: 0.95, doubleSided: true }));
    const veinMat = facadeMat(standardMat(scene, { color: 0x140a1c, roughness: 0.4 }));
    veinMat.emissive.setHex(0x7c3aed); // Corrupted violet veins
    veinMat.emissiveIntensity = 1.3;

    /* Legs — hip pivots so the heavy walk cycle swings them */
    const mkLeg = (side) => {
      const hip = new TransformNode('mal_hip', scene);
      hip.position.set(side * 0.34, 1.35, 0);
      const thigh = MeshBuilder.CreateBox('mal_thigh', { width: 0.4, height: 1.0, depth: 0.46 }, scene);
      thigh.material = iron;
      thigh.position.y = -0.55;
      thigh.parent = hip;
      const greave = MeshBuilder.CreateBox('mal_greave', { width: 0.44, height: 0.6, depth: 0.5 }, scene);
      greave.material = ironDark;
      greave.position.y = -0.95;
      greave.parent = hip;
      const boot = MeshBuilder.CreateBox('mal_boot', { width: 0.48, height: 0.2, depth: 0.62 }, scene);
      boot.material = iron;
      boot.position.set(0, -1.25, 0.06);
      boot.parent = hip;
      hip.parent = root;
      return hip;
    };
    const legL = mkLeg(-1);
    const legR = mkLeg(1);

    /* Torso group — leaning it swings the whole upper body */
    const torso = new TransformNode('mal_torso', scene);
    torso.position.y = 1.35;
    torso.parent = root;

    // Broad hunched chest + belly plate
    const chest = MeshBuilder.CreateBox('mal_chest', { width: 1.5, height: 1.05, depth: 0.9 }, scene);
    chest.material = iron;
    chest.position.y = 0.55;
    chest.parent = torso;
    const belly = MeshBuilder.CreateBox('mal_belly', { width: 1.05, height: 0.7, depth: 0.8 }, scene);
    belly.material = ironDark;
    belly.position.set(0, -0.2, 0.04);
    belly.parent = torso;

    // Tattered waist plates
    for (let i = -2; i <= 2; i += 1) {
      const plate = MeshBuilder.CreateBox('mal_plate', { width: 0.32, height: 0.55, depth: 0.09 }, scene);
      plate.material = i % 2 ? clothMat : ironDark;
      plate.position.set(i * 0.3, -0.62, 0.36 - Math.abs(i) * 0.06);
      plate.rotation.x = -0.18;
      plate.rotation.z = i * 0.06;
      plate.parent = torso;
    }

    // Violet emissive vein strips across the torso
    const veinDefs = [
      { w: 0.08, h: 0.75, x: -0.32, y: 0.6, z: 0.46, rz: 0.3 },
      { w: 0.06, h: 0.6, x: 0.38, y: 0.45, z: 0.46, rz: -0.4 },
      { w: 0.6, h: 0.06, x: 0.02, y: 0.86, z: 0.46, rz: 0.05 },
      { w: 0.06, h: 0.45, x: -0.52, y: 0.3, z: 0.0, rz: 1.0 },
      { w: 0.06, h: 0.45, x: 0.52, y: 0.3, z: 0.0, rz: -1.0 },
    ];
    for (const v of veinDefs) {
      const vein = MeshBuilder.CreateBox('mal_vein', { width: v.w, height: v.h, depth: 0.05 }, scene);
      vein.material = veinMat;
      vein.position.set(v.x, v.y, v.z);
      vein.rotation.z = v.rz;
      vein.parent = torso;
    }

    // Layered pauldrons (stacked boxes + a bone spike each)
    for (const side of [-1, 1]) {
      const p1 = MeshBuilder.CreateBox('mal_pauldron1', { width: 0.62, height: 0.34, depth: 0.74 }, scene);
      p1.material = iron;
      p1.position.set(side * 0.92, 1.02, 0);
      p1.rotation.z = -side * 0.3;
      p1.parent = torso;
      const p2 = MeshBuilder.CreateBox('mal_pauldron2', { width: 0.5, height: 0.26, depth: 0.6 }, scene);
      p2.material = ironDark;
      p2.position.set(side * 1.04, 0.76, 0);
      p2.rotation.z = -side * 0.45;
      p2.parent = torso;
      const spike = MeshBuilder.CreateCylinder('mal_pauldron_spike', { diameterTop: 0, diameterBottom: 0.16, height: 0.42, tessellation: 5 }, scene);
      spike.material = hornMat;
      spike.position.set(side * 0.98, 1.32, 0);
      spike.rotation.z = -side * 0.35;
      spike.parent = torso;
    }

    /* Horned helm — 2 forward-swept cones + violet ember eye slit */
    const head = new TransformNode('mal_head', scene);
    head.position.y = 1.25;
    head.parent = torso;
    const helm = MeshBuilder.CreateBox('mal_helm', { width: 0.52, height: 0.55, depth: 0.6 }, scene);
    helm.material = iron;
    helm.parent = head;
    const jaw = MeshBuilder.CreateBox('mal_jaw', { width: 0.4, height: 0.18, depth: 0.44 }, scene);
    jaw.material = ironDark;
    jaw.position.set(0, -0.3, 0.08);
    jaw.parent = head;
    for (const s of [-1, 1]) {
      const horn = MeshBuilder.CreateCylinder('mal_horn', { diameterTop: 0, diameterBottom: 0.22, height: 0.7, tessellation: 5 }, scene);
      horn.material = hornMat;
      horn.position.set(s * 0.28, 0.18, 0.1);
      horn.rotation.z = s * 0.5;
      horn.rotation.x = 0.9; // sweep forward
      horn.parent = head;
    }
    const eyes = MeshBuilder.CreateBox('mal_eyes', { width: 0.36, height: 0.05, depth: 0.06 }, scene);
    eyes.material = veinMat;
    eyes.position.set(0, 0.02, 0.3);
    eyes.parent = head;
    // Vein crack down the helm
    const helmVein = MeshBuilder.CreateBox('mal_helm_vein', { width: 0.05, height: 0.32, depth: 0.05 }, scene);
    helmVein.material = veinMat;
    helmVein.position.set(0.16, 0.12, 0.28);
    helmVein.rotation.z = -0.3;
    helmVein.parent = head;

    /* Left arm — forearm plate + stone fist */
    const armL = new TransformNode('mal_arm_l', scene);
    armL.position.set(-0.9, 0.95, 0);
    armL.parent = torso;
    const upperL = MeshBuilder.CreateBox('mal_upper_l', { width: 0.34, height: 0.85, depth: 0.36 }, scene);
    upperL.material = iron;
    upperL.position.y = -0.42;
    upperL.parent = armL;
    const foreL = MeshBuilder.CreateBox('mal_fore_l', { width: 0.38, height: 0.55, depth: 0.4 }, scene);
    foreL.material = ironDark;
    foreL.position.y = -1.0;
    foreL.parent = armL;
    const fistL = MeshBuilder.CreateBox('mal_fist_l', { width: 0.32, height: 0.3, depth: 0.34 }, scene);
    fistL.material = iron;
    fistL.position.y = -1.38;
    fistL.parent = armL;

    /* Right arm + colossal spiked war-mace */
    const armR = new TransformNode('mal_arm_r', scene);
    armR.position.set(0.9, 0.95, 0);
    armR.parent = torso;
    const upperR = MeshBuilder.CreateBox('mal_upper_r', { width: 0.34, height: 0.85, depth: 0.36 }, scene);
    upperR.material = iron;
    upperR.position.y = -0.42;
    upperR.parent = armR;
    const foreR = MeshBuilder.CreateBox('mal_fore_r', { width: 0.38, height: 0.55, depth: 0.4 }, scene);
    foreR.material = ironDark;
    foreR.position.y = -1.0;
    foreR.parent = armR;

    const mace = new TransformNode('mal_mace', scene);
    mace.position.set(0, -0.95, 0.12);
    mace.parent = armR;
    const shaft = MeshBuilder.CreateCylinder('mal_mace_shaft', { diameterTop: 0.13, diameterBottom: 0.13, height: 1.7, tessellation: 8 }, scene);
    shaft.material = ironDark;
    shaft.position.y = -0.1;
    shaft.parent = mace;
    const maceHead = MeshBuilder.CreateCylinder('mal_mace_head', { diameterTop: 0.6, diameterBottom: 0.6, height: 0.72, tessellation: 8 }, scene);
    maceHead.material = iron;
    maceHead.position.y = -1.0;
    maceHead.parent = mace;
    // 7 ring spikes + one crown spike
    for (let i = 0; i < 7; i += 1) {
      const a = (i / 7) * Math.PI * 2;
      const spike = MeshBuilder.CreateCylinder('mal_mace_spike', { diameterTop: 0, diameterBottom: 0.17, height: 0.34, tessellation: 5 }, scene);
      spike.material = hornMat;
      spike.position.set(Math.cos(a) * 0.33, -1.0, Math.sin(a) * 0.33);
      spike.rotation.z = -Math.cos(a);
      spike.rotation.x = -Math.sin(a);
      spike.parent = mace;
    }
    const crownSpike = MeshBuilder.CreateCylinder('mal_mace_crown', { diameterTop: 0, diameterBottom: 0.2, height: 0.36, tessellation: 5 }, scene);
    crownSpike.material = hornMat;
    crownSpike.position.y = -1.5;
    crownSpike.rotation.x = -Math.PI;
    crownSpike.parent = mace;

    this.model = root;
    this.parts = { torso, head, armL, armR, legL, legR, mace, chest };

    // Park the visual at the vigil immediately: _syncModel() only runs from
    // update(), which never fires in title mode, so the model would otherwise
    // sit at the world origin and stack with the other bosses in the plaza.
    this.model.position.set(this.position.x, 0, this.position.z);
    this.model.rotation.set(0, this.facing - Math.PI, 0);
    this.flameMaterial = veinMat;

    // Blob shadow (flat disc on the ground)
    this.shadow = MeshBuilder.CreateDisc('malikor_shadow', { radius: 0.9, tessellation: 20 }, scene);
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
     GLB: Quaternius Bestiary "Imp" (CC0) with embedded
     Universal Animation Library clips. Mace + chains + spiked
     collar are part of the mesh; its one material carries the
     emissive eye-glow we recolor per phase.
     ---------------------------------------------------------- */
  _loadGlb() {
    loadGlbActor('/models/imp_animated.glb', {
      scene: this.scene, // explicit target — see importAsync()
      targetHeight: 3.2, // towering corrupted vanguard
      yawOffset: 0,
      colorMultiply: { r: 0.78, g: 0.7, b: 0.92 }, // ashen, violet-bruised red
      clips: {
        idle: ['Idle_Loop'],
        combatIdle: ['Sword_Idle', 'Idle_Loop'],
        walk: ['Walk_Loop'],
        run: ['Jog_Fwd_Loop', 'Walk_Loop'],
        sprint: ['Sprint_Loop', 'Jog_Fwd_Loop'],
        attack: ['Sword_Attack'],
        jab: ['Punch_Jab'],
        cross: ['Punch_Cross'],
        hit: ['Hit_Chest', 'Hit_Head'],
        death: ['Death01'],
        dodge: ['Roll'],
      },
    }).then((actor) => {
      if (!actor) return; // fallback rig stays visible
      this.glb = actor;
      // Hide the procedural fallback meshes (kept as fallback).
      // (was `!actor.root.getObjectById(obj.id)` in Three — same
      // "not part of the loaded actor" membership test, via parents.)
      const isInActor = (n) => {
        for (let p = n; p; p = p.parent) if (p === actor.root) return true;
        return false;
      };
      this.model.traverse((obj) => {
        if (obj instanceof Mesh && !isInActor(obj)) obj.setEnabled(false);
      });
      actor.root.parent = this.model;
      // Flash + death-fade now drive the GLB materials.
      this._mats = [];
      actor.materials.forEach((m) => {
        m.userData.baseOpacity = m.opacity ?? 1;
        if (!m.transparent) { m.transparent = true; m.opacity = 1; }
        this._mats.push(m);
      });
      this._setGlbAccent();
      actor.play('idle');
    });
  }

  /** Tint the Imp's emissive eye-glow to Malikor's violet accent. */
  _setGlbAccent() {
    if (!this.glb) return;
    const p2 = this.phase === 2;
    const hex = p2 ? 0xc026d3 : 0xa855f7;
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
        // New moveset keys map onto the closest available clip:
        // slam/triple_slam/uppercut → cross (overhead), charge/chain_grab
        // → jab (lunge), roar/mace_cleave → attack.
        g.play(
          this._currentAttack === 'slam' || this._currentAttack === 'triple_slam'
            || this._currentAttack === 'uppercut' ? 'cross'
            : this._currentAttack === 'charge' || this._currentAttack === 'chain_grab' ? 'jab'
              : 'attack',
          { once: true, fade: 0.05, timeScale: 1.1 }
        );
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
        g.play(far ? 'sprint' : 'run', { fade: 0.18, timeScale: this.phase === 2 ? 1.15 : 1 });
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
   * post, walk back to `this.spawn`. Attack AI is untouched: this only runs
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
    const sp = (this.phase === 2 ? 3.6 : 2.6) * 0.8;
    this.position.x += (dx / d) * sp * dt;
    this.position.z += (dz / d) * sp * dt;
    this.facing = lerpAngle(this.facing, Math.atan2(dx, dz), Math.min(1, 6 * dt));
    this._returning = true;
    return true;
  }

  takeDamage(amount, dirX, dirZ, knockback = 0) {
    if (this.dead) return false;

    this.health -= amount;
    this.flashT = 0.12;
    this._mem.noteHitOnUs(); // feeds the desync backstep + whiff windows

    if (this.health <= 0) {
      this.health = 0;
      this.dead = true;
      this._setState('dead');
      this._deathT = 0;
      return true;
    }

    // Phase 2 transition at 50% HP — the veins blaze brighter
    if (this.phase === 1 && this.health <= this.maxHealth * 0.5) {
      this.phase = 2;
      this.flameMaterial.emissive.setHex(0xc026d3); // Blazing violet
      this.flameMaterial.emissiveIntensity = 2.2;
      this._setGlbAccent();
      this._tg?.hide();      // a decal must not outlive the cutscene
      this._mem.ourChain = 0;
      this._breatherT = 0;
      this._desyncT = 0;
      this._slamLeft = 0;
      this.hooks.onPhase2?.(this);
      this.hooks.onRoar?.();
    }

    if (amount >= 32 && this.state !== 'windup') {
      this._tg?.hide(); // interrupted mid-telegraph — kill the decal too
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
    const speed = this.phase === 2 ? 3.6 : 2.6;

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

    // AI memory (ai/bossKit.js): edge-detect heal/roll/swing + pressure.
    this._mem.update(dt, player);

    // Anti-chain-lock desync: three unanswered hits means the player
    // owns this exchange — break off with a heavy retreat instead of
    // eating stagger #4 (souls bosses disengage when they're losing).
    if (
      !playerDead && this._mem.wantsDesync()
      && (this.state === 'chase' || this.state === 'recover')
    ) {
      this._mem.hitsOnUs = 0; // consume the trigger
      this._desyncT = 0.55;
      this._tg?.hide();
      this._backstepDir = { x: -dirX, z: -dirZ };
      this._setState('backstep');
    }

    switch (this.state) {
      case 'idle':
        // Wake only when the player steps INSIDE the ring — resting at
        // a checkpoint ~14-16m out must not start the fight.
        if (!playerDead && pdArena < CONFIG.arena.sealRadius) {
          this._setState('chase');
          this.hooks.onRoar?.();
          break;
        }
        // De-aggroed: after 2s, trudge back to the vigil post if we drifted.
        this._leashReturn(dt);
        break;

      case 'chase':
        // Hold aggro while the player is in the ring (the seal keeps them
        // there); step out or fall and the vigil resumes.
        if (playerDead || pdArena > CONFIG.arena.sealRadius + 1.5) {
          this._setState('idle');
          break;
        }
        this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, 6 * dt));
        // Arc pressure: sidestep-blend so the approach isn't a straight line
        this._strafeFlipT -= dt;
        if (this._strafeFlipT <= 0) {
          this._strafeFlipT = 2.2 + Math.random() * 2.4;
          this._strafeSide *= -1;
        }
        if (dist > 3.2) {
          // Estus punish: a visible sip turns the approach into a rush —
          // healing in the vanguard's face is never free.
          const spd = this._mem.healing ? speed * 1.5 : speed;
          const ax = dirX + -dirZ * this._strafeSide * 0.4;
          const az = dirZ + dirX * this._strafeSide * 0.4;
          const al = Math.hypot(ax, az) || 1;
          this.position.x += (ax / al) * spd * dt;
          this.position.z += (az / al) * spd * dt;
          // Out of reach: sometimes roar and leap in with the charge
          if (dist > 7 && this.stateT > 0.25 && Math.random() < dt * 1.5) {
            this._pickAttack(dist);
          }
        } else {
          // BossMemory openings (ai/bossKit.js): a visible estus sip, an
          // ending roll (i-frames gone) or a whiffed swing collapse the
          // approach delay and skip the backstep bait — punish it.
          const mem = this._mem;
          const opening = mem.healPunish(dist, 6.2)
            || mem.rollPunish(dist, 5.2)
            || mem.whiffPunish(dist, 4.7);
          if (this.stateT > (opening ? 0.05 : 0.2)) {
            // In reach: usually swing — sometimes hop back to re-space and bait
            if (!opening && Math.random() < CONFIG.ai.bossBackstepChance) {
              this._backstepDir = { x: -dirX, z: -dirZ };
              this._setState('backstep');
            } else {
              this._pickAttack(dist, false, opening);
            }
          }
        }
        break;

      case 'backstep': {
        // Heavy hop out of range while keeping eyes on the player; a
        // desync retreat (anti-chain-lock) runs longer and faster.
        const desync = this._desyncT > 0;
        const spd = desync ? 4.6 : 3.4;
        this.position.x += this._backstepDir.x * spd * dt;
        this.position.z += this._backstepDir.z * spd * dt;
        this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, 8 * dt));
        if (this.stateT >= (desync ? 0.55 : 0.32)) {
          this._desyncT = 0;
          this._setState('chase');
        }
        break;
      }

      case 'windup': {
        const base = this._windupBase();
        const p2Mult = this.phase === 2 ? 0.85 : 1;
        const windupTime = (base + this._windupDelay) * p2Mult;
        // Track during the EARLY windup only — the cut sits at 0.6×base
        // (not the delayed total), so a hesitation hold freezes tracking
        // and the swing arrives late against a dodge timed to the
        // original cadence.
        if (this.stateT < base * 0.6 * p2Mult) {
          this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, 3 * dt));
        }
        // Ground decal: swing wedge / charge strip / roar circle —
        // amber→red fill communicates danger zone AND time-to-impact.
        if (!this._tg) this._tg = new Telegraph(this.scene, 'malikorTg');
        const pulse = (Math.sin(this._idleT * 26) + 1) * 0.5;
        showBossTelegraph(this._tg, this,
          MALIKOR_MOVES[this._currentAttack] || MALIKOR_MOVES.mace_cleave,
          Math.min(this.stateT / Math.max(0.05, windupTime), 1), pulse);
        if (this.stateT >= windupTime) {
          this._strikeDidHit = false;
          this._slamVfxDone = false;
          this._strikeDir = { x: Math.sin(this.facing), z: Math.cos(this.facing) };
          this._strikeSpeed = (MALIKOR_MOVES[this._currentAttack] || MALIKOR_MOVES.mace_cleave).speed;
          this._setState('strike');
          this.hooks.onStrike?.(this._currentAttack);
          if (this._currentAttack === 'roar') this.hooks.onRoar?.(); // the roar IS the strike
        }
        break;
      }

      case 'strike': {
        const move = MALIKOR_MOVES[this._currentAttack] || MALIKOR_MOVES.mace_cleave;
        this.position.x += this._strikeDir.x * this._strikeSpeed * dt;
        this.position.z += this._strikeDir.z * this._strikeSpeed * dt;

        // Sample the hit EVERY frame until it lands (latched by
        // _strikeDidHit) or the active window ends. The old code latched
        // _strikeDidHit on the very first sample (stateT >= 0.08) and bailed —
        // so any lunging attack (charge 10.5 m/s) consumed its only sample
        // ~0.8m into the dash while still metres short of the player, and the
        // whole gap-close whiffed. Resampling each frame means the charge
        // connects the frame it actually arrives, but still hits only once.
        const strikeDur = move.dur;
        if (!this._strikeDidHit && this.stateT >= 0.08 && this.stateT < strikeDur) {
          if (!playerDead && dist < move.range + 0.5) {
            const dmg = move.damage;
            const kb = this._currentAttack === 'chain_grab' ? 10
              : this._currentAttack === 'charge' ? 7.5
                : this._currentAttack === 'roar' ? 9
                  : this._currentAttack === 'uppercut' ? 8.5
                    : 6.0;
            // Hit only if the swing actually faces the target (same arc
            // test as Boss/Husk) — rolling behind the vanguard whiffs.
            // The roar is radial (kind 'quake'): distance only, no facing.
            const toPlayerAngle = Math.atan2(dirX, dirZ);
            let angleDiff = Math.abs(toPlayerAngle - this.facing) % (Math.PI * 2);
            if (angleDiff > Math.PI) angleDiff = Math.PI * 2 - angleDiff;
            const arcOk = move.kind === 'quake' || angleDiff < move.arc || dist < 1.0;
            if (arcOk) {
              this._strikeDidHit = true; // latch only once it actually connects
              const res = player.takeDamage(dmg, dirX, dirZ, kb);
              if (res === 'parry') {
                this._tg?.hide();
                this._setState('hit');
                this.stateT = -0.8; // Staggered by player parry!
              } else if (res) {
                this._mem.noteLanded(); // string + pressure bookkeeping
              }
            }
          }
        }
        // Slam/roar shockwave vfx: slams hit the ground 2.2m ahead, the
        // roar erupts radially under Malikor himself.
        if ((this._currentAttack === 'slam' || this._currentAttack === 'triple_slam'
          || this._currentAttack === 'roar') && !this._slamVfxDone) {
          this._slamVfxDone = true;
          this.hooks.onShockwave?.(
            this._currentAttack === 'roar'
              ? new Vector3(this.position.x, 0, this.position.z)
              : new Vector3(
                this.position.x + this._strikeDir.x * 2.2,
                0,
                this.position.z + this._strikeDir.z * 2.2
              )
          );
        }
        if (this.stateT >= strikeDur) {
          // Triple-slam finisher (phase 2): slams #2 and #3 come back on
          // a short, readable beat instead of resetting to neutral —
          // _windupDelay negative shortens the gap between impacts.
          if (this._currentAttack === 'triple_slam' && this._slamLeft > 1) {
            this._slamLeft -= 1;
            this._windupDelay = -0.38; // (0.95 − 0.38) × 0.85 ≈ 0.49s beat
            this._setState('windup');
          } else {
            this._tg?.hide(); // decal dies with the swing
            // A FULL combo string (3 landed hits) forces a real breather —
            // bosses commit, then reset; they don't true-combo you down.
            if (this._mem.ourChain >= CHAIN_RULES.maxString) {
              this._breatherT = this._mem.breather();
            }
            this._setState('recover');
          }
        }
        break;
      }

      case 'recover': {
        // A missed chain-grab hangs long enough to punish — the classic
        // souls whiff window on a committed grab.
        let rec = this._currentAttack === 'chain_grab' ? 1.15
          : this.phase === 2 ? 0.55 : 0.75;
        // Heal-punish (CONFIG.ai): estus mid-fight cuts our recovery —
        // the window to punish a sip is real, like every souls boss.
        if (this.player?.state === PlayerState.HEALING) {
          rec = Math.max(0.12, rec - CONFIG.ai.bossPunishDelay);
        }
        // Forced breather after a FULL string is a floor over recovery.
        if (this.stateT >= Math.max(rec, this._breatherT)) {
          this._breatherT = 0;
          // Combo pressure: chain a quick follow-up instead of resetting —
          // but only while the string has attacks left (CHAIN_RULES).
          const comboChance = this.phase === 2 ? 0.5 : 0.28;
          if (
            !playerDead && dist < 5.2 && this._mem.canExtendString()
            && Math.random() < comboChance
          ) {
            this._pickAttack(dist, true);
          } else {
            this._mem.ourChain = 0; // string over — back to neutral
            this._tg?.hide();
            this._setState('chase');
          }
        }
        break;
      }

      case 'hit':
        if (this.stateT >= 0.35) {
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
      this.flameMaterial.emissive.setHex(this.phase === 2 ? 0xc026d3 : 0x7c3aed);
      this.flameMaterial.emissiveIntensity = this.phase === 2 ? 2.2 : 1.3;
    }
    this._flashing = flashing;
    for (const m of this._mats) {
      if (!m.emissive) continue;
      if (flashing) {
        m.emissive.setHex(0x9a2020);
        m.emissiveIntensity = 0.9;
      } else if (m !== this.flameMaterial) {
        m.emissive.setHex(m.userData.baseEmissive);
        m.emissiveIntensity = m.userData.baseEmissiveIntensity;
      }
    }
  }

  _pickAttack(dist = 3, chained = false, opening = false) {
    const mem = this._mem;
    // Anti-true-combo: never START a fresh string while the player is
    // still reeling from our last hit — hold pressure instead (an
    // in-flight string may still extend; that IS the combo).
    if (mem.ourChain === 0 && this.player?.state === PlayerState.HIT) {
      this._setState('chase');
      return;
    }
    this._attackCount += 1;
    // Pick by range so every tool gets used at its moment. Phase 2
    // adds the uppercut launcher, the roar and the triple-slam finisher.
    const p2 = this.phase === 2;
    let pool;
    if (dist > 7) pool = ['charge', 'charge', 'slam', 'chain_grab'];
    else if (dist > 4.2) pool = p2 ? ['slam', 'charge', 'roar', 'chain_grab'] : ['slam', 'charge', 'roar'];
    else pool = p2
      ? ['mace_cleave', 'mace_cleave', 'slam', 'uppercut', 'triple_slam']
      : ['mace_cleave', 'slam', 'uppercut'];
    // Estus punish: the quick vertical is the answer to a sip at
    // sword's length — fast, high, and it beats the flask animation.
    if (opening && mem.healing) pool = ['uppercut'];
    this._currentAttack = pool[(Math.random() * pool.length) | 0];
    if (this._currentAttack === 'triple_slam') this._slamLeft = 3;
    // Hesitation (ai/bossKit): variable windup holds desync dodge timing
    // from muscle memory; chained follow-ups come out quicker.
    this._windupDelay = opening ? 0 : hesitationDelay(this._windupBase(), this.phase);
    if (chained) this._windupDelay *= 0.5; // combos come out quicker
    this._setState('windup');
  }

  /**
   * Base windup per attack (agent:ashen-ai) — one table for the state
   * machine AND the hesitation draw, so a delayed swing always delays
   * against the right base number.
   */
  _windupBase() {
    switch (this._currentAttack) {
      case 'slam':
      case 'triple_slam': return 0.95;
      case 'charge': return 0.72;
      case 'chain_grab': return 0.9;
      case 'roar': return 0.8;
      case 'uppercut': return 0.5;
      default: return 0.65;
    }
  }

  _updateDead(dt) {
    this._deathT += dt;
    const p = Math.min(this._deathT / 1.8, 1);
    // The vanguard topples: tip the heavy model over, sink, then fade.
    this.model.rotation.x = (Math.PI / 2) * easeOut(Math.min(p * 1.3, 1));
    this.model.position.y = -0.9 * easeOut(p);
    const fade = 1 - Math.max(0, (p - 0.45) / 0.55);
    for (const m of this._mats) {
      m.opacity = (m.userData.baseOpacity ?? 1) * fade;
    }
    this.shadow.material.opacity = 0.45 * fade;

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
    P.head.rotation.x = 0;
    P.head.rotation.y = 0;
    P.legL.rotation.x = 0;
    P.legR.rotation.x = 0;
    P.armL.rotation.z = 0.15;
    P.armR.rotation.z = -0.15;

    switch (this.state) {
      case 'windup': {
        // Lean back, haul the mace overhead
        const p = Math.min(this.stateT / 0.8, 1);
        const raise = easeOut(p);
        P.armR.rotation.x = 0.2 + 2.4 * raise;
        P.torso.rotation.x = 0.16 * raise;
        P.armL.rotation.x = -0.3 + 0.4 * raise;
        P.legL.rotation.x = 0.12 * raise;
        P.legR.rotation.x = -0.12 * raise;
        break;
      }

      case 'strike': {
        // Mace swings forward, torso twists into the blow
        const p = Math.min(this.stateT / 0.25, 1);
        const slam = easeOut(p);
        P.armR.rotation.x = 2.6 - 3.4 * slam;
        P.torso.rotation.x = -0.2 * slam;
        P.armL.rotation.x = -0.3 + 0.6 * slam;
        break;
      }

      case 'recover': {
        // Follow-through settles back to guard
        const p = Math.min(this.stateT / 0.75, 1);
        P.armR.rotation.x = -0.8 + 1.0 * p;
        P.torso.rotation.x = -0.2 + 0.2 * p;
        P.armL.rotation.x = 0.3 - 0.6 * p;
        break;
      }

      case 'hit': {
        // Flinch — recoil under the blow
        const p = Math.max(0, 1 - this.stateT / 0.35);
        P.torso.rotation.x = 0.22 * p;
        P.armR.rotation.x = 0.2 - 0.5 * p;
        P.armL.rotation.x = -0.3 - 0.5 * p;
        P.head.rotation.x = -0.2 * p;
        break;
      }

      case 'chase':
      case 'backstep': {
        // Heavy walk cycle — quicker churn on the retreat
        const rate = this.state === 'backstep' ? 7.5 : 5.0;
        const amp = this.state === 'backstep' ? 0.6 : 0.45;
        const w = Math.sin(t * rate);
        P.legL.rotation.x = -w * amp;
        P.legR.rotation.x = w * amp;
        P.torso.rotation.x = -0.06 - w * 0.03; // hunched trudge
        P.armR.rotation.x = 0.2 - w * 0.15;
        P.armL.rotation.x = -0.3 + w * 0.15;
        break;
      }

      default: {
        if (this._returning) {
          // Leash return: trudge back to the vigil post
          const w = Math.sin(t * 4.5);
          P.legL.rotation.x = -w * 0.4;
          P.legR.rotation.x = w * 0.4;
          P.armR.rotation.x = 0.2 - w * 0.12;
          P.armL.rotation.x = -0.3 + w * 0.12;
          P.torso.rotation.x = -0.05;
        } else {
          // Idle: slow breathing bob, helm drifting
          P.armR.rotation.x = 0.2 - Math.sin(t * 1.2) * 0.05;
          P.armL.rotation.x = -0.3 - Math.cos(t * 1.1) * 0.05;
          P.torso.rotation.x = -Math.sin(t * 1.2) * 0.02;
          P.head.rotation.y = -Math.sin(t * 0.4) * 0.25;
        }
        break;
      }
    }

    // Vein pulse — brighter in phase 2, flaring mid-swing
    const base = p2 ? 2.2 : 1.3;
    let flare = Math.sin(t * (p2 ? 4.5 : 2.2)) * (p2 ? 0.5 : 0.25);
    if (this.state === 'windup') {
      flare += easeOut(Math.min(this.stateT / 0.8, 1)) * (p2 ? 1.4 : 0.8);
    } else if (this.state === 'strike') {
      flare += 1.2;
    }
    if (!this._flashing) this.flameMaterial.emissiveIntensity = base + flare;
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
    // AI layer: forget pressure counters, combo string, pending
    // backstep/breather/triple-slam and hide any live ground decal.
    this._mem.reset();
    this._tg?.hide();
    this._desyncT = 0;
    this._breatherT = 0;
    this._slamLeft = 0;
    this.flashT = 0;
    this._flashing = false;
    this.flameMaterial.emissive.setHex(0x7c3aed);
    this.flameMaterial.emissiveIntensity = 1.3;
    for (const m of this._mats) {
      m.opacity = m.userData.baseOpacity ?? 1;
    }
    this.shadow.material.opacity = 0.45;
    this.model.setEnabled(true);
    this.model.rotation.set(0, this.facing - Math.PI, 0);
    this.model.position.set(this.position.x, 0, this.position.z);
    if (this.glb) {
      this.glb.stop();
      this._setGlbAccent();
      this.glb.play('idle', { fade: 0 });
    }
  }

  dispose() {
    this._tg?.dispose(); // windup ground decals + shared material
    this._tg = null;
    if (this.glb) this.glb.dispose();
    this.model.traverse((obj) => {
      if (obj instanceof Mesh) obj.dispose(false, true); // covers geometry + materials
    });
    this.model.dispose();
    this.shadow.dispose(false, true);
  }
}
