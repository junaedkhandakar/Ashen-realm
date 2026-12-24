/* ============================================================
   Boss — THE HOLLOW SOVEREIGN (final).
   A colossal crowned figure guarding the northern sanctum.
   Deterministic design:
     • Phase transition fires exactly at 50% health.
     • Attack selection is a fixed rotation (swipe → thrust
       → slam, + spin in phase 2).
     • Every attack has a readable windup telegraph.
     • Strikes sample a single hit (range + arc).
     • Super-armor: only heavy hits stagger, never out of
       windup or the phase transition.
   INTRO: a cinematic dolly while the name plate shows.
   DEATH: collapse + ember burst, then victory.
   Model: KayKit "Skeleton_Warrior" (CC0, horned helm + cloak,
   95 embedded clips incl. Skeletons_Awaken_* intro and the full
   2H sword set), scaled to 3.6m with a Skeleton_Axe prop on the
   handslot.r bone. Four orbiting soul-debris shards kept as VFX.
   Procedural rig (BossModel.js) kept as load fallback.
   ============================================================ */

import {
  Color3,
  Engine,
  Mesh,
  MeshBuilder,
  ParticleSystem,
  Vector3,
} from '@babylonjs/core';
import { CONFIG, BossState, PlayerState, threatMults } from '../config.js';
import { Progress } from '../systems/Progress.js';
import { createBossModel } from './BossModel.js';
import { loadGlbActor, loadGlbProp } from './GlbActor.js';
import { resolveCircleColliders, separateCircles } from '../systems/collision.js';
import { color3ToHex, color4FromHex, glowDotTexture, hexToColor3, unlitMat } from '../core/babylonKit.js';
import { terrainHeight } from '../systems/terrain.js';
import { Telegraph } from '../ai/telegraph.js';
import {
  BossMemory,
  CHAIN_RULES,
  BOSS_MOVESETS,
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

/* ---------------- THREE-style material facade ----------------
   GlbActor materials already expose this surface (CompatMaterial).
   The procedural rig + the glTF axe prop use raw Babylon materials,
   so we augment them IN PLACE with the same Three-style API the
   phase/flash/death-fade code reads: m.emissive.getHex()/setHex(),
   m.emissiveIntensity, m.opacity, m.transparent, m.userData,
   m.color.getHex()/setHex(). Idempotent; returns the same object,
   so identity checks (m !== this.emberMaterial) keep working. */
function compatMaterial(m) {
  if (!m || m._compat) return m;
  m._compat = true;
  m.userData = m.userData || {};
  const ec = m.emissiveColor;
  m._emHex = ec && (ec.r || ec.g || ec.b) ? color3ToHex(ec) : 0;
  m._emissiveI = 1;
  m.emissive = {
    getHex: () => m._emHex,
    setHex: (h) => {
      m._emHex = h;
      m.emissiveColor = hexToColor3(h).scale(m._emissiveI);
    },
    clone() {
      const h = m._emHex;
      return { getHex: () => h, setHex: (x) => m.emissive.setHex(x) };
    },
  };
  m.color = {
    getHex: () => color3ToHex(m.diffuseColor || new Color3(0, 0, 0)),
    setHex: (h) => { m.diffuseColor = hexToColor3(h); },
  };
  Object.defineProperty(m, 'emissiveIntensity', {
    configurable: true,
    get() { return m._emissiveI; },
    set(v) {
      m._emissiveI = v;
      m.emissiveColor = hexToColor3(m._emHex).scale(v);
    },
  });
  Object.defineProperty(m, 'opacity', {
    configurable: true,
    get() { return m.alpha ?? 1; },
    set(v) { m.alpha = v; },
  });
  Object.defineProperty(m, 'transparent', {
    configurable: true,
    get() { return (m.alpha ?? 1) < 1 || m._transparent === true; },
    set(v) {
      m._transparent = v;
      if (v) m.alphaMode = Engine.ALPHA_COMBINE;
    },
  });
  return m;
}

/* GLB specs per champion — the sovereign keeps its KayKit skeleton; the
   outer-belt champions reuse the remaining CC0 rigs (giant/demon, clips
   verified: idle/walk/run/attack/hit/death all present). Bare clip
   keywords work everywhere: GlbActor strips `Armature|` prefixes before
   matching (pass 1 = exact bare name). */
const GLB_SPECS = {
  sovereign: {
    model: '/models/skeleton_warrior.glb',
    targetHeight: 3.6, // colossal crowned colossus
    colorMultiply: { r: 0.9, g: 0.88, b: 0.92 }, // cold desaturated bone
    clips: {
      idle: ['Idle_Combat', 'Idle'],
      combatIdle: ['Idle_Combat', 'Idle'],
      walk: ['Walking_A', 'Walking_B'],
      run: ['Running_A', 'Running_B'],
      intro: ['Skeletons_Awaken_Standing', 'Skeletons_Awaken_Floor'],
      roar: ['Spellcast_Raise'],
      attackSwipe: ['2H_Melee_Attack_Slice'],
      attackStab: ['2H_Melee_Attack_Stab'],
      attackSlam: ['2H_Melee_Attack_Chop'],
      attackSpin: ['2H_Melee_Attack_Spin'],
      hit: ['Hit_A', 'Hit_B'],
      death: ['Death_A', 'Death_B'],
      dodge: ['Dodge_Backward', 'Dodge_Left'],
    },
  },
  colossus: {
    model: '/models/giant.glb',
    targetHeight: 4.4,
    colorMultiply: { r: 0.78, g: 0.88, b: 1.0 }, // glacial blue-grey
    clips: {
      idle: ['Idle'],
      combatIdle: ['Idle'],
      walk: ['Walk'],
      run: ['Run'],
      intro: ['Idle'],
      roar: ['Idle'],
      attackSwipe: ['Attack'],
      attackStab: ['Attack'],
      attackSlam: ['Attack'],
      attackSpin: ['Attack'],
      hit: ['HitRecieve'],
      death: ['Death'],
    },
  },
  herald: {
    model: '/models/demon.glb',
    targetHeight: 3.5,
    colorMultiply: { r: 1.0, g: 0.74, b: 0.6 }, // ruddy infernal hide
    clips: {
      idle: ['Idle'],
      combatIdle: ['Idle'],
      walk: ['Walk'],
      run: ['Run'],
      intro: ['Idle'],
      roar: ['Weapon'],
      attackSwipe: ['Punch'],
      attackStab: ['Punch'],
      attackSlam: ['Weapon'],
      attackSpin: ['Punch'],
      hit: ['HitReact'],
      death: ['Death'],
      dodge: ['Duck'],
    },
  },
};

export class Boss {
  constructor(scene, colliders, spawn, hooks = {}, opts = {}) {
    this.scene = scene;
    this.colliders = colliders;
    this.spawn = { ...spawn };
    this.hooks = hooks; // { onRoar, onPhaseTransition, onStrike, onDeath }
    // Per-champion stat block: tether defaults -> CONFIG.boss -> opts.stats.
    // 'gate' tether (Sovereign) clamps to the sanctum gate line; arena
    // champions pass tetherMode:'arena' and get a radial leash instead.
    this.cfg = {
      tetherZ: CONFIG.boss.sanctumGateZ - 4,
      gateTetherZ: CONFIG.boss.sanctumGateZ - 2,
      tetherMode: 'gate',
      ...CONFIG.boss,
      ...(opts.stats || {}),
    };
    this.glbKey = this.cfg.glbKey || 'sovereign';
    // AI moveset merge (ai/bossKit.js): config stays authoritative for
    // every attack it defines; these only ADD the lunge/sweep/quake
    // kinds, which ride the existing strike/hit/vfx hooks unchanged.
    this.cfg.attacks = { ...this.cfg.attacks, ...(BOSS_MOVESETS[this.glbKey] || {}) };
    this.name = this.cfg.name;
    // Hitbox radius for the player's melee (CombatSystem reads target.radius,
    // else a 0.6 fallback that made the 4.4m Colossus feel paper-thin).
    this.radius = this.cfg.radius;

    const model = createBossModel(scene);
    this.model = model.root;
    this.parts = model.parts;
    this.shards = model.shards || [];
    this.emberMaterial = model.emberMaterial;
    this.eyeMaterial = model.eyeMaterial;

    // Blob shadow
    this.shadow = MeshBuilder.CreateDisc('boss_shadow', { radius: 0.85, tessellation: 22 }, scene);
    const shadowMat = unlitMat(scene, { color: 0x000000, alpha: 0.55, doubleSided: true });
    shadowMat.disableDepthWrite = true; // depthWrite: false
    this.shadow.material = shadowMat;
    this.shadow.rotation.x = Math.PI / 2; // was -Math.PI/2 (flat disc, §2)
    this.shadow.position.y = 0.013;

    this.position = new Vector3(spawn.x, 0, spawn.z);
    this.facing = Math.atan2(-spawn.x, -spawn.z);
    this.state = BossState.IDLE;
    this.stateT = 0;

    // Park the visual at the dais immediately: _syncModel() only runs from
    // update(), which never fires in title mode, so the model would otherwise
    // sit at the world origin and stack with every other boss in the plaza.
    this.model.position.set(this.position.x, 0, this.position.z);
    this.model.rotation.set(0, this.facing - Math.PI, 0);

    // Level-scaled boss HP (CONFIG.ai.threat.bossHpPerLevel — gentler curve
    // than grunts: fights stretch, they don't become sponges).
    this.maxHealth = Math.round(this.cfg.maxHealth * threatMults(Progress.level).bossHp);
    this.health = this.maxHealth;          // HUD boss bar reads health/maxHealth
    this.phase = 1;
    this.dead = false;
    // Combat gate: the engine flips this when the intro cinematic fires,
    // so the Sovereign keeps its vigil until the intro has played.
    this.started = false;

    this._attackCount = 0;
    this._currentAttack = null;
    this._strikeDidHit = false;
    this._strikeDir = { x: 0, z: 0 };
    this._spinOffset = 0;
    this.flashT = 0;
    this._flashing = false;
    this._deathT = 0;
    this._victoryFired = false;
    this._burst = null;
    this._burstVel = null;
    this._burstT = 0;
    this._idleT = 0;
    // Tactical state: combos, arc-approach, delayed windups
    this._windupDelay = 0;
    this._strafeSide = Math.random() < 0.5 ? -1 : 1;
    this._strafeFlipT = 1.8 + Math.random() * 2;
    // AI layer (agent:ashen-ai): player memory (heal/roll/whiff reads +
    // pressure counters) and the combo-string bookkeeping that feeds
    // heal-punish, anti-chain desync and post-string breathers.
    this._mem = new BossMemory();
    this._tg = null;           // lazy Telegraph — windup ground decals
    this._desyncT = 0;         // forced backstep timer (anti-chain-lock)
    this._breatherT = 0;       // forced pause after a full combo string

    this._mats = [];
    this.model.traverse((obj) => {
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m0) => {
          const m = compatMaterial(m0); // raw Babylon mat + Three-style facade
          if (!this._mats.includes(m)) {
            m.userData.baseOpacity = m.opacity ?? 1;
            m.userData.baseEmissive = m.emissive ? m.emissive.getHex() : 0x000000;
            m.userData.baseEmissiveIntensity = m.emissiveIntensity ?? 0;
            if (!m.transparent) {
              m.transparent = true;
              m.opacity = 1;
            }
            this._mats.push(m);
          }
        });
      }
    });

    this._setPhaseVisual(1);

    // Real rigged+animated GLB (async). Until it lands the
    // procedural rig above shows; on load failure it stays forever.
    this.glb = null;
    this._loadGlb();
  }

   /* ----------------------------------------------------------
      GLB per champion (GLB_SPECS): KayKit Skeleton_Warrior for
      the Sovereign, the giant / demon rigs for the outer-belt
      champions. Orbiting soul-debris shards stay as scene VFX.
      ---------------------------------------------------------- */
  _loadGlb() {
    const spec = GLB_SPECS[this.glbKey] || GLB_SPECS.sovereign;
    loadGlbActor(spec.model, {
      scene: this.scene, // explicit target — see importAsync()
      targetHeight: spec.targetHeight,
      yawOffset: 0,
      colorMultiply: spec.colorMultiply,
      clips: spec.clips,
    }).then((actor) => {
      if (!actor) return; // fallback rig stays visible
      this.glb = actor;
      // Hide the procedural fallback body, KEEP the4 orbiting shards.
      this.model.traverse((obj) => {
        if (obj instanceof Mesh) obj.isVisible = false; // was isMesh/isSkinnedMesh + visible
      });
      actor.root.parent = this.model; // was this.model.add(actor.root)
      // Flash + death-fade now drive the GLB materials (+ shards).
      this._mats = [];
      actor.materials.forEach((m) => {
        m.userData.baseOpacity = m.opacity ?? 1;
        if (!m.transparent) { m.transparent = true; m.opacity = 1; }
        this._mats.push(m);
      });
      this.shards.forEach((s) => {
        s.mesh.isVisible = true;
        const m = s.mesh.material;
        if (!this._mats.includes(m)) {
          m.userData.baseOpacity = m.opacity ?? 1;
          if (!m.transparent) { m.transparent = true; m.opacity = 1; }
          this._mats.push(m);
        }
      });
      this._setPhaseVisual(this.phase);
      if (this.glbKey === 'sovereign') this._attachAxe(actor); // skeleton-only prop
      actor.play('idle');
    });
  }

  /** Skeleton_Axe prop in the right-hand socket (authored grip). */
  async _attachAxe(actor) {
    // Blender sanitizes dots out of node names on GLB export.
    const bone = actor.object.getObjectByName('handslot.r')
      || actor.object.getObjectByName('handslotr')
      || actor.object.getObjectByName('hand_r')
      || actor.object.getObjectByName('handr');
    if (!bone) return;
    const prop = await loadGlbProp('/models/weapons/Skeleton_Axe.gltf', this.scene);
    if (!prop) return;
    prop.traverse((o) => {
      if (o instanceof Mesh) {
        // no shadow casting (Babylon shadow casters are set in SceneBuilder)
        if (o.material) {
          const m = compatMaterial(o.material); // glTF PBR mat + Three-style facade
          m.emissive.setHex(0xef4444);
          m.emissiveIntensity = 0.28; // faint crimson edge
          m.transparent = true;
          m.opacity = 1;
          m.userData.baseOpacity = 1;
          m.userData.baseEmissive = 0xef4444;
          m.userData.baseEmissiveIntensity = 0.28;
          this._mats.push(m);
        }
      }
    });
    prop.parent = bone; // was bone.add(prop)
  }

  /** Drive the GLB by state machine (called instead of _animate). */
  _animateGlb(dt) {
    const g = this.glb;
    if (!g) return;
    g.update(dt);
    this._spinOffset = 0; // the whole-body whirl, mirrored below
    switch (this.state) {
      case BossState.INTRO:
        g.play('intro', { once: true, fade: 0.1 });
        break;
      case BossState.WINDUP:
        g.play('combatIdle', { fade: 0.14 });
        break;
      case BossState.STRIKE: {
        // spin attack: whirl the model like the procedural rig did
        if (this._currentAttack === 'spin') {
          const atk = this.cfg.attacks[this._currentAttack];
          const p = Math.min(this.stateT / (atk?.active || 0.4), 1);
          this._spinOffset = Math.PI * 2 * easeInOut(p);
        }
        // Moveset kinds carry their own clip (lunge→stab, sweep→swipe,
        // quake→slam); legacy keys fall through the original mapping.
        const clip = this.cfg.attacks[this._currentAttack]?.clip
          || (this._currentAttack === 'thrust' ? 'attackStab'
            : this._currentAttack === 'slam' ? 'attackSlam'
              : this._currentAttack === 'spin' ? 'attackSpin'
                : 'attackSwipe');
        g.play(clip, { once: true, fade: 0.05, timeScale: this.phase === 2 ? 1.12 : 1 });
        break;
      }
      case BossState.RECOVER:
      case BossState.COOLDOWN:
        g.play('combatIdle', { fade: 0.18 });
        break;
      case BossState.HIT:
        g.play('hit', { once: true, fade: 0.05 });
        break;
      case BossState.PHASE_TRANSITION:
        g.play('roar', { once: true, fade: 0.08 });
        break;
      case BossState.CHASE: {
        const p = this.player;
        const far = p && Math.hypot(this.position.x - p.position.x, this.position.z - p.position.z) > 10;
        g.play('run', { fade: 0.18, timeScale: far ? 1.1 : 1 });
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
    if (s !== BossState.IDLE) this._deaggroT = 0;
  }

  /**
   * LEASH RETURN — when de-aggroed (or idle) for >2s while more than 2.5m from
   * the vigil post, walk back to `this.spawn`. Attack AI is untouched: this only
   * runs from the IDLE branches. Returns true while it is moving so the caller
   * can skip other idle behaviour for that frame.
   */
  _leashReturn(dt) {
    const cfg = this.cfg;
    this._deaggroT = (this._deaggroT || 0) + dt;
    const dx = this.spawn.x - this.position.x;
    const dz = this.spawn.z - this.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 2.5 || this._deaggroT <= 2) {
      this._returning = false;
      return false;
    }
    const sp = cfg.walkSpeed * 0.8;
    this.position.x += (dx / d) * sp * dt;
    this.position.z += (dz / d) * sp * dt;
    this.facing = lerpAngle(this.facing, Math.atan2(dx, dz), Math.min(1, 6 * dt));
    this._returning = true;
    return true;
  }

  startIntro() {
    this._setState(BossState.INTRO);
    this.hooks.onRoar?.();
  }

  /** Phase 2 visual shift: the cracks flare (colours CONFIG-tunable per champion). */
  _setPhaseVisual(phase) {
    const ember = phase === 2 ? (this.cfg.phase2Color ?? 0xff3626) : (this.cfg.phase1Color ?? 0xef4444);
    const eye = phase === 2 ? (this.cfg.phase2Eye ?? 0xff8a6a) : (this.cfg.phase1Eye ?? 0xef7a6a);
    if (phase === 2) {
      this.emberMaterial.emissive.setHex(ember);
      this.eyeMaterial.color.setHex(eye);
      this.emberMaterial.emissiveIntensity = 1.9;
    } else {
      this.emberMaterial.emissive.setHex(ember);
      this.eyeMaterial.color.setHex(eye);
      this.emberMaterial.emissiveIntensity = 1.0;
    }
    // GLB: tint the warrior's glow material (eyes/fissures) to match.
    if (this.glb) {
      for (const m of this.glb.materials) {
        if (!m.emissive) continue;
        // Only materials that actually GLOW (non-black emissive base).
        // emissiveIntensity defaults to 1 everywhere — not a glow test.
        if (m.userData.baseEmissive === 0 || m.userData.baseEmissive === undefined) continue;
        const base = Math.max(m.userData.baseEmissiveIntensity ?? 1, 1);
        m.emissive.setHex(ember);
        m.emissiveIntensity = phase === 2 ? base * 1.9 : base;
        m.userData.baseEmissive = m.emissive.getHex();
        m.userData.baseEmissiveIntensity = m.emissiveIntensity;
      }
    }
  }

  /**
   * Damage entry point (player attacks).
   * Returns true when the hit landed.
   */
  takeDamage(amount, dirX, dirZ, knockback = 0) {
    if (this.dead || this.state === BossState.INTRO) return false;

    this.health -= amount;
    this.flashT = 0.12;
    this._mem.noteHitOnUs(); // feeds the desync backstep + whiff windows

    if (this.health <= 0) {
      this.health = 0;
      this.dead = true;
      this._setState(BossState.DEAD);
      this._deathT = 0;
      this._spawnBurst();
      return true;
    }

    // Deterministic phase transition at 50% health
    if (
      this.phase === 1
      && this.health <= this.maxHealth * this.cfg.phase2HealthFactor
    ) {
      this.phase = 2;
      this._setPhaseVisual(2);
      this._tg?.hide();      // a decal must not outlive the cutscene
      this._mem.ourChain = 0;
      this._breatherT = 0;
      this._desyncT = 0;
      this._setState(BossState.PHASE_TRANSITION);
      this.hooks.onPhaseTransition?.();
      return true;
    }

    // Super-armor: only heavy hits stagger, never out of
    // windup or the phase transition.
    if (
      amount >= 30
      && this.state !== BossState.WINDUP
      && this.state !== BossState.PHASE_TRANSITION
    ) {
      this._tg?.hide(); // interrupted mid-telegraph — kill the decal too
      this._setState(BossState.HIT);
    }
    return true;
  }

  /** Heal-punish aggro (CONFIG.ai.bossHealAggro): sipping estus
   *  near a vigil guardian wakes it straight into the chase. */
  wake() {
    if (!this.dead && this.state === BossState.IDLE) {
      this.started = true; // Boss-base champions need this to leave the vigil
      this._setState(BossState.CHASE);
      this.hooks.onRoar?.();
    }
  }

  update(dt, player, playerRadius) {
    const cfg = this.cfg;
    this.player = player;
    this.stateT += dt;
    this._idleT += dt;
    this.flashT = Math.max(0, this.flashT - dt);
    this._updateFlash();
    this._updateDebris(dt);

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
    const speedMult = this.phase === 2 ? cfg.phase2SpeedMult : 1;

    // AI memory (ai/bossKit.js): edge-detect heal/roll/swing + pressure.
    this._mem.update(dt, player);

    // Anti-chain-lock desync: three unanswered hits means the player
    // owns this exchange — break off mid-pressure and reset neutral
    // instead of eating stagger #4 (souls bosses disengage when losing).
    if (
      !playerDead && this._mem.wantsDesync()
      && (this.state === BossState.CHASE || this.state === BossState.COOLDOWN)
    ) {
      this._mem.hitsOnUs = 0; // consume the trigger
      this._desyncT = 0.55;
      this._tg?.hide();
      this._setState(BossState.COOLDOWN);
    }

    switch (this.state) {
      case BossState.INTRO:
        // Menacing track while the name plate shows
        this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, 1.5 * dt));
        if (this.stateT >= cfg.introDuration) {
          this._setState(BossState.CHASE);
        }
        break;

      case BossState.IDLE:
      case BossState.CHASE: {
        // Never engage before the engine starts the intro (started=true).
        if (!this.started) break;
        if (playerDead) {
          this._setState(BossState.IDLE);
          this._leashReturn(dt);
          break;
        }
        // Tether: gate mode (Sovereign) — no chase while the player is south
        // of the sanctum fog gate. Arena mode — no chase once the player is
        // out of this champion's own ring (the radial hard leash below pulls
        // the boss back home instead).
        const tethered = this.cfg.tetherMode === 'arena'
          ? Math.hypot(player.position.x - this.spawn.x, player.position.z - this.spawn.z) > this.cfg.arenaTether + 6
          : player.position.z > this.cfg.gateTetherZ;
        if (tethered) {
          this._setState(BossState.IDLE);
          this._leashReturn(dt);
          break;
        }
        this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, 6 * dt));
        // Arc pressure: sidestep-blend so the approach isn't a straight line
        this._strafeFlipT -= dt;
        if (this._strafeFlipT <= 0) {
          this._strafeFlipT = 2.0 + Math.random() * 2.2;
          this._strafeSide *= -1;
        }
        if (dist > cfg.attackRange) {
          const speed = (dist > 10 ? cfg.chaseSpeed : cfg.walkSpeed) * speedMult;
          const ax = dirX + -dirZ * this._strafeSide * 0.35;
          const az = dirZ + dirX * this._strafeSide * 0.35;
          const al = Math.hypot(ax, az) || 1;
          this.position.x += (ax / al) * speed * dt;
          this.position.z += (az / al) * speed * dt;
        } else {
          // BossMemory openings (ai/bossKit.js): a visible estus sip, an
          // ending roll (i-frames gone) or a whiffed swing inside punish
          // range collapse the approach delay — sipping in this boss's
          // face is never free, and recovery frames are the window.
          const mem = this._mem;
          const opening = mem.healPunish(dist, cfg.attackRange + 3)
            || mem.rollPunish(dist, cfg.attackRange + 2)
            || mem.whiffPunish(dist, cfg.attackRange + 1.5);
          if (this.stateT > (opening ? 0.06 : 0.2)) {
            this._pickAttack(dist, opening);
          }
        }
        break;
      }

      case BossState.WINDUP: {
        const atk = cfg.attacks[this._currentAttack];
        const windupTime = atk.windup + this._windupDelay;
        // Track during the EARLY windup only — readable, dodgeable. The
        // cut sits at 0.6×base (not the delayed total), so a hesitation
        // hold freezes tracking and the swing arrives late against a
        // player who already rolled on the original cadence.
        if (this.stateT < atk.windup * 0.6) {
          this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, 2.5 * dt));
        }
        // Ground decal: wedge / lunge strip / quake circle — amber→red
        // fill communicates both the danger zone and time-to-impact.
        if (!this._tg) this._tg = new Telegraph(this.scene, `bossTg_${this.glbKey}`);
        const pulse = (Math.sin(this._idleT * 26) + 1) * 0.5;
        showBossTelegraph(this._tg, this, atk,
          Math.min(this.stateT / Math.max(0.05, windupTime), 1), pulse);
        if (this.stateT >= windupTime) {
          this._strikeDidHit = false;
          this._strikeDir = {
            x: Math.sin(this.facing),
            z: Math.cos(this.facing),
          };
          this._setState(BossState.STRIKE);
          this.hooks.onStrike?.(this._currentAttack);
          this.hooks.onSlashVfx?.(
            this.position,
            this.facing,
            `boss_${this._currentAttack}`,
            this.phase === 2
          );
          // Slam chops the ground 2.4m ahead; a quake erupts radially
          // under the boss itself (both ride the same shockwave hook).
          if (this._currentAttack === 'slam' || atk.kind === 'quake') {
            const impactPos = atk.kind === 'quake'
              ? new Vector3(this.position.x, 0, this.position.z)
              : new Vector3(
                this.position.x + this._strikeDir.x * 2.4,
                0,
                this.position.z + this._strikeDir.z * 2.4
              );
            this.hooks.onShockwave?.(impactPos);
          }
        }
        break;
      }

      case BossState.STRIKE: {
        const atk = cfg.attacks[this._currentAttack];
        // Kind-driven travel (ai/bossKit): a lunge bursts at its own
        // lungeSpeed, quake + spin stay rooted (a radial eruption and a
        // whirl both hit around themselves), everything else drifts.
        const travel = atk.kind === 'quake' ? 0
          : atk.kind === 'lunge' ? (atk.lungeSpeed ?? 10)
            : this._currentAttack === 'spin' ? 0
              : 5.5;
        this.position.x += this._strikeDir.x * travel * dt;
        this.position.z += this._strikeDir.z * travel * dt;
        // Resample the hit every frame until it lands or the window closes
        // (was: one sample at 0.06s, so thrust/slam lunged metres short of
        // the player and whiffed — the gap-close never connected).
        const strikeDur = atk.active + 0.15;
        if (!this._strikeDidHit && this.stateT >= 0.06 && this.stateT < strikeDur) {
          if (!playerDead && dist < atk.range + 0.4) {
            const toPlayerAngle = Math.atan2(dirX, dirZ);
            let angleDiff = Math.abs(toPlayerAngle - this.facing) % (Math.PI * 2);
            if (angleDiff > Math.PI) angleDiff = Math.PI * 2 - angleDiff;
            // quake is radial — no facing test, only distance.
            const arcOk = atk.kind === 'quake' || angleDiff < atk.arc || dist < 1.0;
            if (arcOk) {
              this._strikeDidHit = true; // latch only once it connects
              const res = player.takeDamage(atk.damage, dirX, dirZ, 6);
              if (res === 'parry') {
                this._tg?.hide();
                this._setState(BossState.HIT);
                this.stateT = -0.6; // Staggered by parry
              } else if (res) {
                this._mem.noteLanded(); // string + pressure bookkeeping
              }
            }
          }
        }
        if (this.stateT >= strikeDur) {
          this._tg?.hide(); // decal dies with the swing
          // A FULL combo string (3 landed hits) forces a real breather —
          // bosses commit, then reset; they don't true-combo you down.
          if (this._mem.ourChain >= CHAIN_RULES.maxString) {
            this._breatherT = this._mem.breather();
          }
          this._setState(BossState.RECOVER);
        }
        break;
      }

      case BossState.RECOVER: {
        let rec = cfg.attacks[this._currentAttack].recover;
        // Heal-punish (CONFIG.ai): estus mid-fight cuts our recovery.
        if (this.player?.state === PlayerState.HEALING) {
          rec = Math.max(0.15, rec - CONFIG.ai.bossPunishDelay);
        }
        if (this.stateT >= rec) {
          this._setState(BossState.COOLDOWN);
        }
        break;
      }

      case BossState.COOLDOWN: {
        // DESYNC BACKSTEP (anti-chain-lock): step out of the exchange
        // and reset neutral rather than eat the next stagger chain.
        if (this._desyncT > 0) {
          this._desyncT -= dt;
          this.position.x -= dirX * 4.5 * dt;
          this.position.z -= dirZ * 4.5 * dt;
          this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, 4 * dt));
          if (this._desyncT <= 0) this._setState(BossState.CHASE);
          break;
        }
        // Breather after a FULL string is a floor over the normal pause.
        if (this.stateT >= Math.max(this._breatherT, 0.5 / speedMult)) {
          this._breatherT = 0;
          // Phase 2 presses the advantage with follow-up chains — but
          // only while the string has attacks left in it (CHAIN_RULES:
          // a boss commits for ≤3, then gives the player room back).
          const comboChance = this.phase === 2 ? 0.5 : 0.22;
          if (
            !playerDead && dist < 6 && this._mem.canExtendString()
            && Math.random() < comboChance
          ) {
            this._pickAttack(dist);
          } else {
            this._mem.ourChain = 0; // string over — back to neutral
            this._setState(BossState.CHASE);
          }
        }
        break;
      }

      case BossState.HIT:
        if (this.stateT >= 0.3) {
          this._setState(BossState.CHASE);
        }
        break;

      case BossState.PHASE_TRANSITION:
        // Rear back and roar — uninterruptible
        if (this.stateT >= 1.6) {
          this._setState(BossState.CHASE);
        }
        break;

      default:
        break;
    }

    resolveCircleColliders(this.position, cfg.radius, this.colliders, CONFIG.arena.radius);

    // Hard arena tether: the boss never leaves its ring. 'gate' mode (the
    // Sovereign) clamps to the sanctum gate line; 'arena' mode clamps
    // radially around the boss's own spawn.
    if (this.cfg.tetherMode === 'arena') {
      const tdx = this.position.x - this.spawn.x;
      const tdz = this.position.z - this.spawn.z;
      const td = Math.hypot(tdx, tdz);
      const maxR = this.cfg.arenaTether;
      if (td > maxR) {
        const k = maxR / (td || 1);
        this.position.x = this.spawn.x + tdx * k;
        this.position.z = this.spawn.z + tdz * k;
      }
    } else if (this.position.z > this.cfg.tetherZ) {
      this.position.z = this.cfg.tetherZ;
    }

    if (!playerDead) {
      separateCircles(this.position, cfg.radius, player.position, playerRadius);
    }
    this._animate(dt);
    this._syncModel();
  }

  /** Orbit the 4 floating debris shards around the shoulders (cheap). */
  _updateDebris(dt) {
    if (!this.shards?.length) return;
    for (let i = 0; i < this.shards.length; i += 1) {
      const s = this.shards[i];
      s.angle += dt * (0.5 + i * 0.12);
      s.mesh.position.set(
        Math.cos(s.angle) * s.radius,
        Math.sin(this._idleT * 1.4 + s.bob) * 0.28,
        Math.sin(s.angle) * s.radius
      );
      s.mesh.rotation.x -= dt * 0.6; // tumble mirrors handedness (§2)
      s.mesh.rotation.y -= dt * 0.4;
    }
  }

  _pickAttack(dist = 3, opening = false) {
    const p2 = this.phase === 2;
    const A = this.cfg.attacks;
    const mem = this._mem;
    // Anti-true-combo: never START a fresh string while the player is
    // still reeling from our last hit — hold pressure instead (an
    // in-flight string may still extend; that IS the combo).
    if (mem.ourChain === 0 && this.player?.state === PlayerState.HIT) {
      this._setState(BossState.CHASE);
      return;
    }
    // Range-appropriate selection — every move gets used at its moment.
    // Phase-gated moves (spin, quake) are filtered out until phase 2.
    let pool;
    if (dist > 6.5) pool = ['thrust', 'slam', 'lunge'];
    else if (dist > 3.6) {
      pool = p2
        ? ['slam', 'thrust', 'spin', 'lunge', 'sweep', 'quake']
        : ['slam', 'swipe', 'thrust', 'lunge', 'sweep'];
    } else {
      pool = p2 ? ['swipe', 'spin', 'swipe', 'sweep'] : ['swipe', 'swipe', 'thrust', 'sweep'];
    }
    pool = pool.filter((k) => A[k] && (A[k].phase !== 2 || p2));
    if (!pool.length) pool = ['swipe'];
    // Estus punish: commit to a gap-closer — a sip mid-fight must cost
    // the player distance AND health, never just flask charges.
    if (opening && mem.healing && (A.lunge || A.thrust)) {
      const gap = pool.filter((k) => k === 'lunge' || k === 'thrust');
      if (gap.length) pool = gap;
    }
    this._currentAttack = pool[(Math.random() * pool.length) | 0];
    this._attackCount += 1;
    // Hesitation (ai/bossKit): variable windup holds desync dodge timing
    // from muscle memory — skipped on openings so punishes stay crisp.
    this._windupDelay = opening
      ? 0
      : hesitationDelay(A[this._currentAttack].windup, this.phase);
    this._setState(BossState.WINDUP);
  }

  /**
   * Attack key → procedural pose family. The additive moveset kinds
   * reuse the closest rig pose (lunge→thrust, sweep→swipe,
   * quake→slam) so the fallback body animates every new move.
   */
  _poseKind() {
    const a = this.cfg.attacks[this._currentAttack];
    if (a?.kind === 'lunge') return 'thrust';
    if (a?.kind === 'sweep') return 'swipe';
    if (a?.kind === 'quake') return 'slam';
    return this._currentAttack;
  }

  /* ===================== death ===================== */

  _spawnBurst() {
    const count = 70;
    // One-shot ember burst (replaces the THREE.Points buffer whose
    // positions/velocities we stepped by hand). Emit box ≈ the old
    // spawn point (x, 1.6, z); direction1/2 cover the old random
    // (±3.5, 2..7, ±3.5) velocities; gravity = the old `vel.y -= 9*dt`;
    // colorDead alpha 0 fades embers like the old material.opacity.
    //
    // POOLED: the system is built once and replayed on every death
    // (reset + manualEmitCount + start). It used to allocate a system per
    // death — and its dispose() freed the SHARED dot sprite with it.
    if (!this._burst) {
      const ps = new ParticleSystem('boss_ember_burst', count, this.scene);
      ps.particleTexture = glowDotTexture(16);
      ps.color1 = color4FromHex(0xff8a30, 1); // was PointsMaterial color 0xff8a30
      ps.color2 = color4FromHex(0xff8a30, 1);
      ps.colorDead = color4FromHex(0xff8a30, 0);
      ps.minSize = 0.1;
      ps.maxSize = 0.2; // was fixed size 0.15
      ps.minLifeTime = 2.2; // linear alpha fade ≈ 1 - t/2.2 (old opacity ramp)
      ps.maxLifeTime = 2.2;
      ps.minEmitBox = new Vector3(-0.02, -0.02, -0.02);
      ps.maxEmitBox = new Vector3(0.02, 0.02, 0.02);
      ps.direction1 = new Vector3(-3.5, 2, -3.5);
      ps.direction2 = new Vector3(3.5, 7, 3.5);
      ps.minEmitPower = 1;
      ps.maxEmitPower = 1;
      ps.gravity = new Vector3(0, -9, 0); // falling embers
      ps.blendMode = ParticleSystem.BLENDMODE_ADD;
      ps.emitRate = 0; // burst-only
      ps.disposeOnStop = false; // pooled — reused on the next death
      this._burstEmitter = new Vector3(0, 1.6, 0);
      ps.emitter = this._burstEmitter;
      this._burst = ps;
    }
    const ps = this._burst;
    ps.reset();
    this._burstEmitter.set(this.position.x, 1.6, this.position.z);
    ps.manualEmitCount = count; // one-shot burst on start() (emitRate stays 0)
    this._burstT = 0;
    ps.start();
  }

  _updateDead(dt) {
    this._deathT += dt;
    const p = Math.min(this._deathT / 1.8, 1);
    // The Sovereign topples: tip the colossal model over and sink.
    this.model.rotation.x = (Math.PI / 2) * easeOut(Math.min(p * 1.3, 1));
    this.model.position.y = this.position.y - 1.0 * easeOut(p);

    // Ember burst drifts and fades (per-particle life + colorDead alpha
    // handle what the manual position loop + material.opacity did).
    if (this._burst) {
      this._burstT += dt;
    }

    if (this._deathT >= 2.4 && !this._victoryFired) {
      this._victoryFired = true;
      this.hooks.onDeath?.();
    }
  }

  /* ===================== presentation ===================== */

  _updateFlash() {
    const flashing = this.flashT > 0;
    if (this._flashing && !flashing) {
      // Re-apply the phase crack color the hit-flash overwrote.
      this._setPhaseVisual(this.phase);
    }
    this._flashing = flashing;
    for (const m of this._mats) {
      if (!m.emissive) continue;
      if (flashing) {
        m.emissive.setHex(0x9a2020);
        m.emissiveIntensity = 0.9;
      } else if (m !== this.emberMaterial) {
        m.emissive.setHex(m.userData.baseEmissive);
        m.emissiveIntensity = m.userData.baseEmissiveIntensity;
      }
    }
  }

  _animate(dt) {
    if (this.glb) { this._animateGlb(dt); return; }
    const P = this.parts;
    const cfg = this.cfg;
    const t = this._idleT;
    const kind = this._poseKind(); // moveset kinds → closest rig pose
    this._spinOffset = 0;

    // NOTE: Babylon is left-handed — every .x/.y rotation term below is
    // the negated Three value (§2); .z terms are unchanged.
    switch (this.state) {
      case BossState.INTRO: {
        // Slow menacing sway, tracking the player
        P.armR.rotation.x = 0.15 - Math.sin(t * 0.8) * 0.05;
        P.armL.rotation.x = -0.2 - Math.cos(t * 0.7) * 0.05;
        P.legL.rotation.x = 0;
        P.legR.rotation.x = 0;
        this.emberMaterial.emissiveIntensity = 1.2 + Math.sin(t * 3) * 0.3;
        break;
      }

      case BossState.IDLE: {
        if (this._returning) {
          // Leash return: stride back to the throne instead of idling.
          const w = Math.sin(t * 4.5);
          P.legL.rotation.x = -w * 0.4;
          P.legR.rotation.x = w * 0.4;
          P.armR.rotation.x = 0.15 + w * 0.1;
          P.armL.rotation.x = -0.2 - w * 0.1;
        } else {
          P.armR.rotation.x = 0.15 - Math.sin(t * 0.9) * 0.04;
          P.armL.rotation.x = -0.2 - Math.cos(t * 0.8) * 0.04;
          P.legL.rotation.x = 0;
          P.legR.rotation.x = 0;
        }
        this.emberMaterial.emissiveIntensity = this.phase === 2 ? 1.6 : 1.0;
        break;
      }

      case BossState.CHASE: {
        const w = Math.sin(t * 5.5);
        P.legL.rotation.x = -w * 0.45;
        P.legR.rotation.x = w * 0.45;
        P.armR.rotation.x = 0.2 + w * 0.12;
        P.armL.rotation.x = -0.25 - w * 0.12;
        this.emberMaterial.emissiveIntensity = this.phase === 2 ? 1.8 : 1.2;
        break;
      }

      case BossState.WINDUP: {
        const atk = cfg.attacks[this._currentAttack];
        const p = Math.min(this.stateT / atk.windup, 1);
        const raise = easeOut(p);
        const flare = 1 + raise * (1.5 + Math.sin(t * 26) * 0.5);

        if (kind === 'swipe') {
          P.armR.rotation.x = 0.15 + 1.6 * raise;
          P.armR.rotation.z = -1.1 * raise;
          P.armL.rotation.x = -0.4;
        } else if (kind === 'thrust') {
          P.armR.rotation.x = 0.15 + 0.9 * raise;
          P.armR.rotation.z = 0.7 * raise;
          // Left gauntlet closes on the grip — two-handed thrust
          P.armL.rotation.x = -0.2 + 0.85 * raise;
          P.armL.rotation.z = 0.35 + 0.6 * raise;
          P.torso.rotation.y = -0.5 * raise;
        } else if (kind === 'slam') {
          P.armR.rotation.x = 0.15 + 2.6 * raise;
          P.armL.rotation.x = -0.2 + 2.2 * raise;
          P.torso.rotation.x = 0.15 * raise;
        } else {
          // spin: crouch, arms wide
          P.armR.rotation.x = 0.9;
          P.armR.rotation.z = -1.4 * raise;
          P.armL.rotation.x = 0.9;
          P.armL.rotation.z = 1.4 * raise;
          P.torso.rotation.x = -0.25 * raise;
        }
        this.emberMaterial.emissiveIntensity = flare * (this.phase === 2 ? 1.4 : 1);
        break;
      }

      case BossState.STRIKE: {
        const atk = cfg.attacks[this._currentAttack];
        const p = Math.min(this.stateT / atk.active, 1);
        const slam = easeOut(p);

        if (kind === 'swipe') {
          P.armR.rotation.x = 1.75 - 2.6 * slam;
          P.armR.rotation.z = -1.1 + 2.2 * slam;
          P.torso.rotation.y = 0.4 * slam;
        } else if (kind === 'thrust') {
          P.armR.rotation.x = 1.05 - 1.9 * slam;
          P.armR.rotation.z = 0.7 - 1.4 * slam;
          P.armL.rotation.x = 0.65 - 1.1 * slam;
          P.armL.rotation.z = 0.95 - 0.6 * slam;
          P.torso.rotation.y = -0.5 + 0.9 * slam;
        } else if (kind === 'slam') {
          P.armR.rotation.x = 2.75 - 3.6 * slam;
          P.armL.rotation.x = 2.4 - 3.2 * slam;
          P.torso.rotation.x = 0.15 - 0.45 * slam;
        } else {
          // spin: whirl the whole body
          this._spinOffset = Math.PI * 2 * easeInOut(p);
          P.armR.rotation.z = -1.4;
          P.armL.rotation.z = 1.4;
        }
        this.emberMaterial.emissiveIntensity = 2.6;
        break;
      }

      case BossState.RECOVER: {
        const atk = cfg.attacks[this._currentAttack];
        const p = Math.min(this.stateT / atk.recover, 1);
        P.armR.rotation.x = -0.85 + 1.0 * p;
        P.armR.rotation.z = 1.1 - 1.1 * p;
        P.armL.rotation.x = -0.8 + 0.6 * p;
        P.armL.rotation.z = 0;
        P.torso.rotation.y = 0;
        P.torso.rotation.x = -0.3 + 0.3 * p;
        this.emberMaterial.emissiveIntensity = (this.phase === 2 ? 1.8 : 1.2) - 0.6 * p;
        break;
      }

      case BossState.COOLDOWN: {
        P.armR.rotation.x = 0.15 - Math.sin(t * 1.4) * 0.05;
        P.armL.rotation.x = -0.2 - Math.cos(t * 1.2) * 0.05;
        P.torso.rotation.x = 0;
        this.emberMaterial.emissiveIntensity = this.phase === 2 ? 1.6 : 1.0;
        break;
      }

      case BossState.HIT: {
        const p = Math.max(0, 1 - this.stateT / 0.3);
        P.armR.rotation.x = -0.5 * p;
        P.armL.rotation.x = -0.5 * p;
        P.torso.rotation.x = 0.2 * p;
        break;
      }

      case BossState.PHASE_TRANSITION: {
        // Rear back, ember flare to maximum
        const p = Math.min(this.stateT / 1.6, 1);
        P.armR.rotation.x = 0.15 + 1.8 * Math.sin(p * Math.PI);
        P.armL.rotation.x = -0.2 + 1.6 * Math.sin(p * Math.PI);
        P.torso.rotation.x = 0.3 * Math.sin(p * Math.PI);
        this.emberMaterial.emissiveIntensity = 1.6 + Math.sin(p * Math.PI) * 2.2;
        break;
      }

      default:
        break;
    }

    // Hit flash: _updateFlash() ran BEFORE _animate this frame, so every state
    // branch above just overwrote the ember intensity. Re-pin the flash for
    // the frame (same guard as Malikor/Valkyr's `if (!this._flashing)`).
    if (this._flashing) {
      this.emberMaterial.emissive.setHex(0x9a2020);
      this.emberMaterial.emissiveIntensity = 0.9;
    }
  }

  _syncModel() {
    // Stand on the relief heightfield (arena centres are flattened, but a
    // tethered chase can reach the sloped rim).
    const gy = terrainHeight(this.position.x, this.position.z);
    this.position.y = gy;
    if (!this.dead) this.model.position.y = gy;
    this.model.position.set(this.position.x, this.model.position.y, this.position.z);
    // Boss GLB is authored -Z (visual forward = model.rotation.y + π). Face
    // travel `facing` with model.rotation.y = facing − π, then layer the
    // spin-attack whirl (−spin keeps the original rotation direction).
    this.model.rotation.y = this.facing - Math.PI - (this._spinOffset || 0);
    this.shadow.position.set(this.position.x, gy + 0.013, this.position.z);
  }

  /** Restore to spawn point, phase 1, full health. */
  reset() {
    this._spinOffset = 0;
    this.position.set(this.spawn.x, 0, this.spawn.z);
    this.facing = Math.atan2(-this.spawn.x, -this.spawn.z);
    this.maxHealth = Math.round(this.cfg.maxHealth * threatMults(Progress.level).bossHp);
    this.health = this.maxHealth;          // re-scale: the player may have leveled since last rest
    this.phase = 1;
    this.dead = false;
    this.started = false; // vigil again: waits for the next intro
    this._setState(BossState.IDLE);
    this._attackCount = 0;
    this._currentAttack = null;
    this._windupDelay = 0;
    // AI layer: forget pressure counters, combo string, pending
    // backstep/breather and hide any live ground decal.
    this._mem.reset();
    this._tg?.hide();
    this._desyncT = 0;
    this._breatherT = 0;
    this._victoryFired = false;
    this._deathT = 0;
    this.flashT = 0;
    this._setPhaseVisual(1);
    this.model.rotation.set(0, this.facing - Math.PI, 0);
    this.model.position.set(this.position.x, 0, this.position.z);
    if (this._burst) {
      // Pooled: just stop it (the shared sprite must survive).
      this._burst.stop();
      this._burst.reset();
    }
    for (const m of this._mats) {
      m.opacity = m.userData.baseOpacity;
    }
    this.shadow.material.alpha = 0.55;
    if (this.glb) {
      this.glb.stop();
      this.glb.play('idle', { fade: 0 });
    }
  }

  /** Remove from the scene and free GPU buffers. */
  dispose() {
    this._tg?.dispose(); // windup ground decals + shared material
    this._tg = null;
    if (this.glb) this.glb.dispose();
    // Mesh.dispose() covers geometry (§3); collect shared materials so
    // each is disposed exactly once.
    const mats = new Set();
    this.model.traverse((obj) => {
      if (obj instanceof Mesh) {
        const m = obj.material;
        if (m) (Array.isArray(m) ? m : [m]).forEach((mm) => mats.add(mm));
        obj.dispose();
      }
    });
    mats.forEach((m) => m.dispose());
    this.model.dispose();
    this.shadow.material.dispose();
    this.shadow.dispose();
    if (this._burst) {
      // dispose(false): the dot sprite is shared with the VFX bursts.
      this._burst.dispose(false);
      this._burst = null;
    }
  }
}
