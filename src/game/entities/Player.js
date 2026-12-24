/* ============================================================
   Player — The Last Developer.
   Complete Soulslike combat mechanics:
     • 3-Hit Melee Combo Chain (Slash 1 -> Slash 2 -> Thrust)
     • Shield Guard / Block (Hold Right Click): strict frontal arc,
       stamina-priced chips, guard break when poise is overrun
     • Shield Parry (press guard inside the window): 100% deflection
       & attacker stagger — keyed off the PRESS time, not shield uptime
     • Riposte / Backstab criticals on a real positional opening
     • Jump & Plunge Attack (Space while airborne)
     • Dodge Roll with i-frames (Shift/C); no direction = backstep
     • Heavy attack: hold Q past the windup to CHARGE (+75% damage)
     • Sprint-attack, velocity-based locomotion (no ice-skating)
     • Estus Heal (E key)
     • Dynamic character lantern self-illumination
   Feel tuning tables live in game/combat/{moves,criticals,feel}.js.
   ============================================================ */

import {
  Mesh,
  MeshBuilder,
  PointLight,
  Vector3,
} from '@babylonjs/core';
import { CONFIG, PlayerState, threatMults } from '../config.js';
import { Progress } from '../systems/Progress.js';
import { createKnightModel } from './KnightModel.js';
import { loadGlbActor } from './GlbActor.js';
import { sweepCircle } from '../systems/collision.js';
import { terrainHeight } from '../systems/terrain.js';
import { getEmissiveHex, hexToColor3, setEmissive, unlitMat } from '../core/babylonKit.js';
import { Feel } from '../combat/feel.js';
import {
  MOVE,
  GUARD,
  DODGE,
  LIGHT_COMBO,
  HEAVY,
  RUNNING,
  PLUNGE,
  WEAPON_ART,
  CRIT,
  STAGGER,
  staggerClass,
} from '../combat/moves.js';
import { findCriticalOpening, validateCritical } from '../combat/criticals.js';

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

/** True when a material supports emissive writes (was Three's `m.emissive` check). */
function hasEmissive(m) {
  // GlbActor's Three-style compat facade.
  if (m.emissive && typeof m.emissive.setHex === 'function') return true;
  // babylonKit materials: lit StandardMaterials are the MeshStandardMaterial
  // analog; unlit ones (disableLighting) were MeshBasicMaterial in Three.
  return Boolean(m.emissiveColor) && !m.disableLighting;
}

/**
 * Emissive write that works on both procedural kit materials
 * (setEmissive) and GlbActor's compat facade (m.emissive.setHex).
 */
function writeEmissive(m, hex, intensity) {
  if (m.emissive && typeof m.emissive.setHex === 'function') {
    m.emissiveIntensity = intensity;
    m.emissive.setHex(hex);
  } else {
    setEmissive(m, hex, intensity);
  }
}

