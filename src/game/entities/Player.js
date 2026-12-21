/* ============================================================
   Player — The Last Developer.
   Complete Soulslike combat mechanics:
     • 3-Hit Melee Combo Chain (Slash 1 -> Slash 2 -> Thrust)
     • Shield Guard / Block (Hold Right Click): 85% damage absorption
     • Shield Parry (Tap block on impact): 100% deflection & attacker stagger
     • Jump & Plunge Attack (F key)
     • Dodge Roll with i-frames (Space)
     • Estus Heal (E key)
     • Sprint with stamina management (Shift)
     • Dynamic character lantern self-illumination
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
import { resolveCircleColliders } from '../systems/collision.js';
import { terrainHeight } from '../systems/terrain.js';
import { getEmissiveHex, hexToColor3, setEmissive, unlitMat } from '../core/babylonKit.js';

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
    this.hooks = hooks; // { onSwing, onHitEnemy, onHurt, onDeath, onHeal, onDodge, onSlashVfx, onRollDust, onBlock, onParry, onJump }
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

  _tryAttack(kind = 'light', lockTarget = null) {
    const cfg = CONFIG.player;
    const isHeavy = kind === 'heavy';
    const isPlunge = !this.isGrounded;

    let staminaCost = isHeavy ? cfg.heavyAttack.stamina : cfg.lightAttack.stamina;
    if (this.stamina < staminaCost) return false;

    this.stamina -= staminaCost;
    this._timeSinceSpend = 0;

    let def;
    if (isPlunge) {
      def = {
        damage: 48,
        startup: 0.12,
        active: 0.25,
        recovery: 0.45,
        range: 3.2,
        arc: Math.PI,
        knockback: 7.0,
      };
      this.attackKind = 'plunge';
    } else if (isHeavy) {
      def = { ...cfg.heavyAttack };
      this.attackKind = 'heavy';
    } else {
      // 3-Hit Light Attack Combo Chain
      const step = this.comboStep % 3;
      if (step === 0) {
        def = { damage: 18, startup: 0.14, active: 0.12, recovery: 0.3, range: 2.6, arc: 1.25, knockback: 3.0 };
      } else if (step === 1) {
        def = { damage: 24, startup: 0.12, active: 0.12, recovery: 0.32, range: 2.7, arc: 1.3, knockback: 3.5 };
      } else {
        def = { damage: 34, startup: 0.2, active: 0.14, recovery: 0.45, range: 3.2, arc: 0.6, knockback: 5.5 };
      }
      this.attackKind = `combo_${step}`;
      this.comboStep = (this.comboStep + 1) % 3;
    }

    if (this.hasFlameBlade) {
      def.damage = Math.round(def.damage * 1.5);
    }

    this.attackDef = def;
    this.attackDidHit = false;
    // Swing where you're LOOKING: with no lock-on, an idle attack snaps to
    // camera-forward instead of the last walk direction. (Locked attacks are
    // re-aimed at the target every frame in update()'s ATTACKING case.)
    if (!lockTarget || lockTarget.dead) {
      this.facing = Math.atan2(-Math.sin(this._camYaw ?? 0), -Math.cos(this._camYaw ?? 0));
    }
    this._setState(PlayerState.ATTACKING);
    this.hooks.onSwing?.(isHeavy || isPlunge);
    return true;
  }

  _tryJump() {
    if (!this.isGrounded || this.stamina < 14) return false;
    if (this.state === PlayerState.ATTACKING || this.state === PlayerState.DODGING) return false;

    this.stamina -= 14;
    this._timeSinceSpend = 0;
    this.velocityY = 8.2;
    this.isGrounded = false;
    this._setState(PlayerState.JUMPING);
    this.hooks.onJump?.();
    return true;
  }

  _tryDodge(axes, lockTarget = null) {
    const cfg = CONFIG.player;
    if (this.stamina < cfg.dodge.stamina) return false;
    this.stamina -= cfg.dodge.stamina;
    this._timeSinceSpend = 0;

    if (axes.x !== 0 || axes.z !== 0) {
      const len = Math.hypot(axes.x, axes.z);
      this.dodgeDir = { x: axes.x / len, z: axes.z / len };
    } else if (lockTarget && !lockTarget.dead) {
      const edx = this.position.x - lockTarget.position.x;
      const edz = this.position.z - lockTarget.position.z;
      const elen = Math.hypot(edx, edz) || 1;
      this.dodgeDir = { x: edx / elen, z: edz / elen };
    } else {
      this.dodgeDir = { x: -Math.sin(this.facing), z: -Math.cos(this.facing) };
    }

    this.facing = Math.atan2(this.dodgeDir.x, this.dodgeDir.z);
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
   * Damage entry point with SHIELD GUARD & PARRYING
   */
  takeDamage(amount, dirX, dirZ, knockback = 0) {
    const cfg = CONFIG.player;
    // Level-scaled threat (CONFIG.ai.threat): per-level enemy damage keeps
    // hits meaningful against the player's +24 HP/level growth. Scaled before
    // the guard so blocked chip damage and stamina cost scale too.
    amount *= threatMults(Progress.level).dmg;
    if (this.state === PlayerState.DEAD) return false;
    if (this.hitInvulnT > 0) return false;
    if (this.state === PlayerState.DODGING && this.stateT < cfg.dodge.iframes) {
      return false; // dodge i-frames
    }

    // ---- SHIELD BLOCKING & PARRY CHECK ----
    if (this.isGuarding && this.stamina > 4) {
      // Calculate dot product between player facing and vector pointing to attacker
      const fx = Math.sin(this.facing);
      const fz = Math.cos(this.facing);
      // dirX, dirZ is from attacker to player. So vector to attacker is (-dirX, -dirZ).
      const dotToAttacker = fx * (-dirX) + fz * (-dirZ);

      // Facing attacker within front 160 degrees
      if (dotToAttacker > 0.15) {
        // 1. PERFECT PARRY WINDOW (within 0.22s of raising guard)
        const parryThreshold = this.hasMasterGuard ? 0.32 : 0.22;
        if (this.guardDuration < parryThreshold) {
          this.hitInvulnT = 0.5;
          this.stamina = Math.min(this.maxStamina, this.stamina + 15);
          this.hooks.onParry?.(this.position);
          return 'parry'; // Staggers the attacker!
        }

        // 2. REGULAR SHIELD BLOCK
        const absorption = this.hasMasterGuard ? 0.92 : 0.85;
        const chipDamage = Math.max(1, Math.round(amount * (1 - absorption)));
        const staminaCost = amount * 0.65;

        this.health = Math.max(0, this.health - chipDamage);
        this.stamina = Math.max(0, this.stamina - staminaCost);
        this.flashT = 0.08;
        this.knockbackDir = { x: dirX, z: dirZ };
        this.knockbackPower = knockback * 0.35;
        this.hooks.onBlock?.(this.position);

        if (this.stamina <= 0) {
          this._setState(PlayerState.GUARD_BREAK);
        }
        return true;
      }
    }

    // Full unblocked damage
    this.health = Math.max(0, this.health - amount);
    this.hitInvulnT = cfg.hitInvuln;
    this.knockbackDir = { x: dirX, z: dirZ };
    this.knockbackPower = knockback;
    this.flashT = 0.14;
    this._setState(PlayerState.HIT);
    this.hooks.onHurt?.();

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
    this.hitInvulnT = Math.max(0, this.hitInvulnT - dt);
    this.flashT = Math.max(0, this.flashT - dt);
    this._updateFlash();

    // Guard state tracking
    const wantsGuard = input.isGuarding();
    if (wantsGuard) {
      if (!this.isGuarding) this.guardDuration = 0;
      this.guardDuration += dt;
      this.isGuarding = true;
    } else {
      this.isGuarding = false;
      this.guardDuration = 0;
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
        if (this.stateT >= 0.6) {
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
    this.resolveCollisions();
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
          this.attackKind === 'heavy' || this.attackKind === 'plunge' ? 'heavy'
            : this.attackKind === 'combo_2' ? 'attack2'
              : this.attackKind === 'combo_1' ? 'attackAlt' : 'attack',
          { once: true, fade: 0.05 }
        );
        break;
      case PlayerState.DODGING:
        // Mounted dodge = the steed's evasive hop; the rider stays planted
        // (no forward roll off the saddle). Dismounted keeps the full roll.
        if (this.mounted) this.glb.play('sit', { fade: 0.08 });
        else this.glb.play('dodge', { once: true, fade: 0.05 });
        this.model.rotation.x = 0;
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
        this.model.rotation.x = 0;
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

    // Speed modifiers (Guarding = slower, Sprint = faster)
    let speed = cfg.walkSpeed;
    if (this.mounted) speed = CONFIG.horse.gallopSpeed;   // horseback travel
    else if (this.isGuarding) speed *= 0.65;
    else if (this._sprinting) speed = cfg.sprintSpeed;

    if (hasInput && len > 1e-4) {
      const nx = mx / len;
      const nz = mz / len;
      this.position.x += nx * speed * dt;
      this.position.z += nz * speed * dt;

      if (lockTarget && !lockTarget.dead) {
        const ldx = lockTarget.position.x - this.position.x;
        const ldz = lockTarget.position.z - this.position.z;
        this.facing = lerpAngle(this.facing, Math.atan2(ldx, ldz), Math.min(1, 12 * dt));
      } else {
        this.facing = lerpAngle(this.facing, Math.atan2(nx, nz), Math.min(1, 14 * dt));
      }
      this._walkPhase += dt * (this._sprinting ? 12 : 8.0);
    } else if (lockTarget && !lockTarget.dead) {
      const ldx = lockTarget.position.x - this.position.x;
      const ldz = lockTarget.position.z - this.position.z;
      this.facing = lerpAngle(this.facing, Math.atan2(ldx, ldz), Math.min(1, 12 * dt));
    }

    if (this.isGrounded && this.state !== PlayerState.JUMPING) {
      this.state = hasInput ? PlayerState.MOVING : PlayerState.IDLE;
    }
  }

  _consumeActions(input, axes, mx, mz, combat, lockTarget) {
    const action = input.consumeBuffered();
    if (!action) return;

    // Can't swing or chug from the saddle — attacking/healing dismounts you.
    if (this.mounted && (action === 'light' || action === 'heavy' || action === 'heal')) {
      this.dismount();
      return;
    }

    if (action === 'light') {
      this._tryAttack('light', lockTarget);
    } else if (action === 'heavy') {
      this._tryAttack('heavy', lockTarget);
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

    // Step into the swing: most of the lunge lands during startup so attacks
    // close distance like a souls-like instead of swinging on the spot.
    const startup = Math.max(def.startup, 1e-3);
    if (this.stateT < startup) {
      const taper = 1 - 0.65 * (this.stateT / startup); // fast entry, eased out
      const lungeSpeed = def.lunge ?? 5.0;
      this.position.x += Math.sin(this.facing) * lungeSpeed * taper * dt;
      this.position.z += Math.cos(this.facing) * lungeSpeed * taper * dt;
    }

    // Trigger slash arc VFX & hit sample at active window
    if (!this.attackDidHit && this.stateT >= def.startup) {
      this.attackDidHit = true;
      this.hooks.onSlashVfx?.(
        this.position,
        this.facing,
        this.attackKind.startsWith('combo') ? 'player_light' : 'player_heavy'
      );

      const hits = combat ? combat.sampleMelee(this, def) : [];
      if (hits.length > 0) {
        for (const h of hits) {
          h.target.takeDamage(def.damage + this.attackBonus, h.dirX, h.dirZ, def.knockback);
        }
        this.hooks.onHitEnemy?.(this.attackKind === 'heavy' || this.attackKind === 'plunge', hits.length);
      }
    }

    const total = def.startup + def.active + def.recovery;

    // Recovery window: accept buffered inputs so combat flows — roll out of a
    // whiffed swing, chain the next combo hit, or estus. Without this every
    // attack locks you in place for its full recovery (the "clunky" feel).
    if (this.stateT >= def.startup + def.active && input) {
      const queued = input.consumeBuffered();
      if (queued === 'dodge') {
        this._tryDodge({ x: mx, z: mz }, lockTarget);
        return;
      }
      if (queued === 'light' && this.attackKind?.startsWith('combo')) {
        if (this._tryAttack('light', lockTarget)) return;
      }
      if (queued === 'heavy' && this._tryAttack('heavy', lockTarget)) return;
      if (queued === 'heal') {
        this._tryHeal();
        return;
      }
    }

    if (this.stateT >= total) {
      this.attackDef = null;
      this._setState(this.isGrounded ? PlayerState.IDLE : PlayerState.JUMPING);
    }
  }

  _updateDodge(dt) {
    const cfg = CONFIG.player;
    this.position.x += this.dodgeDir.x * cfg.dodge.speed * dt;
    this.position.z += this.dodgeDir.z * cfg.dodge.speed * dt;
    if (this.stateT >= cfg.dodge.duration) {
      this.model.rotation.x = 0;
      this._setState(PlayerState.IDLE);
    }
  }

  _updateHit(dt) {
    const recover = 0.28;
    if (this.knockbackPower > 0) {
      const p = Math.max(0, 1 - this.stateT / recover);
      this.position.x += this.knockbackDir.x * this.knockbackPower * p * dt * 8;
      this.position.z += this.knockbackDir.z * this.knockbackPower * p * dt * 8;
    }
    if (this.stateT >= recover) {
      this.knockbackPower = 0;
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
    } else if (this._timeSinceSpend > cfg.staminaRegenDelay) {
      const regenRate = this.isGuarding ? cfg.staminaRegen * 0.45 : cfg.staminaRegen;
      this.stamina = Math.min(this.maxStamina, this.stamina + regenRate * dt);
    }
    this._sprinting = canSprint;
  }

  resolveCollisions() {
    resolveCircleColliders(
      this.position,
      CONFIG.player.radius,
      this.colliders,
      CONFIG.arena.radius
    );
    // Real relief: while grounded the player stands on the heightfield. This
    // must NOT run mid-jump — clamping Y every frame snapped the player back
    // to the floor (terrainHeight is 0 on the flat world) and broke jumping.
    // The airborne physics owns Y until isGrounded flips back on landing.
    if (this.isGrounded) {
      this.position.y = terrainHeight(this.position.x, this.position.z);
    }
  }

  _updateFlash() {
    const flashing = this.flashT > 0;
    for (const m of this._mats) {
      if (!hasEmissive(m)) continue;
      if (flashing) {
        writeEmissive(m, 0x8a1414, 0.85);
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

    // 2. DODGE ROLL
    if (this.state === PlayerState.DODGING) {
      const cfg = CONFIG.player;
      const p = Math.min(this.stateT / cfg.dodge.duration, 1);
      this.model.rotation.x = Math.PI * 2 * easeInOut(p); // was -Math.PI * 2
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
      const p = Math.min(this.stateT / 0.6, 1);
      if (P.shieldArm) P.shieldArm.rotation.x = -0.7 * (1 - p);
      if (P.swordArm) P.swordArm.rotation.x = -0.4 * (1 - p);
      this.model.rotation.x = -0.25 * (1 - p);
      return;
    }

    // 5. HIT FLINCH
    if (this.state === PlayerState.HIT) {
      const p = Math.max(0, 1 - this.stateT / 0.28);
      if (P.swordArm) P.swordArm.rotation.x = 0.4 * p;
      if (P.shieldArm) P.shieldArm.rotation.x = -0.3 * p;
      this.model.rotation.x = -0.18 * p;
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

    if (this.attackKind === 'heavy' || this.attackKind === 'plunge') {
      // Massive Overhead Leaping Chop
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
    } else if (this.attackKind === 'combo_2') {
      // Combo 3: Forward Lunging Power Thrust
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
      // Combo 0: Horizontal Slash Right to Left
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