export class Player {
  constructor(scene, colliders, hooks = {}, respawnPoint = {
    // Default respawn: the tutorial/spawn yard. Derived from CONFIG so the
    // player, the bonfire and the world layout always agree.
    x: CONFIG.world.spawn.x,
    z: CONFIG.world.spawn.z,
    facing: Math.PI,
  }) {
    this.colliders = colliders;
    this.hooks = hooks; // { onSwing, onHitEnemy, onHurt, onDeath, onHeal, onDodge, onSlashVfx, onRollDust, onBlock, onGuardBreak, onParry, onJump }
    this.respawnPoint = { ...respawnPoint };

    const model = createKnightModel(scene);
    this.model = model.root;
    this.parts = model.parts;
    // (Babylon nodes are created into the scene via the `scene` param —
    // there is no scene.add.)

    // Dynamic player lantern fill light (Soulslike self-illumination)
    this.playerLight = new PointLight('playerLight', new Vector3(0, 1.8, 0), scene);
    this.playerLight.diffuse = hexToColor3(0xb4d0ff);
    this.playerLight.intensity = 3.2;
    this.playerLight.range = 16; // default falloff ≈ Three decay 2
    this.playerLight.renderPriority = 61; // beats the 5 fires for the 5 tier-60 slots (see SceneBuilder slot budget)
    this.playerLight.parent = this.model;

    // Cheap blob shadow
    this.shadow = MeshBuilder.CreateDisc('playerShadow', { radius: 0.55, tessellation: 20 }, scene);
    const shadowMat = unlitMat(scene, {
      color: 0x000000, alpha: 0.6, // was transparent:true, opacity:0.42 — 0.42
      //    didn't read against the dark relief (the "floating" complaint)
    });
    shadowMat.disableDepthWrite = true; // was depthWrite:false
    shadowMat.maxSimultaneousLights = 6;
    this.shadow.material = shadowMat;
    this.shadow.rotation.x = Math.PI / 2; // was -Math.PI/2 (Babylon disc faces -Z)
    this.shadow.position.y = 0.012;

    this.position = new Vector3(respawnPoint.x, 0, respawnPoint.z);
    this.facing = respawnPoint.facing;
    this.state = PlayerState.IDLE;
    this.stateT = 0;

    // Park the knight at the spawn point right away, like the enemies do now:
    // _syncModel() only runs from update()/the GLB callback, so until then the
    // model sits at the world origin (mid-map) where the camera can see it.
    this.model.position.set(this.position.x, this.position.y, this.position.z);
    this.model.rotation.set(0, this.facing - Math.PI, 0);

    // Vitals — maxHealth/maxStamina are per-instance so level-ups (runes)
    // can raise the caps above the CONFIG baseline and survive a reset().
    this.maxHealth = CONFIG.player.maxHealth;
    this.maxStamina = CONFIG.player.maxStamina;
    this.attackBonus = 0;   // level-up attack gain, added to every swing
    this.health = this.maxHealth;
    this.stamina = this.maxStamina;
    this.estusCharges = CONFIG.player.heal.maxCharges;

    // Jumping physics
    this.velocityY = 0;
    this.isGrounded = true;
    this.mounted = false;   // riding the horse (travel mode)

    // Guard & Parry
    this.isGuarding = false;
    this.guardDuration = 0;
    this.hasMasterGuard = false;

    // Attack combo (0: slash R-to-L, 1: slash L-to-R, 2: lunging thrust)
    this.comboStep = 0;
    this.attackDef = null;
    this.attackKind = 'light';
    this.attackDidHit = false;
    this.hasFlameBlade = false;

    // Scratch state
    this.dodgeDir = { x: 0, z: -1 };
    this.healApplied = false;
    this.knockbackDir = { x: 0, z: 0 };
    this.knockbackPower = 0;
    this.hitInvulnT = 0;
    this.flashT = 0;
    this._timeSinceSpend = 99;
    this._walkPhase = 0;
    this._sprinting = false;
    this._idleT = 0;
    this._deathT = 0;

    // Combat-feel scratch state (see game/combat/ for the tuning tables)
    this._velocity = { x: 0, z: 0 };  // world locomotion velocity (accel curves)
    this._prevX = this.position.x;    // frame-start snapshot: collisions sweep
    this._prevZ = this.position.z;    // the real delta instead of teleporting
    this._hitTargets = new Set();     // entities already damaged by THIS swing
    this._critKind = null;            // 'riposte' | 'backstab' pending contact
    this._critTarget = null;          // the opening sampled at swing start
    this._critBase = 0;               // pre-crit damage the swing would deal
    this._chargeT = 0;                // seconds the heavy windup was held
    this._dodgeKind = 'roll';         // 'roll' | 'backstep' for the live dodge
    this._dodgeDef = DODGE.roll;      // timing/i-frame table for that dodge
    this._hitClass = 'light';         // stagger class of the hit being taken
    this._exhaustT = 0;               // extra regen pause after stamina bottoms
    this._comboT = 0;                 // silence since the last combo link
    this._guardPressT = -1;           // performance.now() guard went down

    this._mats = [];
    this.model.traverse((obj) => {
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          if (!this._mats.includes(m)) {
            m.userData = m.userData || {};
            const compat = m.emissive && typeof m.emissive.getHex === 'function'; // GLB facade
            m.userData.baseEmissive = compat ? m.emissive.getHex() : getEmissiveHex(m);
            m.userData.baseEmissiveIntensity = compat
              ? (m.emissiveIntensity ?? 0)
              : (m._emI ?? 1);
            this._mats.push(m);
          }
        });
      }
    });

    // Real open-source rigged character (async; procedural model is fallback).
    this.glb = null;
    this._glbWanted = 'idle';
    this._loadGlb();
  }

  /** Swap the procedural knight for an open-source rigged GLB knight. */
  _loadGlb() {
    loadGlbActor('/models/knight_sword.glb', {
      scene: this.model.getScene(), // explicit target — see importAsync()
      targetHeight: 1.8,
      // KayKit Adventurers rig. The mesh is authored facing -Z; every GLB actor
      // is driven as `model.rotation.y = facing - Math.PI`, so this Euler offset
      // is inert at runtime (Babylon ignores `rotation` once `rotationQuaternion`
      // is set during _syncModel). Kept at PI so a freshly-loaded actor that has
      // not yet synced once still matches the -Z authoring convention.
      yawOffset: Math.PI,
      // Dark-fantasy palette: pull the bright KayKit steel down to cold
      // gunmetal (x ~0.55, slight blue shift) so the hero reads as ashen
      // iron against the night. Tunable in CONFIG if the swap changes.
      colorMultiply: { r: 0.55, g: 0.55, b: 0.62 },
      clips: {
        idle: ['Idle'],
        walk: ['Walking_A', 'Walk'],
        run: ['Running_A', 'Run'],
        sprint: ['Running_B', 'Running_A', 'Run'],
        attack: ['1H_Melee_Attack_Slice_Diagonal', '1H_Melee_Attack_Slice', 'Sword_Slash'],
        // 2nd swing of the light combo: the left-to-right cut
        attackAlt: ['1H_Melee_Attack_Slice_Horizontal', '1H_Melee_Attack_Slice'],
        // 3rd swing: the lunging thrust
        attack2: ['1H_Melee_Attack_Stab', 'Sword_Slash'],
        heavy: ['1H_Melee_Attack_Chop', '2H_Melee_Attack_Chop'],
        dodge: ['Dodge_Forward', 'Roll'],
        jump: ['Jump_Full_Short', 'Roll'],
        hit: ['Hit_A', 'Hit_B', 'HitRecieve'],
        guard: ['Blocking', 'Block'],
        heal: ['Interact', 'PickUp'],
        death: ['Death_A', 'Death_B', 'Death'],
        sit: ['Sit_Chair_Idle', 'Sit_Floor_Idle'],   // mounted on the steed
      },
    }).then((actor) => {
      if (!actor) return; // keep procedural fallback
      this.glb = actor;
      // KayKit ships every equipment variant as a full-size mesh; keep the
      // single 1H sword + armor, hide the rest (offhand/2H/four shields).
      const hide = new Set(['1H_Sword_Offhand', '2H_Sword', 'Badge_Shield', 'Rectangle_Shield', 'Round_Shield', 'Spike_Shield']);
      actor.object.getChildMeshes().forEach((m) => {
        if (hide.has(m.name)) m.isVisible = false;
      });
      // Hide the procedural body; the GLB replaces it visually.
      this.model.traverse((obj) => {
        if (obj instanceof Mesh) obj.isVisible = false; // was obj.isMesh → obj.visible = false
      });
      actor.root.parent = this.model; // was this.model.add(actor.root)
      // The GLB handles its own emissive flash via GlbActor.
      this._mats = [];
      actor.materials.forEach((m) => this._mats.push(m));
      actor.play('idle');
    });
  }

  reset() {
    this.position.set(this.respawnPoint.x, 0, this.respawnPoint.z);
    this.position.set(this.respawnPoint.x, 0, this.respawnPoint.z);
    this.facing = this.respawnPoint.facing;
    this.state = PlayerState.IDLE;
    this.stateT = 0;
    this.health = this.maxHealth;    // caps persist; Engine re-derives them
    this.stamina = this.maxStamina;  // from Progress right after every reset
    this.estusCharges = CONFIG.player.heal.maxCharges;
    this.velocityY = 0;
    this.isGrounded = true;
    this.isGuarding = false;
    this.guardDuration = 0;
    this.comboStep = 0;
    this.attackDef = null;
    this.attackDidHit = false;
    this.healApplied = false;
    this.knockbackPower = 0;
    this.hitInvulnT = 0;
    this.flashT = 0;
    this._timeSinceSpend = 99;
    this._walkPhase = 0;
    this._sprinting = false;
    this._deathT = 0;
    // Feel-pass state: drop in-flight swing/dodge/stagger bookkeeping and any
    // trauma banked while dying so the respawn camera starts clean.
    this._velocity.x = 0;
    this._velocity.z = 0;
    this._prevX = this.position.x;
    this._prevZ = this.position.z;
    this._hitTargets.clear();
    this._critKind = null;
    this._critTarget = null;
    this._critBase = 0;
    this._chargeT = 0;
    this._dodgeKind = 'roll';
    this._dodgeDef = DODGE.roll;
    this._hitClass = 'light';
    this._exhaustT = 0;
    this._comboT = 0;
    this._guardPressT = -1;
    this.guardDuration = 0;
    Feel.reset();
    this.model.rotation.set(0, this.facing - Math.PI, 0); // match _syncModel (net visual = facing)
    this._clearFlash();
    this._syncModel();
  }

  fullRestore() {
    this.health = this.maxHealth;
    this.stamina = this.maxStamina;
    this.estusCharges = CONFIG.player.heal.maxCharges;
  }

  /** Ride the horse (travel mode — gallop speed, no combat). */
  mount() { this.mounted = true; this._setState(PlayerState.IDLE); }
  /** Get off the horse. */
  dismount() { this.mounted = false; }

  _setState(s) {
    this.state = s;
    this.stateT = 0;
  }

  /* ===================== COMBAT ACTIONS ===================== */

  /**
   * Start a swing. `kind` picks the family; grounded light swings first
   * probe for a critical opening (riposte / backstab), which REPLACES the
   * combo def when one is found. The opening is sampled NOW (that picks
   * the move's damage/timing/pose) and re-validated at blade contact in
   * _sampleSwing, so a foe that recovers in time only eats the normal hit.
   */
  _tryAttack(kind = 'light', lockTarget = null, combat = null) {
    const isHeavy = kind === 'heavy';
    const isPlunge = !this.isGrounded;
    // Sprint attack: light while sprinting commits the running strike
    // instead of the combo's first hit (the sprint ends with it).
    const isRunning = kind === 'light' && this.isGrounded && this._sprinting;

    // ---- Build the swing def (no state mutated yet — stamina can still veto) ----
    let def;
    let kindLabel;
    let stepDamage = 0;
    let isComboLink = false;

    if (isPlunge) {
      def = { ...PLUNGE };
      kindLabel = 'plunge';
    } else if (kind === 'art') {
      def = { ...WEAPON_ART };
      kindLabel = 'art';
    } else if (isHeavy) {
      def = { ...HEAVY };
      def.baseStartup = def.startup; // charge holds AT this windup (see _updateAttack)
      kindLabel = 'heavy';
    } else if (isRunning) {
      def = { ...RUNNING };
      kindLabel = 'running';
    } else {
      // 3-hit chain — a long silence (MOVE.comboWindow) breaks it to step 0
      if (this.comboStep > 0 && this._comboT > MOVE.comboWindow) this.comboStep = 0;
      const step = this.comboStep % LIGHT_COMBO.length;
      def = { ...LIGHT_COMBO[step] };
      stepDamage = def.damage;
      kindLabel = `combo_${step}`;
      isComboLink = true;
    }

    // ---- Critical probe: a grounded light swing can become a riposte/backstab ----
    this._critKind = null;
    this._critTarget = null;
    if (kind === 'light' && this.isGrounded && !isRunning && combat) {
      const opening = findCriticalOpening(this, combat);
      if (opening) {
        const table = CRIT[opening.kind];
        def = {
          ...table,
          // Crit damage scales off the chain hit it replaces, so the reward
          // grows with combo position; maxTargets stays 1 (never a sweep).
          damage: Math.round((stepDamage || table.damage) * table.mult),
          baseStartup: table.startup,
        };
        kindLabel = `crit_${opening.kind}`;
        this._critKind = opening.kind;
        this._critTarget = opening.target;
      }
    }

    if (this.stamina < def.stamina) {
      this._critKind = null;
      this._critTarget = null;
      return false; // nothing spent, combo position untouched
    }

    this.stamina -= def.stamina;
    this._timeSinceSpend = 0;
    if (this.stamina <= 0) this._exhaustT = MOVE.exhaustDelay; // souls exhaustion
    if (isComboLink) {
      this.comboStep = (this.comboStep + 1) % LIGHT_COMBO.length;
      this._comboT = 0;
    }

    if (this.hasFlameBlade) {
      def.damage = Math.round(def.damage * 1.5);
    }
    // Damage this swing deals WITHOUT the critical multiplier — the fallback
    // if the opening vanishes before blade contact (see _sampleSwing).
    this._critBase = this._critKind
      ? Math.round(stepDamage * (this.hasFlameBlade ? 1.5 : 1))
      : 0;

    this.attackDef = def;
    this.attackKind = kindLabel;
    this.attackDidHit = false;      // active-window VFX sentinel
    this._hitTargets.clear();       // per-swing damage ledger (maxTargets cap)
    this._chargeT = 0;

    if (this._critTarget) {
      // Criticals always face the victim — the opening is the whole point.
      const cdx = this._critTarget.position.x - this.position.x;
      const cdz = this._critTarget.position.z - this.position.z;
      this.facing = Math.atan2(cdx, cdz);
    } else if (!lockTarget || lockTarget.dead) {
      // Swing where you're LOOKING: with no lock-on, an idle attack snaps to
      // camera-forward instead of the last walk direction. (Locked attacks are
      // re-aimed at the target every frame in update()'s ATTACKING case.)
      this.facing = Math.atan2(-Math.sin(this._camYaw ?? 0), -Math.cos(this._camYaw ?? 0));
    }

    this._setState(PlayerState.ATTACKING);
    const heavySwing = isHeavy || isPlunge || kind === 'art' || kindLabel.startsWith('crit');
    this.hooks.onSwing?.(heavySwing);
    return true;
  }

  _tryJump() {
    if (!this.isGrounded || this.stamina < MOVE.jumpStamina) return false;
    if (this.state === PlayerState.ATTACKING || this.state === PlayerState.DODGING) return false;

    this.stamina -= MOVE.jumpStamina;
    this._timeSinceSpend = 0;
    this.velocityY = 8.2;
    this.isGrounded = false;
    this._setState(PlayerState.JUMPING);
    this.hooks.onJump?.();
    return true;
  }

  /**
   * Dodge. A directional press ROLLS (camera-relative, burst entry,
   * full i-frames); pressing dodge with NO direction does a quick
   * BACKSTEP — cheaper, shorter, fewer i-frames, and it never changes
   * your facing (locked variants stay square to the target either way).
   */
  _tryDodge(axes, lockTarget = null) {
    const hasDir = axes.x !== 0 || axes.z !== 0;
    const def = hasDir ? DODGE.roll : DODGE.backstep;
    if (this.stamina < def.stamina) return false;
    this.stamina -= def.stamina;
    this._timeSinceSpend = 0;
    if (this.stamina <= 0) this._exhaustT = MOVE.exhaustDelay;

    if (hasDir) {
      const len = Math.hypot(axes.x, axes.z);
      this.dodgeDir = { x: axes.x / len, z: axes.z / len };
      // Locked rolls keep you square to the target (no moonwalking away
      // from the fight); free rolls face their travel direction as before.
      if (!(lockTarget && !lockTarget.dead)) {
        this.facing = Math.atan2(this.dodgeDir.x, this.dodgeDir.z);
      }
    } else if (lockTarget && !lockTarget.dead) {
      // Backstep: away from the target, but facing stays on them.
      const edx = this.position.x - lockTarget.position.x;
      const edz = this.position.z - lockTarget.position.z;
      const elen = Math.hypot(edx, edz) || 1;
      this.dodgeDir = { x: edx / elen, z: edz / elen };
    } else {
      // Straight back along the current facing — facing untouched.
      this.dodgeDir = { x: -Math.sin(this.facing), z: -Math.cos(this.facing) };
    }

    this._dodgeKind = hasDir ? 'roll' : 'backstep';
    this._dodgeDef = def;
    this._setState(PlayerState.DODGING);
    this.hooks.onDodge?.();
    this.hooks.onRollDust?.(this.position);
    return true;
  }

  _tryHeal() {
    const cfg = CONFIG.player;
    if (this.estusCharges <= 0 || this.health >= this.maxHealth) return false;
    this.healApplied = false;
    this._setState(PlayerState.HEALING);
    return true;
  }

  /**
   * Damage entry point with SHIELD GUARD & PARRYING.
   * Returns false (evaded), 'parry' (attacker staggered) or true.
   */
  takeDamage(amount, dirX, dirZ, knockback = 0) {
    dirX = Number.isFinite(dirX) ? dirX : 0;
    dirZ = Number.isFinite(dirZ) ? dirZ : 0;
    // Level-scaled threat (CONFIG.ai.threat): per-level enemy damage keeps
    // hits meaningful against the player's +24 HP/level growth. Scaled before
    // the guard so blocked chip damage and stamina cost scale too.
    amount *= threatMults(Progress.level).dmg;
    if (this.state === PlayerState.DEAD) return false;
    if (this.hitInvulnT > 0) return false;
    // Dodge i-frames — roll (0.26 s) or the shorter backstep (0.18 s) window.
    if (this.state === PlayerState.DODGING && this.stateT < this._dodgeDef.iframes) {
      return false;
    }

    // ---- SHIELD BLOCKING & PARRY CHECK ----
    if (this.isGuarding && this.stamina > 4) {
      // Calculate dot product between player facing and vector pointing to attacker
      const fx = Math.sin(this.facing);
      const fz = Math.cos(this.facing);
      // dirX, dirZ is from attacker to player. So vector to attacker is (-dirX, -dirZ).
      const dotToAttacker = fx * (-dirX) + fz * (-dirZ);

      // Strict frontal arc (GUARD.arc radians half-angle ≈ 132° total).
      // Past it the hit FLANKS the shield — guards face their threat now.
      if (dotToAttacker > Math.cos(GUARD.arc)) {
        // 1. PERFECT PARRY WINDOW — measured from the guard PRESS (pressed
        //    in InputManager, mirrored into _guardPressT each frame), so a
        //    shield held for seconds can't parry again without a fresh press.
        const pressAge = this._guardPressT >= 0
          ? (performance.now() - this._guardPressT) / 1000
          : 1e3;
        const parryThreshold = this.hasMasterGuard
          ? GUARD.parryWindowMaster
          : GUARD.parryWindow;
        if (pressAge < parryThreshold) {
          this.hitInvulnT = 0.5;
          this.stamina = Math.min(this.maxStamina, this.stamina + GUARD.parryRefund);
          this.hooks.onParry?.(this.position);
          // Directional punch layered over Engine's onHurt/parry shake.
          Feel.impact({ trauma: 0.2, dirX, dirZ });
          return 'parry'; // Staggers the attacker!
        }

        // 2. REGULAR SHIELD BLOCK — stamina-priced poise; big blows eat the
        //    shield harder so a boss can break your guard where a grunt can't.
        const heavyBlow = amount >= GUARD.heavyThreshold;
        const absorption = this.hasMasterGuard ? GUARD.absorbMaster : GUARD.absorb;
        const chipDamage = Math.max(GUARD.chipMin, Math.round(amount * (1 - absorption)));
        const staminaCost = amount * (heavyBlow ? GUARD.poiseMultHeavy : GUARD.poiseMult);

        this.health = Math.max(0, this.health - chipDamage);
        this.stamina = Math.max(0, this.stamina - staminaCost);
        this.flashT = 0.08;
        this.knockbackDir = { x: dirX, z: dirZ };
        this.knockbackPower = knockback * GUARD.blockKnockback;
        this.hooks.onBlock?.(this.position);
        Feel.impact({ trauma: heavyBlow ? 0.22 : 0.1, dirX, dirZ });

        if (this.stamina <= 0) {
          // Guard break: shield poise overrun — long stagger, a beat of
          // grace so the follow-up combo can't delete you inside it.
          this._setState(PlayerState.GUARD_BREAK);
          this.hitInvulnT = GUARD.breakGrace;
          this.hooks.onGuardBreak?.(this.position); // engine plays the crunch
          Feel.impact({ trauma: 0.4, dirX, dirZ });
        }
        return true;
      }
    }

    // Full unblocked damage. Stagger class rides the attacker's knockback
    // weight (see staggerClass): boss slams floor you, grunt shoves flinch.
    const cls = staggerClass(amount, knockback);
    const s = STAGGER[cls];
    this.health = Math.max(0, this.health - amount);
    this.hitInvulnT = s.invuln;
    this.knockbackDir = { x: dirX, z: dirZ };
    this.knockbackPower = knockback * s.knockScale;
    this._hitClass = cls;
    this.flashT = 0.14;
    this._setState(PlayerState.HIT);
    this.hooks.onHurt?.();
    // Directional trauma: the lens flinches along the blow's push, heavier
    // for the classes that actually read as impacts.
    Feel.impact({
      trauma: cls === 'knockdown' ? 0.45 : cls === 'heavy' ? 0.3 : 0.18,
      dirX,
      dirZ,
    });

    if (this.health <= 0) {
      this._setState(PlayerState.DEAD);
      this._deathT = 0;
      this.hooks.onDeath?.();
    }
    return true;
  }

  /* ===================== PER-FRAME UPDATE ===================== */

  update(dt, input, cameraYaw, combat, lockTarget = null) {
    const cfg = CONFIG.player;
    this._camYaw = cameraYaw; // idle-attack facing snap reads this in _tryAttack
    this._idleT += dt;
    this.stateT += dt;
    this._timeSinceSpend += dt;
    this._comboT += dt;                        // combo-chain silence timer
    this._exhaustT = Math.max(0, this._exhaustT - dt); // souls exhaustion fade
    this.hitInvulnT = Math.max(0, this.hitInvulnT - dt);
    this.flashT = Math.max(0, this.flashT - dt);
    this._updateFlash();

    // Frame-start snapshot: resolveCollisions sweeps THIS frame's real
    // translation through the collider set (no wall teleports).
    this._prevX = this.position.x;
    this._prevZ = this.position.z;

    // Guard state tracking — the shield is a STANCE, not a panic button: it
    // only comes up grounded in idle/mid-strafe (never mid-swing, mid-roll,
    // mid-heal or on the horse). The parry window anchors to the PRESS
    // timestamp InputManager recorded when guard went down, so a shield
    // held through an enemy's recovery never re-opens a free window.
    const wantsGuard = input.isGuarding();
    const canGuard = this.isGrounded
      && !this.mounted
      && (this.state === PlayerState.IDLE || this.state === PlayerState.MOVING);
    if (wantsGuard && canGuard) {
      if (!this.isGuarding) this.guardDuration = 0;
      this.guardDuration += dt;
      this.isGuarding = true;
      this._guardPressT = input.guardSince();
    } else {
      this.isGuarding = false;
      this.guardDuration = 0;
      this._guardPressT = -1;
    }

    // Jump physics & Gravity
    if (!this.isGrounded) {
      this.position.y += this.velocityY * dt;
      this.velocityY -= 20.0 * dt; // gravity
      const groundY = terrainHeight(this.position.x, this.position.z);
      if (this.position.y <= groundY) {
        this.position.y = groundY;
        this.velocityY = 0;
        this.isGrounded = true;
        this.hooks.onRollDust?.(this.position);
        if (this.state === PlayerState.JUMPING) {
          this._setState(PlayerState.IDLE);
        }
      }
    }

    const axes = input.getAxes();
    const hasInput = axes.x !== 0 || axes.z !== 0;

    const fwdX = -Math.sin(cameraYaw);
    const fwdZ = -Math.cos(cameraYaw);
    // Camera-right in Babylon's LEFT-handed frame = (fz, -fx) of the forward
    // vector = (-cos yaw, +sin yaw). The Three.js port kept the right-handed
    // (cos yaw, -sin yaw), which mirrored strafing: D went left, A went right.
    const rightX = -Math.cos(cameraYaw);
    const rightZ = Math.sin(cameraYaw);
    const mx = fwdX * axes.z + rightX * axes.x;
    const mz = fwdZ * axes.z + rightZ * axes.x;

    switch (this.state) {
      case PlayerState.IDLE:
      case PlayerState.MOVING:
      case PlayerState.JUMPING:
        this._updateMovement(dt, input, axes, hasInput, mx, mz, lockTarget);
        this._consumeActions(input, axes, mx, mz, combat, lockTarget);
        break;

      case PlayerState.ATTACKING:
        if (lockTarget && !lockTarget.dead) {
          const ldx = lockTarget.position.x - this.position.x;
          const ldz = lockTarget.position.z - this.position.z;
          this.facing = lerpAngle(this.facing, Math.atan2(ldx, ldz), Math.min(1, 14 * dt));
        }
        this._updateAttack(dt, combat, input, axes, mx, mz, lockTarget);
        break;

      case PlayerState.DODGING:
        this._updateDodge(dt);
        break;

      case PlayerState.GUARD_BREAK:
        // Longer than the old hard-coded 0.6 — a broken guard is a real
        // punish window now (GUARD.breakRecover), with breakGrace i-frames
        // granted at the break so a single follow-up can't delete you.
        if (this.stateT >= GUARD.breakRecover) {
          this._setState(PlayerState.IDLE);
        }
        break;

      case PlayerState.HIT:
        this._updateHit(dt);
        break;

      case PlayerState.HEALING:
        this._updateHeal(dt);
        break;

      case PlayerState.DEAD:
        this._updateDead(dt);
        break;

      default:
        break;
    }

    this._updateStamina(dt, input, hasInput);

    // Publish per-frame feel flags — CameraRig reads these live for sprint
    // FOV stretch, over-shoulder guard framing and the R-key realign yaw
    // (zero Engine wiring; see combat/feel.js).
    Feel.flags.sprint = this._sprinting;
    Feel.flags.speed = Math.hypot(this._velocity.x, this._velocity.z);
    Feel.flags.guarding = this.isGuarding;
    Feel.flags.grounded = this.isGrounded;
    Feel.flags.facing = this.facing;

    this.resolveCollisions(dt);
    this._syncModel();
    if (this.state !== PlayerState.DEAD) this._animate(dt, hasInput);
    this._animateGlb(dt);
  }

  /** Drive the open-source rigged GLB from the combat state machine. */
  _animateGlb(dt) {
    if (!this.glb) return;
    this.glb.update(dt);

    // The GLB owns its body tumble; skip the procedural model.rotation.x.
    switch (this.state) {
      case PlayerState.ATTACKING:
        // Clip comes from THIS swing's own kind, which _tryAttack captured
        // before advancing comboStep. Reading comboStep here selected the
        // NEXT step's clip instead, so the light combo played stab-cut-cut
        // while the damage table said cut-cut-thrust — the "my attack
        // animation runs backwards" report.
        this.glb.play(
          this.attackKind === 'heavy' || this.attackKind === 'plunge' || this.attackKind === 'art' || this.attackKind === 'crit_backstab' ? 'heavy'
            : this.attackKind === 'combo_2' || this.attackKind === 'crit_riposte' ? 'attack2'
              : this.attackKind === 'combo_1' ? 'attackAlt' : 'attack',
          { once: true, fade: 0.05 }
        );
        break;
      case PlayerState.DODGING:
        // Mounted dodge = the steed's evasive hop; the rider stays planted
        // (no forward roll off the saddle). Dismounted keeps the full roll
        // — or the backstep's lean, which never tumbles the body.
        if (this.mounted) {
          this.glb.play('sit', { fade: 0.08 });
          this.model.rotation.x = 0;
        } else {
          this.glb.play('dodge', { once: true, fade: 0.05 });
          this.model.rotation.x = this._dodgeKind === 'backstep'
            ? -0.35 * Math.sin(Math.PI * Math.min(this.stateT / this._dodgeDef.duration, 1))
            : 0;
        }
        break;
      case PlayerState.JUMPING:
      case PlayerState.GUARD_BREAK:
        // On the steed the knight stays planted in the saddle — the horse
        // arcs (Horse Y-sync) while the rider keeps the seated pose instead
        // of doing a standing jump roll off the horse's back.
        if (this.mounted) this.glb.play('sit', { fade: 0.1 });
        else this.glb.play('jump', { once: true, fade: 0.08 });
        this.model.rotation.x = 0;
        break;
      case PlayerState.HIT:
        this.glb.play('hit', { once: true, fade: 0.04 });
        // Knockdown pitches the ROOT onto the floor and back up (the hit
        // clip keeps playing on the rig underneath); lighter stagger classes
        // leave the root flat and let the clip sell the flinch.
        if (this._hitClass === 'knockdown') {
          const s = STAGGER.knockdown;
          const fall = Math.min(this.stateT / 0.22, 1);
          const riseStart = s.recover - 0.3;
          const rise = this.stateT > riseStart
            ? Math.min(1, (this.stateT - riseStart) / 0.3)
            : 0;
          this.model.rotation.x = (Math.PI / 2) * easeOut(fall) * (1 - easeInOut(rise));
        } else {
          this.model.rotation.x = 0;
        }
        break;
      case PlayerState.HEALING:
        this.glb.play('heal', { once: true, fade: 0.1 });
        this.model.rotation.x = 0;
        break;
      case PlayerState.DEAD:
        this.glb.play('death', { once: true, fade: 0.06, retrigger: false });
        break;
      default:
        if (this.mounted) this.glb.play('sit', { fade: 0.2 });   // seated in the saddle
        else if (this.isGuarding) this.glb.play('guard', { fade: 0.14 });
        else if (this.state === PlayerState.MOVING) this.glb.play(this._sprinting ? 'sprint' : 'walk', { fade: 0.14, timeScale: this._sprinting ? 1.15 : 1 });
        else this.glb.play('idle', { fade: 0.18 });
        this.model.rotation.x = 0;
        break;
    }
  }

  _updateMovement(dt, input, axes, hasInput, mx, mz, lockTarget) {
    const cfg = CONFIG.player;
    const len = Math.hypot(mx, mz);

    // Desired velocity: walk / guard-crawl / sprint gait — or zero when the
    // stick is neutral, in which case the body DECELERATES toward rest.
    let speed = cfg.walkSpeed;
    if (this.mounted) speed = CONFIG.horse.gallopSpeed;   // horseback travel
    else if (this.isGuarding) speed *= GUARD.speedMult;
    else if (this._sprinting) speed = cfg.sprintSpeed;

    let desX = 0;
    let desZ = 0;
    if (hasInput && len > 1e-4) {
      desX = (mx / len) * speed;
      desZ = (mz / len) * speed;
    }

    // ---- Velocity-based accel/decel (kills the ice-skating feel) ----
    // The old controller wrote position straight at full speed, so every
    // direction change was instantaneous. Approach the desired velocity at a
    // bounded rate instead: starts, stops and pivots carry weight, a sprint
    // builds up slower than it sheds, and the air keeps its own authority cap.
    let rate;
    if (!hasInput) rate = MOVE.decel;
    else if (!this.isGrounded) rate = MOVE.airAccel;
    else if (this.mounted) rate = MOVE.accel * MOVE.mountedAccel;
    else if (this.isGuarding) rate = MOVE.guardAccel;
    else if (this._sprinting) rate = MOVE.sprintAccel;
    else rate = MOVE.accel;

    const dvx = desX - this._velocity.x;
    const dvz = desZ - this._velocity.z;
    const dl = Math.hypot(dvx, dvz);
    if (dl > 1e-6) {
      const step = Math.min(dl, rate * dt);
      this._velocity.x += (dvx / dl) * step;
      this._velocity.z += (dvz / dl) * step;
    }

    // Integrate — resolveCollisions() sweeps this frame's real delta through
    // the collider set so wall contact slides instead of popping.
    this.position.x += this._velocity.x * dt;
    this.position.z += this._velocity.z * dt;

    const curSpeed = Math.hypot(this._velocity.x, this._velocity.z);

    // Facing: soft-strafe toward the target when locked, otherwise pivot to
    // the travel heading (idle keeps the current facing, as before).
    if (lockTarget && !lockTarget.dead) {
      const ldx = lockTarget.position.x - this.position.x;
      const ldz = lockTarget.position.z - this.position.z;
      this.facing = lerpAngle(this.facing, Math.atan2(ldx, ldz), Math.min(1, MOVE.lockTurnRate * dt));
    } else if (hasInput && curSpeed > 1e-4) {
      this.facing = lerpAngle(this.facing, Math.atan2(this._velocity.x, this._velocity.z), Math.min(1, MOVE.turnRate * dt));
    }

    // Walk-cycle phase follows REAL speed, so acceleration reads in the legs.
    this._walkPhase += dt * (curSpeed / cfg.walkSpeed) * 8.0;

    if (this.isGrounded && this.state !== PlayerState.JUMPING) {
      this.state = curSpeed > MOVE.minSpeed ? PlayerState.MOVING : PlayerState.IDLE;
    }
  }

  _consumeActions(input, axes, mx, mz, combat, lockTarget) {
    const action = input.consumeBuffered();
    if (!action) return;

    // Can't swing or chug from the saddle — attacking/healing dismounts you.
    if (this.mounted && (action === 'light' || action === 'heavy' || action === 'art' || action === 'heal')) {
      this.dismount();
      return;
    }

    if (action === 'light') {
      this._tryAttack('light', lockTarget, combat);
    } else if (action === 'heavy') {
      this._tryAttack('heavy', lockTarget, combat);
    } else if (action === 'art') {
      this._tryAttack('art', lockTarget, combat);
    } else if (action === 'jump') {
      this._tryJump();
    } else if (action === 'dodge') {
      // Pass camera-relative WORLD movement (mx, mz), not raw input axes.
      // dodgeDir is applied in world space by _updateDodge, so it must match
      // the same transform _updateMovement uses — otherwise rolls go in a
      // fixed input direction, opposite to how you actually walk.
      this._tryDodge({ x: mx, z: mz }, lockTarget);
    } else if (action === 'heal') {
      this._tryHeal();
    }
  }

  _updateAttack(dt, combat, input = null, axes = null, mx = 0, mz = 0, lockTarget = null) {
    const def = this.attackDef;
    if (!def) {
      this._setState(PlayerState.IDLE);
      return;
    }

    const baseStartup = def.baseStartup ?? def.startup;

    // ---- Heavy charge: hold Q / MMB past the windup to charge the blow ----
    // The swing waits at the TOP of the windup (up to HEAVY.charge.maxHold)
    // and gains up to +75% damage; releasing — or topping out the hold —
    // commits it (def.charged latches so a second press can't re-open the
    // hold) and the active window still plays out in full after a long hold.
    // A dodge buffered while charging feints out of the swing entirely.
    if (this.attackKind === 'heavy' && !def.charged) {
      const held = Boolean(input && (input.isDown('KeyQ') || input.mouseButtons?.has(1)));
      const withinHold = this.stateT < baseStartup + HEAVY.charge.maxHold;
      const charging = held && this.stateT >= baseStartup && withinHold;
      if (charging) {
        this._chargeT = this.stateT - baseStartup;
        def.startup = this.stateT + 1e-4; // hold AT the top of the windup
        if (input && input.peekBuffered() === 'dodge') {
          // Feint: consume the buffered dodge so it can't fire AGAIN on the
          // next idle frame, then bail out of the uncommitted swing.
          input.consumeBuffered();
          this.attackDef = null;
          this._chargeT = 0;
          this._setState(PlayerState.IDLE);
          this._tryDodge({ x: mx, z: mz }, lockTarget);
          return;
        }
      } else if (this.stateT >= baseStartup) {
        // Windup resolved — released, never held, or the hold cap hit.
        // Latch first so a second press mid-swing can't re-open the hold
        // (and double-apply the damage scale), then freeze the extended
        // windup at the accrued charge and scale the blow by hold time.
        def.charged = true;
        if (def.startup > baseStartup) {
          this._chargeT = Math.min(HEAVY.charge.maxHold, this.stateT - baseStartup);
          def.startup = baseStartup + this._chargeT;
          if (this._chargeT > 0) {
            def.damage = Math.round(
              def.damage * (1 + HEAVY.charge.damageScale * (this._chargeT / HEAVY.charge.maxHold))
            );
            Feel.impact({ fov: 0.05 }); // lens punch as the committed blow lands
            this._chargeT = 0;
          }
        }
      }
    }

    // Step into the swing: most of the lunge lands during startup so attacks
    // close distance like a souls-like instead of swinging on the spot. The
    // lunge phases out at the BASE windup so a held charge can't creep.
    const startup = Math.max(baseStartup, 1e-3);
    if (this.stateT < startup) {
      const taper = 1 - 0.65 * (this.stateT / startup); // fast entry, eased out
      const lungeSpeed = def.lunge ?? 5.0;
      this.position.x += Math.sin(this.facing) * lungeSpeed * taper * dt;
      this.position.z += Math.cos(this.facing) * lungeSpeed * taper * dt;
    }

    // Slash-arc VFX opens the active window once...
    if (!this.attackDidHit && this.stateT >= def.startup) {
      this.attackDidHit = true;
      this.hooks.onSlashVfx?.(
        this.position,
        this.facing,
        this.attackKind === 'art' || this.hasFlameBlade
          ? 'player_flame'
          : (this.attackKind.startsWith('combo') || this.attackKind === 'running'
            ? 'player_light'
            : 'player_heavy')
      );
    }

    // ...and the hit SAMPLE runs every frame of the active window: a target
    // that steps INTO the blade mid-swing still gets cut, while _hitTargets
    // holds the maxTargets cap across frames (light = single closest hit).
    if (this.attackDidHit && this.stateT < def.startup + def.active) {
      this._sampleSwing(combat, def);
    }

    const total = def.startup + def.active + def.recovery;

    // Recovery window: accept buffered inputs so combat flows — roll out of a
    // whiffed swing, chain the next combo hit, or estus. The committed TAIL
    // (def.lockout) still means something: chain/heal actions wait it out
    // (peeked, not consumed, so they can't expire in the queue), while a
    // dodge always cancels immediately — that's the panic button.
    if (input && this.stateT >= def.startup + def.active) {
      const committed = this.stateT >= total - def.lockout;
      const queued = input.peekBuffered(); // PEEK: only consume what we act on
      if (queued === 'dodge') {
        // Panic button: dodge cancels immediately, lockout or not.
        input.consumeBuffered();
        this._tryDodge({ x: mx, z: mz }, lockTarget);
        return;
      }
      const canChain = this.attackKind?.startsWith('combo') || this.attackKind === 'running';
      if (committed && queued === 'light' && canChain) {
        input.consumeBuffered();
        if (this._tryAttack('light', lockTarget, combat)) return;
      } else if (committed && queued === 'heavy') {
        input.consumeBuffered();
        if (this._tryAttack('heavy', lockTarget, combat)) return;
      } else if (committed && queued === 'heal') {
        input.consumeBuffered();
        this._tryHeal();
        return;
      }
      // Anything else (jump, interact…) STAYS queued: it can't succeed while
      // this swing owns the state, and the idle branch must still see it.
    }

    if (this.stateT >= total) {
      this.attackDef = null;
      this._critKind = null;
      this._critTarget = null;
      this._chargeT = 0;
      this._setState(this.isGrounded ? PlayerState.IDLE : PlayerState.JUMPING);
    }
  }

  /**
   * Per-frame active-window hit resolution. Replaces the old single sample
   * at window-open: contacts re-test every frame (a foe stepping into the
   * arc gets cut), each target can only be damaged once per swing, and the
   * swing's maxTargets cap holds across all frames — light stays the single
   * closest target (CombatSystem's invariant), cleaves stay at their table
   * value. Critical damage only ever applies to the opening's own victim,
   * and only if validateCritical still passes at blade contact.
   */
  _sampleSwing(combat, def) {
    if (!combat) return;
    const maxTargets = def.maxTargets ?? (def.damage >= 35 ? 2 : 1);
    if (this._hitTargets.size >= maxTargets) return;

    const candidates = combat.candidatesInCone(this, def);
    let landed = 0;
    let anyCrit = false;
    let critKind = null;   // which opening landed — reported to the engine

    for (const c of candidates) {
      if (this._hitTargets.has(c.target)) continue;
      if (this._hitTargets.size + landed >= maxTargets) break;

      let damage = def.damage;
      if (this._critKind) {
        if (c.target === this._critTarget && validateCritical(c.target, this._critKind, this)) {
          anyCrit = true; // def.damage already carries the crit number
          critKind = this._critKind;
        } else {
          // Wrong body, or the opening vanished mid-swing: the normal hit.
          damage = this._critBase;
          if (c.target === this._critTarget) {
            this._critKind = null;
            this._critTarget = null;
          }
        }
      }
      damage += this.attackBonus;

      const guardBreak = anyCrit
        || this.attackKind === 'heavy'
        || this.attackKind === 'art'
        || this.attackKind === 'plunge';
      c.target.takeDamage(damage, c.dirX, c.dirZ, def.knockback, guardBreak);
      this._hitTargets.add(c.target);
      landed += 1;
    }

    if (landed > 0) {
      // Heavy hit-stop rides the EXISTING Engine hook: heavy/plunge/crits
      // pass heavy=true (0.09 s freeze + heavy impact audio/shake).
      const heavyHit = anyCrit
        || this.attackKind === 'heavy'
        || this.attackKind === 'art'
        || this.attackKind === 'plunge';
      this.hooks.onHitEnemy?.(heavyHit, landed, critKind);
      if (anyCrit) Feel.impact({ trauma: 0.2, fov: 0.05 });
    }
  }

  _updateDodge(dt) {
    // Burst entry with a decelerating tail (DODGE.*.curve): the roll covers
    // ~4 m, the backstep pops ~2.3 m and sinks. Speed integrates the curve,
    // so the end-of-dodge velocity hands off into the locomotion accel
    // system instead of stopping dead (no more "dodge → frozen mid-step").
    const def = this._dodgeDef;
    const p = Math.min(this.stateT / def.duration, 1);
    const speed = def.speed * def.curve(p);
    this.position.x += this.dodgeDir.x * speed * dt;
    this.position.z += this.dodgeDir.z * speed * dt;

    if (this.stateT >= def.duration) {
      // Velocity handoff: keep ~40% of the exit speed so walking out of a
      // roll accelerates FROM the roll instead of from zero.
      const handoff = 0.4;
      this._velocity.x = this.dodgeDir.x * speed * handoff;
      this._velocity.z = this.dodgeDir.z * speed * handoff;
      this.model.rotation.x = 0;
      this._setState(PlayerState.IDLE);
    }
  }

  _updateHit(dt) {
    // Stagger class (see STAGGER / staggerClass) picks the recovery length:
    // light flinches, heavy reels, knockdown floors you — all with their own
    // post-hit grace so a boss combo can't stun-lock through the invuln.
    const s = STAGGER[this._hitClass] || STAGGER.light;
    const recover = s.recover;
    if (this.knockbackPower > 0) {
      const p = Math.max(0, 1 - this.stateT / recover);
      this.position.x += this.knockbackDir.x * this.knockbackPower * p * dt * 8;
      this.position.z += this.knockbackDir.z * this.knockbackPower * p * dt * 8;
    }
    if (this.stateT >= recover) {
      this.knockbackPower = 0;
      this._hitClass = 'light';
      this._setState(PlayerState.IDLE);
    }
  }

  _updateHeal(dt) {
    const cfg = CONFIG.player;
    const heal = cfg.heal;
    if (!this.healApplied && this.stateT >= heal.startup) {
      this.healApplied = true;
      this.estusCharges -= 1;
      this.health = Math.min(this.maxHealth, this.health + heal.amount);
      this.hooks.onHeal?.();
    }
    if (this.stateT >= heal.startup + heal.recovery) {
      this._setState(PlayerState.IDLE);
    }
  }

  _updateDead(dt) {
    this._deathT += dt;
    // The GLB's own death clip collapses the body; only tip the
    // procedural model when there is no rigged GLB loaded.
    if (this.glb) return;
    const p = Math.min(this._deathT / 0.8, 1);
    this.model.rotation.x = (Math.PI / 2) * easeOut(p); // was -(Math.PI / 2)
  }

  _updateStamina(dt, input, hasInput) {
    const cfg = CONFIG.player;
    const wantsSprint = input.isDown('ShiftLeft') || input.isDown('ShiftRight');
    const movable = (this.state === PlayerState.IDLE || this.state === PlayerState.MOVING) && !this.isGuarding;
    const canSprint = Boolean(movable && wantsSprint && hasInput && this.stamina > 0);

    if (canSprint) {
      this.stamina = Math.max(0, this.stamina - cfg.sprintStaminaDrain * dt);
      this._timeSinceSpend = 0;
      if (this.stamina <= 0) this._exhaustT = MOVE.exhaustDelay; // bottomed out
    } else if (this._timeSinceSpend > cfg.staminaRegenDelay + this._exhaustT) {
      // Regen resumes after the spend delay PLUS any exhaustion pause —
      // bottoming the bar hurts twice, like a souls stamina cliff.
      const regenRate = this.isGuarding ? cfg.staminaRegen * 0.45 : cfg.staminaRegen;
      this.stamina = Math.min(this.maxStamina, this.stamina + regenRate * dt);
    }
    this._sprinting = canSprint;
  }

  resolveCollisions(dt = 0) {
    // Sweep THIS frame's real translation (deltas snapshotted at update start:
    // locomotion, dodge, lunge and knockback all move position before we get
    // here) through the collider set in ≤0.28 m slices — wall contact becomes
    // a continuous slide instead of a single shove-out pop, and fast moves
    // can't tunnel through clustered geometry.
    const dx = this.position.x - this._prevX;
    const dz = this.position.z - this._prevZ;
    this.position.x = this._prevX;
    this.position.z = this._prevZ;
    sweepCircle(this.position, dx, dz, CONFIG.player.radius, this.colliders, CONFIG.arena.radius);

    // Wall damping: whatever translation the sweep had to undo was INTO a
    // wall — drop the velocity component that pushed us there so the body
    // slides along the surface instead of grinding against it every frame.
    const ox = dx - (this.position.x - this._prevX);
    const oz = dz - (this.position.z - this._prevZ);
    const ol = Math.hypot(ox, oz);
    if (ol > 1e-4) {
      const nx = ox / ol;
      const nz = oz / ol;
      const into = this._velocity.x * nx + this._velocity.z * nz;
      if (into < 0) {
        this._velocity.x -= nx * into;
        this._velocity.z -= nz * into;
      }
    }

    // Real relief: while grounded the player follows the heightfield at a
    // bounded climb rate (MOVE.groundClimbRate) — the old hard snap popped
    // on every uphill step. This must NOT run mid-jump: the airborne physics
    // owns Y until isGrounded flips back on landing.
    if (this.isGrounded) {
      const gy = terrainHeight(this.position.x, this.position.z);
      if (dt > 0) {
        this.position.y += (gy - this.position.y) * Math.min(1, MOVE.groundClimbRate * dt);
      } else {
        this.position.y = gy;
      }
    }
  }

  _updateFlash() {
    const flashing = this.flashT > 0;
    if (this.playerLight) {
      if (this.hasFlameBlade) {
        this.playerLight.diffuse = hexToColor3(0xffa24d);
        this.playerLight.intensity = 4.2;
      } else {
        this.playerLight.diffuse = hexToColor3(0xb4d0ff);
        this.playerLight.intensity = 3.2;
      }
    }
    for (const m of this._mats) {
      if (!hasEmissive(m)) continue;
      if (flashing) {
        writeEmissive(m, 0x8a1414, 0.85);
      } else if (this.hasFlameBlade && /sword|blade|weapon/i.test(m.name || m.b?.name || '')) {
        writeEmissive(m, 0xe85a18, 0.85);
      } else {
        writeEmissive(m, m.userData.baseEmissive, m.userData.baseEmissiveIntensity);
      }
    }
  }

  _clearFlash() {
    this.flashT = 0;
    for (const m of this._mats) {
      if (hasEmissive(m)) writeEmissive(m, 0x000000, m.userData.baseEmissiveIntensity ?? 1);
    }
  }

  _animate(dt, hasInput) {
    const P = this.parts;

    // 1. ATTACK ANIMATIONS
    if (this.state === PlayerState.ATTACKING) {
      this._animateAttack();
      return;
    }

    // 2. DODGE ROLL / BACKSTEP
    if (this.state === PlayerState.DODGING) {
      const def = this._dodgeDef;
      const p = Math.min(this.stateT / def.duration, 1);
      if (this._dodgeKind === 'backstep') {
        // No tumble — a quick lean-and-hop back, so the two dodges read
        // apart at a glance (and the backstep never hides your facing).
        this.model.rotation.x = -0.35 * Math.sin(Math.PI * p);
      } else {
        this.model.rotation.x = Math.PI * 2 * easeInOut(p); // was -Math.PI * 2
      }
      return;
    }

    // 3. JUMP
    if (this.state === PlayerState.JUMPING || !this.isGrounded) {
      this.model.rotation.x = 0;
      if (P.leftLeg) P.leftLeg.rotation.x = 0.55;
      if (P.rightLeg) P.rightLeg.rotation.x = -0.45;
      if (P.kneeL && P.kneeR) {
        P.kneeL.rotation.x = -0.85;
        P.kneeR.rotation.x = -0.7;
      }
      if (P.swordArm) P.swordArm.rotation.x = 0.85;
      if (P.shieldArm) P.shieldArm.rotation.x = -0.4;
      if (P.cape) P.cape.rotation.x = -0.55;
      return;
    }

    // 4. GUARD BREAK
    if (this.state === PlayerState.GUARD_BREAK) {
      const p = Math.min(this.stateT / GUARD.breakRecover, 1);
      if (P.shieldArm) P.shieldArm.rotation.x = -0.7 * (1 - p);
      if (P.swordArm) P.swordArm.rotation.x = -0.4 * (1 - p);
      this.model.rotation.x = -0.25 * (1 - p);
      return;
    }

    // 5. HIT — flinch weight follows the stagger class (see STAGGER)
    if (this.state === PlayerState.HIT) {
      const s = STAGGER[this._hitClass] || STAGGER.light;
      const p = Math.max(0, 1 - this.stateT / s.recover);

      if (this._hitClass === 'knockdown') {
        // Faceplant: pitch forward onto the ground, then push back up over
        // the tail of the recovery. (The GLB path repeats this root pitch
        // in _animateGlb, which runs after and owns the visible body.)
        const fall = Math.min(this.stateT / 0.22, 1);
        const riseStart = s.recover - 0.3;
        const rise = this.stateT > riseStart
          ? Math.min(1, (this.stateT - riseStart) / 0.3)
          : 0;
        this.model.rotation.x = (Math.PI / 2) * easeOut(fall) * (1 - easeInOut(rise));
        if (P.swordArm) P.swordArm.rotation.x = 0.9 * (1 - rise);
        if (P.shieldArm) P.shieldArm.rotation.x = -0.5 * (1 - rise);
        if (P.torso) P.torso.rotation.x = 0;
        return;
      }

      const amp = this._hitClass === 'heavy' ? 1.6 : 1; // heavy hits reel harder
      if (P.swordArm) P.swordArm.rotation.x = 0.4 * amp * p;
      if (P.shieldArm) P.shieldArm.rotation.x = -0.3 * amp * p;
      this.model.rotation.x = -0.18 * amp * p;
      return;
    }

    // 6. HEALING ESTUS
    if (this.state === PlayerState.HEALING) {
      const p = Math.min(this.stateT / CONFIG.player.heal.startup, 1);
      if (P.swordArm) P.swordArm.rotation.x = 2.4 * easeOut(p) - 0.4;
      if (P.shieldArm) P.shieldArm.rotation.x = 1.8 * easeOut(p) - 0.4;
      return;
    }

    // 7. SHIELD GUARD STANCE (HOLDING BLOCK)
    if (this.isGuarding) {
      this.model.rotation.x = 0;
      if (P.shieldArm) {
        P.shieldArm.rotation.x = 1.25;
        P.shieldArm.rotation.y = -0.75;
        P.shieldArm.rotation.z = 0.35;
      }
      if (P.swordArm) P.swordArm.rotation.x = 0.55;
      if (P.torso) P.torso.rotation.x = -0.12; // braced guard crouch
      if (P.cape) P.cape.rotation.x = -0.14;

      const moving = this.state === PlayerState.MOVING;
      const swing = moving ? Math.sin(this._walkPhase) : 0;
      if (P.leftLeg) P.leftLeg.rotation.x = -swing * 0.3;
      if (P.rightLeg) P.rightLeg.rotation.x = swing * 0.3;
      return;
    }

    // 8. NATURAL IDLE / MOVEMENT
    const moving = this.state === PlayerState.MOVING;
    const swing = moving ? Math.sin(this._walkPhase) : 0;
    const amp = moving ? (this._sprinting ? 0.6 : 0.42) : 0;

    this.model.rotation.x = 0;
    if (P.torso) P.torso.rotation.x = moving ? -(this._sprinting ? 0.18 : 0.08) : 0;
    if (P.leftLeg) P.leftLeg.rotation.x = -swing * amp;
    if (P.rightLeg) P.rightLeg.rotation.x = swing * amp;
    if (P.kneeL && P.kneeR) {
      P.kneeL.rotation.x = swing < 0 ? -Math.abs(swing) * amp * 1.8 : -0.05;
      P.kneeR.rotation.x = swing > 0 ? -Math.abs(swing) * amp * 1.8 : -0.05;
    }
    if (P.swordArm) P.swordArm.rotation.x = 0.15 + swing * amp * 0.55;
    if (P.shieldArm) P.shieldArm.rotation.x = -0.08 - swing * amp * 0.55;
    if (P.forearmR) P.forearmR.rotation.x = 0.2 + Math.abs(swing) * 0.25;
    if (P.cape) P.cape.rotation.x = -((this._sprinting ? 0.45 : moving ? 0.2 : 0.1) + Math.sin(this._walkPhase * 0.5) * 0.04);

    if (!moving) {
      // Natural idle breathing
      const breath = Math.sin(this._idleT * 1.8) * 0.04;
      P.torso.position.y = 1.28 + breath;
      P.head.position.y = 1.68 + breath;
      P.head.rotation.y = -Math.sin(this._idleT * 0.45) * 0.15;
    } else {
      P.head.rotation.y = 0;
    }

    const bob = (moving && this.isGrounded) ? Math.abs(Math.sin(this._walkPhase)) * (this._sprinting ? 0.08 : 0.05) : 0;
    const yOff = this.mounted ? CONFIG.horse.mountHeight : 0;   // rider sits on the steed
    this.model.position.y = this.position.y + yOff + bob;
  }

  _animateAttack() {
    const def = this.attackDef;
    const P = this.parts;
    const t = this.stateT;
    const windup = def.startup;
    const activeEnd = def.startup + def.active;

    if (this.attackKind === 'art') {
      // Weapon Art — Ashen Lunge: a low, wide two-handed sweep that rides
      // the long forward lunge (the body pitches INTO the reach).
      if (t < windup) {
        const p = easeOut(t / windup);
        P.swordArm.rotation.x = 0.15 + 0.5 * p;
        P.swordArm.rotation.z = 1.15 * p;
        P.torso.rotation.y = -0.55 * p;
        this.model.rotation.x = 0.22 * p;
      } else if (t < activeEnd) {
        const p = easeInOut((t - windup) / def.active);
        P.swordArm.rotation.x = 0.65 - 0.5 * p;
        P.swordArm.rotation.z = 1.15 - 2.3 * p;
        P.torso.rotation.y = -0.55 + 1.2 * p;
        this.model.rotation.x = 0.22 - 0.1 * p;
      } else {
        const p = easeOut((t - activeEnd) / def.recovery);
        P.swordArm.rotation.x = 0.15 + 0.0 * p;
        P.swordArm.rotation.z = -1.15 + 1.15 * p;
        P.torso.rotation.y = 0.65 - 0.65 * p;
        this.model.rotation.x = 0.12 - 0.12 * p;
      }
      P.shieldArm.rotation.x = -0.5;
    } else if (this.attackKind === 'heavy' || this.attackKind === 'plunge' || this.attackKind === 'crit_backstab') {
      // Massive Overhead Leaping Chop (backstab reuses it — the big
      // commitment swing from behind reads right for both)
      if (t < windup) {
        const p = easeOut(t / windup);
        P.swordArm.rotation.x = 0.15 + 2.3 * p;
        this.model.rotation.x = 0.15 * p;
      } else if (t < activeEnd) {
        const p = easeInOut((t - windup) / def.active);
        P.swordArm.rotation.x = 2.45 - 3.4 * p;
        this.model.rotation.x = 0.15 - 0.35 * p;
      } else {
        const p = easeOut((t - activeEnd) / def.recovery);
        P.swordArm.rotation.x = -0.95 + 1.1 * p;
        this.model.rotation.x = -0.2 + 0.2 * p;
      }
      P.shieldArm.rotation.x = -0.35;
    } else if (this.attackKind === 'combo_1') {
      // Combo 2: Back-Slash Left to Right
      if (t < windup) {
        const p = easeOut(t / windup);
        P.swordArm.rotation.x = 0.2 + 1.2 * p;
        P.swordArm.rotation.z = 0.6 * p; // Z rotations keep their sign
      } else if (t < activeEnd) {
        const p = easeInOut((t - windup) / def.active);
        P.swordArm.rotation.x = 1.4 - 2.0 * p;
        P.swordArm.rotation.z = 0.6 - 1.2 * p;
      } else {
        const p = easeOut((t - activeEnd) / def.recovery);
        P.swordArm.rotation.x = -0.6 + 0.75 * p;
        P.swordArm.rotation.z = -0.6 + 0.6 * p;
      }
      P.shieldArm.rotation.x = -0.25;
    } else if (this.attackKind === 'combo_2' || this.attackKind === 'crit_riposte') {
      // Combo 3: Forward Lunging Power Thrust (riposte is the same stab —
      // the punish for a parry reads as a committed thrust either way)
      if (t < windup) {
        const p = easeOut(t / windup);
        P.swordArm.rotation.x = 0.15 + 0.6 * p;
        P.torso.rotation.y = -0.4 * p;
      } else if (t < activeEnd) {
        const p = easeInOut((t - windup) / def.active);
        P.swordArm.rotation.x = 0.75 + 0.8 * p;
        P.torso.rotation.y = -0.4 + 0.8 * p;
      } else {
        const p = easeOut((t - activeEnd) / def.recovery);
        P.swordArm.rotation.x = 1.55 - 1.4 * p;
        P.torso.rotation.y = 0.4 - 0.4 * p;
      }
      P.shieldArm.rotation.x = 0.4;
    } else {
      // Combo 0: Horizontal Slash Right to Left (also the sprint strike)
      if (t < windup) {
        const p = easeOut(t / windup);
        P.swordArm.rotation.x = 0.15 + 1.2 * p;
        P.swordArm.rotation.z = -0.55 * p;
      } else if (t < activeEnd) {
        const p = easeInOut((t - windup) / def.active);
        P.swordArm.rotation.x = 1.35 - 2.0 * p;
        P.swordArm.rotation.z = -0.55 + 1.1 * p;
      } else {
        const p = easeOut((t - activeEnd) / def.recovery);
        P.swordArm.rotation.x = -0.65 + 0.8 * p;
        P.swordArm.rotation.z = 0.55 - 0.55 * p;
      }
      P.shieldArm.rotation.x = -0.2;
    }
  }

  _syncModel() {
    const yOff = this.mounted ? CONFIG.horse.mountHeight : 0;   // rider sits on the steed
    // Slide ahead along travel (toward the head) so the seat sits behind the
    // withers instead of mid-body. toward-head = (sin facing, cos facing).
    const fwd = this.mounted ? CONFIG.horse.seatZ : 0;
    this.model.position.set(
      this.position.x + Math.sin(this.facing) * fwd,
      this.position.y + yOff,
      this.position.z + Math.cos(this.facing) * fwd
    );
    // The knight GLB's __root__ carries a baked 180° Y quaternion (R_y(π)) that
    // Babylon applies (Euler rotation.y is ignored while rotationQuaternion is set).
    // Net visual yaw = model.rotation.y + π; that must equal travel `facing`
    // (atan2 of move dir), so model.rotation.y = facing − π. Using −facing made
    // the knight face camera-travel-opposite (moonwalk) except at facing=π/2.
    this.model.rotation.y = this.facing - Math.PI;
    // Contact shadow rides the terrain with you. position.y IS the
    // heightfield now — the old pin at 0.012 buried the disc on any slope,
    // and the old scale keyed to position.y (written when y was air time
    // and always 0) shrank it to 27% on a 3m hill.
    this.shadow.position.set(this.position.x, this.position.y + 0.012, this.position.z);
    this.shadow.scaling.set(1, 1, 1);
  }
}
