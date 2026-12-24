/* ============================================================
   Husk — Hollow Husk enemy.
   Deterministic AI state machine:
     IDLE (mode: patrol / investigate / delayed-wake) → CHASE
     (perception-driven hunt, pack commit gating, arc approach)
     → WINDUP (telegraph: arms raise, ember core flares, tracking
     slows, GROUND DECAL painted) → STRIKE (lunge + single hit
     sample) → RECOVER → COOLDOWN.
   Archetype brains (ranged hexer casts, stalker leaps, poise
   thresholds) live in ../ai/archetypes.js; senses in
   ../ai/perception.js; pack manners in ../ai/squad.js.
   WINDUP/STRIKE have poise (can't be staggered) until the poise
   meter fills; backstabs always break it. Death sinks and fades.
   ============================================================ */

import {
  DynamicTexture,
  Mesh,
  MeshBuilder,
  Sprite,
  SpriteManager,
  Vector3,
} from '@babylonjs/core';
import { CONFIG, EnemyState, PlayerState, threatMults } from '../config.js';
import { Progress } from '../systems/Progress.js';
import { terrainHeight } from '../systems/terrain.js';
import { createHuskModel } from './HuskModel.js';
import { loadGlbActor } from './GlbActor.js';
import { resolveCircleColliders, separateCircles } from '../systems/collision.js';
import {
  standardMat, unlitMat, setEmissive, getEmissiveHex, hslColor3, color3ToHex, Engine,
} from '../core/babylonKit.js';
/* ---- AI layer (agent:ashen-ai) ---- */
import { resolveBrain } from '../ai/archetypes.js';
import { updatePerception, memoryExpired, hasLineOfSight } from '../ai/perception.js';
import {
  registerSquadMember, unregisterSquadMember, packMates, canCommit,
  openLaneSide, wakeDelay, packCasting, packTelegraphing,
} from '../ai/squad.js';
import { Telegraph } from '../ai/telegraph.js';
import { spawnBolt } from '../ai/bolt.js';

function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function easeOut(p) {
  return 1 - (1 - p) * (1 - p);
}

/**
 * Give a procedural Babylon material Three-style accessors so the
 * hit-flash / death-fade code below keeps working for BOTH the
 * procedural husk materials and the GLB CompatMaterial facade.
 * (GLB materials already expose these — they pass through untouched.)
 */
function withThreeStyleMaterial(mat) {
  if (mat.emissive) return mat; // already facaded
  if (!mat.userData) mat.userData = {}; // Babylon materials lack userData
  mat.emissive = {
    getHex: () => getEmissiveHex(mat),
    setHex: (h) => setEmissive(mat, h, mat._emI ?? 1),
    clone() {
      const h = getEmissiveHex(mat);
      return { getHex: () => h, setHex: (x) => setEmissive(mat, x, mat._emI ?? 1) };
    },
  };
  Object.defineProperty(mat, 'emissiveIntensity', {
    get: () => mat._emI ?? 1,
    set: (v) => setEmissive(mat, mat._emHex ?? getEmissiveHex(mat), v),
    configurable: true,
  });
  Object.defineProperty(mat, 'opacity', {
    get: () => mat.alpha ?? 1,
    set: (v) => { mat.alpha = v; },
    configurable: true,
  });
  Object.defineProperty(mat, 'transparent', {
    get: () => (mat.alpha ?? 1) < 1 || mat._transparent === true,
    set: (v) => { mat._transparent = v; if (v) mat.alphaMode = Engine.ALPHA_COMBINE; },
    configurable: true,
  });
  return mat;
}

const HIT_RECOVER = 0.35;

export class Husk {
  constructor(scene, colliders, spawn, hooks = {}, options = {}) {
    this._scene = scene;
    this.colliders = colliders;
    this.spawn = { ...spawn };
    this.hooks = hooks; // { onWindup, onStrike, onDeath }
    this.isMiniBoss = Boolean(options.isMiniBoss);
    // Variant selection (husk | brute | stalker | hexer). The merged brain
    // (stats + AI profile + model look) comes from ../ai/archetypes.js so
    // new types never require config.js edits. MUST come before the health
    // line below reads this.cfg.
    this.variant = options.variant || 'husk';
    const brain = resolveBrain(this.variant, CONFIG);
    this.cfg = brain.cfg;
    // AI personality: sensory defaults ← config defaults ← variant ← type.
    this.ai = brain.ai;
    // "look" = model/clips/tint/height/name (the old enemyTypes entry,
    // now merged with the archetype spec — hexer lives ONLY in archetypes).
    this.vt = brain.look;
    // Hitbox radius the player's swings test against (CombatSystem reads
    // target.radius, else falls back to 0.6). Scaled-up mini-bosses widen too.
    this.radius = this.isMiniBoss ? this.cfg.radius * 1.4 : this.cfg.radius;
    if (this.isMiniBoss) this.ai.poise = 120; // guardians trade through chip hits
    this.name = options.name || (this.isMiniBoss ? 'Cursed Executioner' : (this.vt?.name || 'Hollow Husk'));
    this.tint = options.tint || 0xa855f7; // guardian mini-boss glow colour

    const model = createHuskModel(scene);
    this.model = model.root;
    this.parts = model.parts;
    this.emberMaterial = model.emberMaterial;

    if (this.isMiniBoss) {
      this.model.scaling.set(1.4, 1.4, 1.4);
      this.emberMaterial.emissive.setHex(0xa855f7); // Corrupted violet flames
      // Massive executioner cleaver blade on right arm
      const cleaver = MeshBuilder.CreateBox('cleaver', { width: 0.24, height: 1.1, depth: 0.05 }, scene);
      const cleaverMat = standardMat(scene, { color: 0x64748b, metalness: 0.8, roughness: 0.3 });
      cleaverMat.maxSimultaneousLights = 6;
      withThreeStyleMaterial(cleaverMat);
      cleaver.material = cleaverMat;
      cleaver.position.set(0, -0.75, 0.1);
      cleaver.parent = this.parts.armR; // direct parent (addChild would
      // world-pin the cleaver at the origin — same trap as the GLB swap below)
    }

    // Blob shadow
    const shadowRadius = this.isMiniBoss ? 0.75 : 0.5;
    this.shadow = MeshBuilder.CreateDisc('huskShadow', { radius: shadowRadius, tessellation: 18 }, scene);
    const shadowMat = unlitMat(scene, { color: 0x000000, alpha: 0.55 });
    shadowMat.disableDepthWrite = true;
    withThreeStyleMaterial(shadowMat);
    this.shadow.material = shadowMat;
    this.shadow.rotation.x = Math.PI / 2; // flat on the ground (was -PI/2 in Three)
    this.shadow.position.y = 0.011;

    this.position = new Vector3(spawn.x, 0, spawn.z);
    this.facing = Math.atan2(-spawn.x, -spawn.z);
    this.state = EnemyState.IDLE;

    // Park the visual at its spawn right away. _syncModel() is only called
    // from update(), which never runs in title mode, so without this every
    // husk model sat at the world origin and piled up in the central plaza.
    this.model.position.set(this.position.x, 0, this.position.z);
    this.model.rotation.set(0, this.facing - Math.PI, 0);
    this.stateT = 0;

    // Level-scaled HP (CONFIG.ai.threat): per-level attack gains one-shot
    // flat husks, so grunts and mini-bosses scale with Progress.level.
    this._baseMaxHealth = this.isMiniBoss ? CONFIG.husk.miniBossMaxHealth : this.cfg.maxHealth;
    this.maxHealth = Math.round(this._baseMaxHealth * threatMults(Progress.level).hp);
    this.health = this.maxHealth;
    this.dead = false;
    this.flashT = 0;
    this.strikeDir = { x: 0, z: 0 };
    this.strikeDidHit = false;
    this.knockbackDir = { x: 0, z: 0 };
    this.knockbackPower = 0;
    this._shamble = Math.random() * 10;
    this._deathT = 0;
    // Combat-maneuver state: husks take turns attacking, the rest circle
    this.attackToken = true;
    this._strafeSide = Math.random() < 0.5 ? -1 : 1;
    this._strafeFlipT = 1.5 + Math.random() * 3;
    this._windupJitter = 0;
    // Pack personality: every husk re-approaches on its own cadence and lane
    // so squads fan into arcs instead of moving as one blob.
    this._atkCdScale = 0.85 + Math.random() * 0.4;
    this._lane = 0.2 + Math.random() * 0.4;
    this._willFeint = false;
    this._delayedHeavy = false;   // this swing is the long-windup, heavier hit
    this._windupShort = 0;
    this._defT = 0;
    /* ---- AI layer state (agent:ashen-ai) ---- */
    this.mode = 'patrol';        // patrol | investigate | hunt (orthogonal to state)
    this._alertT = null;         // pending distance-scaled wake (null = none)
    this._mem = { x: null, z: null, t: Infinity }; // last-known player position
    this._aware = false;         // perception: something to hunt
    this._seenPlayer = false;    // perception: eyes on target THIS frame
    this._commitWait = 0;        // seconds blocked at the pack commit gate
    this._poise = 0;            // accumulated stagger damage (meter)
    this._poiseT = 0;           // seconds since last poise damage
    this._cast = false;          // hexer: current windup/strike is a bolt cast
    this._castCd = 0;            // hexer: recast timer
    this._leaping = false;       // stalker: committed gap-leap in progress
    this._leapCd = 0;            // stalker: leap cooldown
    this._leapDur = 0;           // stalker: airtime for the current leap
    this._bolts = [];            // live hexer projectiles
    this._tg = null;             // lazy ground telegraph (disposed with entity)
    registerSquadMember(this);   // pack registry (squad.js)

    this._mats = [];
    this.model.traverse((obj) => {
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          if (!this._mats.includes(m)) {
            withThreeStyleMaterial(m); // procedural mats need the compat facade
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

    // Real open-source rigged zombie (async; procedural husk is fallback).
    this.glb = null;
    // Souls-style floating health bar above the head
    this._buildHpBar();

    this._loadGlb();
  }

  /** Swap the procedural husk for an open-source rigged zombie (or the
      variant's GLB — orc brute / cinder stalker share this path). */
  _loadGlb() {
    // Mini-boss uses a darker, larger tint; standard husk stays as-is.
    const isMini = this.isMiniBoss;
    const vt = this.vt;
    loadGlbActor(vt?.model || '/models/zombie.glb', {
      scene: this.model.getScene(), // explicit target — see importAsync()
      targetHeight: isMini ? 1.95 : (vt?.height || 1.65),
      yawOffset: 0,
      clips: vt?.clips || {
        idle: ['ZombieIdle'],
        walk: ['ZombieWalk'],
        run: ['ZombieRun'],
        attack: ['ZombieBite'],
        hit: ['ZombieWalk'],
        death: ['ZombieCrawl'],
      },
    }).then((actor) => {
      if (!actor) return;
      this.glb = actor;
      this.model.traverse((obj) => { if (obj instanceof Mesh) obj.isVisible = false; });
      actor.root.parent = this.model; // DIRECT parenting keeps the actor's LOCAL
      // transform. Do NOT use model.addChild(actor.root): Babylon's addChild
      // routes through setParent(), which WORLD-PRESERVES the node — the
      // wrapper was still at the scene origin, so every zombie body got its
      // local transform rewritten to cancel the model's spawn offset. Bodies
      // ended up pinned at (0,0) (the map middle) while bars/reticle tracked
      // the logical position: "one asset idle in the middle, no husk but a
      // health bar". Player/Boss entities already parent directly.
      // Grave-rot recolor: the zombie GLB ships bright and cartoonish — pull
      // every material down to rot-dark tones (≤ hsl(30°, 12%, 43%)) so the
      // husks read as walking grave-rot. A faint ember floor (0x120c08 at 0.5
      // intensity ≈ +0.03 luminance) keeps the silhouette readable against the
      // night ground — moonlit diffuse alone vanished past ~40 m and the
      // player saw "just health bars". Mini-bosses re-tint to their guardian
      // colour right after this.
      actor.materials.forEach((m) => {
        const jitter = Math.random() * 0.033; // subtle per-husk variance
        // Facade keeps the Babylon StandardMaterial on .b — tint diffuse directly
        // (the Three-style m.color/setHSL API doesn't exist here).
        const tint = vt?.tint;
        m.b.diffuseColor = tint
          ? hslColor3(tint.hue + jitter, tint.sat, tint.light + jitter * 0.3)
          : hslColor3(0.05 + jitter, 0.12, 0.4 + jitter);
        const authoredEm = m.emissive ? m.emissive.getHex() : 0;
        if (!authoredEm) m.emissive.setHex(vt?.emissive ?? 0x120c08); // ember floor (none authored)
        m.emissiveIntensity = authoredEm ? Math.min(m.emissiveIntensity ?? 0, 0.12) : 0.5;
        m.userData.baseColor = color3ToHex(m.b.diffuseColor);
        m.userData.baseEmissive = m.emissive ? m.emissive.getHex() : 0x000000;
        m.userData.baseEmissiveIntensity = m.emissiveIntensity ?? 0;
      });
      // Rebuild material list so hit-flash / death-fade hit the GLB.
      this._mats = [];
      actor.materials.forEach((m) => {
        m.userData.baseOpacity = m.opacity ?? 1;
        // Must be transparent, or the death-fade opacity changes won't render.
        m.transparent = true;
        this._mats.push(m);
      });
      if (isMini) actor.setEmissive(this.tint, 1.1); // guardian mini-boss glow
      actor.play('idle');
      // The variant's true height is known now — resize its HP bar so the
      // strip hugs THIS body (bars are built for the stocky procedural
      // husk; a GLB stalker used to get a 1.35m plank half a metre over
      // a 1.5m slim frame — a glowing glob "dancing" over the field).
      const gh = this.vt?.height;
      if (gh && this.hpBar) {
        this.hpBar.width = 0.45 * gh + 0.15;
        this.hpBar.height = (0.45 * gh + 0.15) / 8;
        this._barY = gh + 0.32;
      }
    });
  }

  _setState(s) {
    this.state = s;
    this.stateT = 0;
  }

  /**
   * Damage entry point (player attacks).
   * Returns true when the hit landed.
   *
   * Two AI-layer rules ride on top of the raw number (agent:ashen-ai):
   *   • BACKSTAB — dir is attacker→target, so −dir points at the
   *     attacker; if that direction sits behind our facing (dot with
   *     forward < −0.2) the hit is a riposte: ×1.6 damage and an
   *     unavoidable stagger (that's the reward for the positioning).
   *   • POISE — hits accumulate a stagger meter while we telegraph.
   *     A full meter breaks the WINDUP (interrupted mid-swing), but
   *     STRIKE stays uninterruptible: hits landed must resolve.
   */
  takeDamage(amount, dirX, dirZ, knockback = 0, guardBreak = false) {
    if (this.dead) return false;
    const kx = Number.isFinite(dirX) ? dirX : 0;
    const kz = Number.isFinite(dirZ) ? dirZ : 0;

    // Backstab test: where is the attacker relative to our facing?
    const fwX = Math.sin(this.facing);
    const fwZ = Math.cos(this.facing);
    const behind = (-kx * fwX + -kz * fwZ) < -0.2;

    // Shielded brutes deflect frontal light hits when poised in CHASE/COOLDOWN.
    const guarded = Boolean(
      this.ai?.shielded
      && !behind
      && !guardBreak
      && (this.state === EnemyState.CHASE || this.state === EnemyState.COOLDOWN)
    );
    const rawDmg = behind ? amount * 1.6 : amount;
    const dmg = guarded ? Math.max(1, Math.round(rawDmg * 0.35)) : rawDmg;

    this.health -= dmg;
    this.flashT = 0.12;
    this.knockbackDir = { x: kx, z: kz };
    this.knockbackPower = (guarded ? knockback * 0.4 : knockback) * (this.isMiniBoss ? 0.2 : this.cfg.knockbackResist);
    if (guarded) this.hooks.onGuardDeflect?.(this.position);

    if (this.health <= 0) {
      this.dead = true;
      this._setState(EnemyState.DEAD);
      this._deathT = 0;
      this.hooks.onDeath?.(this);
      return true;
    }

    // Poise meter: damage banks toward the break threshold; the bank
    // drains if the pressure lets up (poiseRegen seconds of quiet).
    this._poise += dmg;
    this._poiseT = 0;
    const poiseFull = this._poise >= (this.ai.poise || 30);
    const strikeLocked = this.state === EnemyState.STRIKE && !behind;
    const windupLocked = this.state === EnemyState.WINDUP && !poiseFull && !behind;
    if (!strikeLocked && !windupLocked) {
      if (poiseFull || behind) this._poise = 0; // the break consumes the meter
      this._delayedHeavy = false; // a broken swing never becomes the heavy one
      this._tg?.hide(); // interrupted mid-telegraph — kill the decal too
      this._setState(EnemyState.HIT);
    }
    return true;
  }

  /**
   * Steer-around: given a desired heading (dx,dz), if a large static collider
   * sits ahead (within ~3.5m), bias the heading sideways toward the shorter
   * way around it so the AI doesn't wedge head-on into cliffs and walls.
   * Returns a normalized {x,z}. Small obstacles are ignored (let collision
   * push-out handle them) — only the big ridge rocks cause the shimmy trap.
   */
  _avoidColliders(dx, dz) {
    if (!this.colliders || !this.colliders.length) return { x: dx, z: dz };
    const look = 3.5; // probe distance ahead
    const px = this.position.x;
    const pz = this.position.z;
    for (const c of this.colliders) {
      const r = c.r || 0;
      if (r < 1.6) continue; // small props — skip (push-out handles them)
      const ox = c.x - px;
      const oz = c.z - pz;
      const along = ox * dx + oz * dz; // how far ahead along heading
      if (along <= 0 || along > look + r) continue; // behind or far
      const perp = Math.abs(ox * -dz + oz * dx); // lateral offset
      if (perp > r + 0.6) continue; // not in the way
      // Blocked: push the heading to the side with more clearance.
      const side = (ox * -dz + oz * dx) >= 0 ? 1 : -1;
      const tx = dx + -dz * side * 1.4;
      const tz = dz + dx * side * 1.4;
      const tl = Math.hypot(tx, tz) || 1;
      return { x: tx / tl, z: tz / tl };
    }
    return { x: dx, z: dz };
  }

  /* ---- AI helpers (agent:ashen-ai) ---- */

  /**
   * Advance live hexer bolts. A hit resolves through player.takeDamage
   * so guard / parry / hit-invuln rules stay in one place; terrain and
   * wall impacts simply fizzle. Runs even on death frames (called before
   * the dead branch) — a dying caster's last bolt still flies.
   */
  _updateBolts(dt, player) {
    if (!this._bolts.length) return;
    for (let i = this._bolts.length - 1; i >= 0; i -= 1) {
      const b = this._bolts[i];
      const r = b.update(dt, player, this.colliders);
      if (r === 'hit') {
        const d = b.dir();
        const p = b.pos?.() ?? player.position;
        player.takeDamage(this.cfg.boltDamage ?? 16, d.x, d.z, 2.2);
        this.hooks.onBoltImpact?.(p);
        b.dispose();
        this._bolts.splice(i, 1);
      } else if (r === 'dead') {
        this.hooks.onBoltImpact?.(b.pos?.() ?? this.position);
        b.dispose();
        this._bolts.splice(i, 1);
      }
    }
  }

  /** Loose a bolt at the player with a light lead. bolt.js turn-caps the
   *  homing, so sidesteps and rolls still beat it on reaction. */
  _fireBolt(player) {
    const cfg = this.cfg;
    const y = terrainHeight(this.position.x, this.position.z) + 1.25;
    const lead = 0.22; // seconds of player velocity to lead by
    const v = player._velocity;
    const tx = player.position.x + (v ? v.x * lead : 0);
    const tz = player.position.z + (v ? v.z * lead : 0);
    const dx = tx - this.position.x;
    const dz = tz - this.position.z;
    const l = Math.hypot(dx, dz) || 1;
    this._bolts.push(spawnBolt(this._scene, {
      x: this.position.x,
      y,
      z: this.position.z,
      dirX: dx / l,
      dirZ: dz / l,
      speed: cfg.boltSpeed ?? 24,
      color: cfg.boltColor ?? 0xb14cff,
      turn: 3.0,
      life: 3.2,
      hitRadius: 1.05,
    }));
    this.hooks.onCast?.(); // optional hook — Engine may not provide it
  }

  /**
   * Hexer ranged frame (agent:ashen-ai). Returns true when this call
   * fully owns the frame's movement/decision (backpedal, cast channel
   * or ring strafe); false → fall through to the shared melee logic.
   *
   * The warden's loop: hold the 4.2–15m ring → cast when the pack's
   * single-telegraph budget is free → reposition laterally → recast.
   * An estus sip inside LOS forces the recast clock to zero (never a
   * free heal), and crowding inside minRange flips it to a backpedal
   * with a point-blank shove as self-defence.
   */
  _hexerTick(dt, player, dist, dirX, dirZ, pack, healing) {
    const cfg = this.cfg;
    // Too close for comfort — backpedal while facing the threat FIRST
    // (a warden never starts a 0.95s channel at sword's length).
    if (dist < cfg.minRange) {
      this._gait = 'walk';
      const av = this._avoidColliders(-dirX, -dirZ);
      const sp = cfg.chaseSpeed * 0.95;
      this.position.x += av.x * sp * dt;
      this.position.z += av.z * sp * dt;
      const faceRate = dist < 1.4 ? 3 : 8;
      this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, faceRate * dt));
      // Emergency shove: self-defence swings ignore the ranged budget
      // but still respect pack capacity (canCommit).
      if (dist < cfg.attackRange && this.attackToken
        && canCommit(this, pack, dist, this._commitWait)) {
        this._commitWait = 0;
        this._windupShort = 0;
        this._windupJitter = 0;
        this._willFeint = false;
        this._delayedHeavy = false; // a defensive shove is never the delayed heavy
        this._setState(EnemyState.WINDUP);
        this.hooks.onWindup?.();
      }
      return true;
    }
    if (dist > cfg.castRange) return false; // out of ring → shared approach
    const los = hasLineOfSight(this, player.position.x, player.position.z);
    // Estus punish: a visible sip forces the recast NOW — the only gates
    // left are LOS and the pack's one-telegraph-at-a-time rule.
    if (healing && los && !packCasting(this, pack)) this._castCd = 0;
    if (los && this._castCd <= 0 && !packCasting(this, pack)) {
      this._gait = 'walk';
      if (this.stateT > 0.12) { // a beat to settle/turn before the channel
        this._cast = true;
        this._castCd = cfg.castCooldown * (0.9 + Math.random() * 0.4);
        this._windupShort = cfg.castWindup;
        this._windupJitter = (Math.random() - 0.5) * 0.14; // cadence variety
        this._willFeint = false;
        this._setState(EnemyState.WINDUP);
        this.hooks.onWindup?.();
      }
      return true;
    }
    // In ring but not casting (cooldown or pack busy): strafe laterally
    // with light radial correction toward preferredRange — the warden
    // orbits at spell distance instead of standing in the fire.
    this._gait = 'walk';
    this._strafeFlipT -= dt;
    if (this._strafeFlipT <= 0) {
      this._strafeFlipT = 2.0 + Math.random() * 2.6;
      this._strafeSide *= -1;
    }
    const tx = -dirZ * this._strafeSide;
    const tz = dirX * this._strafeSide;
    const radial = (dist - this.ai.preferredRange) * 0.7;
    const mx = tx * 1.6 + dirX * radial;
    const mz = tz * 1.6 + dirZ * radial;
    const ml = Math.hypot(mx, mz) || 1;
    const av = this._avoidColliders(mx / ml, mz / ml);
    this.position.x += av.x * ml * dt;
    this.position.z += av.z * ml * dt;
    const faceRate = dist < 1.4 ? 3 : 8;
    this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, faceRate * dt));
    // Sidestep defense while waiting (the hexer's signature 0.4 dodge)
    this._defT -= dt;
    if (this._defT <= 0 && dist < 5 && player.state === PlayerState.ATTACKING
      && Math.random() < this.ai.dodge * dt * 6) {
      this._defT = 0.55;
    }
    if (this._defT > 0) {
      this.position.x += -dirZ * this._strafeSide * 2.4 * dt;
      this.position.z += dirX * this._strafeSide * 2.4 * dt;
    }
    return true;
  }

  /**
   * Paint the ground decal for the current windup: hexer sigil at the
   * player's feet, stalker leap travel-lane, melee swing wedge. Amber→red
   * fill communicates time-left; the pulse rides the ember throb.
   */
  _paintWindup(total, player, dist) {
    const tg = (this._tg = this._tg || new Telegraph(this._scene, `huskTg_${this.spawn.x | 0}_${this.spawn.z | 0}`));
    const p = Math.min(1, this.stateT / Math.max(0.05, total));
    const pulse = (Math.sin(this._shamble * 26) + 1) * 0.5;
    if (this._cast) {
      tg.showCircle(player.position.x, player.position.z, 1.5, p, pulse);
    } else if (this._leaping) {
      tg.showStrip(this.position.x, this.position.z, this.facing,
        Math.min(dist, this.ai.leap.max), 1.7, p, pulse);
    } else {
      tg.showWedge(this.position.x, this.position.z, this.facing,
        this.cfg.attackRange + 0.6, 0.55, p, pulse);
    }
  }

  update(dt, player, playerRadius) {
    const cfg = this.cfg;
    this.stateT += dt;
    this.flashT = Math.max(0, this.flashT - dt);
    this._shamble += dt;
    this._updateFlash();
    this._player = player; // squad.js reads it for the estus-bypass check

    /* ---- AI layer timers (agent:ashen-ai). Projectile updates run
       BEFORE the death branch so a hexer's last bolt still resolves
       against the player while the caster is collapsing. ---- */
    this._poiseT += dt;
    if (this._poiseT > (this.ai.poiseRegen || 1.3)) this._poise = 0;
    this._castCd = Math.max(0, this._castCd - dt);
    this._leapCd = Math.max(0, this._leapCd - dt);
    this._updateBolts(dt, player);

    if (this.dead) {
      this._tg?.hide();
      if (this.hpBar) this.hpBar.isVisible = false;
      // Keep driving the GLB: glb.update() is what completes crossfades.
      // Skipping it left the last live clip (Walk/Run) playing on the corpse
      // forever alongside — the "dancing dead".
      this._animateGlb(dt);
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
    this._updateHpBar(dist);
    // Has the player stepped inside our ring? (Mini-boss arena test.)
    const pdArena = Math.hypot(player.position.x - this.spawn.x, player.position.z - this.spawn.z);
    // Mini-boss guardians are physically held inside their ring — no
    // lunge, knockback or stagger may push them through the barrier.
    if (this.isMiniBoss) {
      const sx = this.position.x - this.spawn.x;
      const sz = this.position.z - this.spawn.z;
      const ds = Math.hypot(sx, sz);
      const maxR = CONFIG.arena.sealRadius - cfg.radius;
      if (ds > maxR) {
        const k = maxR / (ds || 1);
        this.position.x = this.spawn.x + sx * k;
        this.position.z = this.spawn.z + sz * k;
      }
    }

    switch (this.state) {
      case EnemyState.IDLE: {
        // LEASH RETURN — after breaking off, walk back to our own spawn
        // (vigil post) before normal aggro range applies again. A far husk
        // honours its leash FIRST: no wake logic may run mid-return, or an
        // Engine alert → CHASE → strayed → IDLE loop would flap forever.
        const homeX = this.spawn.x - this.position.x;
        const homeZ = this.spawn.z - this.position.z;
        const homeD = Math.hypot(homeX, homeZ);
        if (homeD > 2.5) {
          const sp = cfg.walkSpeed * 0.8;
          this.position.x += (homeX / homeD) * sp * dt;
          this.position.z += (homeZ / homeD) * sp * dt;
          this.facing = lerpAngle(this.facing, Math.atan2(homeX, homeZ), Math.min(1, 8 * dt));
          break;
        }
        // DELAYED SQUAD WAKE (squad.js): alert() queues a distance-scaled
        // delay here. State stays IDLE the whole time, so Engine's token
        // loop and HP-bar rules keep treating us as off-duty until the
        // wake fires — a pack ripples awake instead of snapping as a hive.
        if (this._alertT !== null) {
          if (playerDead) {
            this._alertT = null;
            this.mode = 'patrol';
            break;
          }
          const ax = (this._mem.x ?? player.position.x) - this.position.x;
          const az = (this._mem.z ?? player.position.z) - this.position.z;
          this.facing = lerpAngle(this.facing, Math.atan2(ax, az), Math.min(1, 5 * dt));
          this._alertT -= dt;
          if (this._alertT <= 0) {
            this._alertT = null;
            this.mode = 'hunt';
            this._setState(EnemyState.CHASE);
          }
          break;
        }
        // SELF-PERCEPTION: wake on sight (cone + LOS), noise, or fresh
        // memory — plain proximity aggro is gone, so approaching from
        // behind works until you're seen, heard or touch-close. An arena
        // guardian (mini-boss) instead wakes only when the player steps
        // INSIDE its ring — a heal or a stroll on the road 13m out must
        // not start the fight.
        updatePerception(this, player, dt);
        const wakeOk = this.isMiniBoss
          ? pdArena < CONFIG.arena.sealRadius
          : (this._aware && !playerDead);
        if (wakeOk) {
          this.mode = 'hunt';
          this._setState(EnemyState.CHASE);
        }
        break;
      }

      case EnemyState.CHASE: {
        if (playerDead) {
          this.mode = 'patrol';
          this._setState(EnemyState.IDLE);
          break;
        }
        // Leash: a grunt that strays >25m from its own spawn breaks off
        // the chase (release any attack token) and shambles home, then
        // re-aggros normally. A mini-boss guardian instead holds until
        // the player LEAVES the ring — it can't be led out of it either
        // (physical ring clamp above). On break we also forget the trail:
        // stale memory must not instant re-aggro us at the post.
        const leashX = this.spawn.x - this.position.x;
        const leashZ = this.spawn.z - this.position.z;
        const strayed = this.isMiniBoss
          ? pdArena > CONFIG.arena.sealRadius + 1.5
          : Math.hypot(leashX, leashZ) > 25;
        if (strayed) {
          this.attackToken = false;
          this.mode = 'patrol';
          this._mem = { x: null, z: null, t: Infinity };
          this._commitWait = 0;
          this._tg?.hide();
          this._setState(EnemyState.IDLE);
          break;
        }
        // Perception each chase frame: keeps last-known memory fresh and
        // decides whether we still have eyes on the target.
        updatePerception(this, player, dt);
        // Lost the trail for the full memory window → give up (mode
        // returns to patrol; the IDLE leash branch walks us home).
        if (!this._seenPlayer && memoryExpired(this)) {
          this.attackToken = false;
          this.mode = 'patrol';
          this._commitWait = 0;
          this._tg?.hide();
          this._setState(EnemyState.IDLE);
          break;
        }
        // "aware" = eyes on, or close enough that touch sells presence.
        const aware = this._seenPlayer || dist < 3.4;
        if (!aware) {
          // INVESTIGATE — walk to the last-known spot. No combat while
          // blind: we're guessing, not locking on (souls search behaviour).
          this.mode = 'investigate';
          this._gait = 'walk';
          const gx = (this._mem.x ?? this.spawn.x) - this.position.x;
          const gz = (this._mem.z ?? this.spawn.z) - this.position.z;
          const gd = Math.hypot(gx, gz);
          if (gd > 1.4) {
            const iv = this._avoidColliders(gx / gd, gz / gd);
            const sp = cfg.walkSpeed * 1.05;
            this.position.x += iv.x * sp * dt;
            this.position.z += iv.z * sp * dt;
            this.facing = lerpAngle(this.facing, Math.atan2(iv.x, iv.z), Math.min(1, 6 * dt));
          } else {
            // Arrived at the search point and nothing's there — resume post.
            this.attackToken = false;
            this.mode = 'patrol';
            this._setState(EnemyState.IDLE);
          }
          break;
        }
        this.mode = 'hunt';

        // Face the target — turn-rate clamped, deadzoned at point-blank so
        // passing through the player can't induce a spin.
        const faceRate = dist < 1.4 ? 3 : 8;
        this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, faceRate * dt));
        this._strafeFlipT -= dt;
        if (this._strafeFlipT <= 0) {
          this._strafeFlipT = 2.0 + Math.random() * 2.6;
          this._strafeSide *= -1;
        }
        const ai = this.ai;
        const healing = player.state === PlayerState.HEALING;
        const dodging = player.state === PlayerState.DODGING;
        // Pack context, once per frame: commit capacity rules + which
        // lane to hold while waiting our turn (squad.js).
        const pack = packMates(this);
        const side = pack.length ? openLaneSide(this, pack, player) : this._strafeSide;

        /* ---- HEXER ranged loop (cast / backpedal / ring-strafe).
           Only the ranged archetype returns true here — it owns the
           whole frame's movement and decision. ---- */
        if (ai.ranged && this._hexerTick(dt, player, dist, dirX, dirZ, pack, healing)) break;

        // Estus punish: a sip inside aggro range draws a rush — healing in
        // a pack's face is never free (per-variant chance, rate-based).
        this._healRush = healing && dist < cfg.aggroRange && Math.random() < ai.healPunish * dt * 4;
        // Sidestep defense: read the player's committed attack and dash
        // off the swing line for a beat.
        this._defT -= dt;
        if (
          this._defT <= 0 && !healing && dist < 3.1 &&
          player.state === PlayerState.ATTACKING &&
          Math.random() < ai.dodge * dt * 6
        ) {
          this._defT = 0.55;
        }
        // Hold distance: token holders close to the swing line; everyone
        // else circles on this variant's preferred footsies ring (so the
        // radial term can settle at zero instead of dragging it through
        // the approach boundary every frame). Flankers hold a touch wider
        // — they're working their way to the player's back.
        const holdRange = this.attackToken
          ? cfg.attackRange
          : ai.preferredRange * (ai.flanker ? 1.3 : 1);
        // _healRush only forces the approach while we're still outside reach;
        // once inside, fall through to the normal attack branch. (The old
        // `|| this._healRush` made a rushing husk sprint forever and never
        // commit, so punishing an estus flask never actually landed a hit.)
        if (dist > holdRange || (this._healRush && dist > cfg.attackRange)) {
          /* ---- STALKER leap: committed gap-closer instead of the run.
             Same token + capacity gate as a swing so a pack doesn't all
             fly at once; the 4.2s cooldown keeps it a punctuation mark,
             not a travel mode. ---- */
          const leap = ai.leap;
          if (leap && this.attackToken && this._leapCd <= 0
            && dist >= leap.min && dist <= leap.max
            && canCommit(this, pack, dist, this._commitWait)
            && !packTelegraphing(this, pack, '_leaping')) {
            this._commitWait = 0;
            this._leaping = true;
            this._leapCd = leap.cd;
            this._windupShort = leap.windup;
            this._leapDur = Math.min(0.8, dist / leap.speed + 0.14);
            this._windupJitter = 0; // leap timing must match its lane strip
            this._willFeint = false; // committed — no feint bail
            this._gait = 'walk';
            this._setState(EnemyState.WINDUP);
            this.hooks.onWindup?.();
            break;
          }
          // Arc approach: blend in a sidestep so packs flank instead of
          // forming a conga line straight at the player (lane width is
          // per-husk, so a pack fans into an arc, not a wall).
          this._gait = 'run';
          let speed = dist > cfg.aggroRange * 0.5 ? cfg.chaseSpeed : cfg.walkSpeed;
          if (this._healRush) speed *= 1.4;
          let ax = dirX + -dirZ * side * (0.25 + this._lane);
          let az = dirZ + dirX * side * (0.25 + this._lane);
          if (!this.attackToken && ai.flanker && !healing) {
            // Flanker: steer to the point BEHIND the player (facing is
            // forward = (sin, cos)) while waiting for an attack token.
            const bx = -Math.sin(player.facing ?? 0);
            const bz = -Math.cos(player.facing ?? 0);
            const fx = player.position.x + bx * ai.flankDepth - this.position.x;
            const fz = player.position.z + bz * ai.flankDepth - this.position.z;
            const fl = Math.hypot(fx, fz) || 1;
            ax = ax * 0.3 + (fx / fl) * 0.7;
            az = az * 0.3 + (fz / fl) * 0.7;
          }
          const al = Math.hypot(ax, az) || 1;
          // Steer around blockers: without this an AI walking straight at the
          // player wedges on the big ridge rocks (r 4.6-6.4) and shimmies in
          // place, since the push-out normal cancels the head-on steering.
          const av = this._avoidColliders(ax / al, az / al);
          ax = av.x;
          az = av.z;
          this.position.x += ax * speed * dt;
          this.position.z += az * speed * dt;
        } else if (this.attackToken) {
          // In range, about to swing — no sprint animation at point-blank.
          this._gait = 'walk';
          // Roll punish: a dodge inside reach means the strike is timed to
          // land at the END of the roll (shortened windup), not the
          // iframes — reading rolls is what "better than the player" means.
          if (dodging && dist < cfg.attackRange + 1.2 && Math.random() < ai.rollPunish * dt * 4) {
            // dt-scaled (was a bare per-frame roll ≈ 100% over a 0.4s roll),
            // and floored so the telegraph stays readable — a leaked flag used
            // to fire a 0.01s unreactable windup on a later, unrelated swing.
            this._windupShort = Math.max(cfg.windup * 0.45, 0.22);
          }
          // Whiff punish: the player is mid-swing — their recovery is the
          // opening, so commit fast (shortened telegraph) instead of giving
          // free hit-and-run windows. Same dt-scaled roll as rollPunish.
          if (player.state === PlayerState.ATTACKING && dist < cfg.attackRange + 0.6
            && Math.random() < (ai.whiffPunish ?? 0.5) * dt * 4) {
            const fast = Math.max(cfg.windup * 0.5, 0.26);
            this._windupShort = this._windupShort ? Math.min(this._windupShort, fast) : fast;
          }
          // Got an opening — but the PACK decides if it's actually ours.
          if (this.stateT > 0.15) {
            if (!canCommit(this, pack, dist, this._commitWait)) {
              // PACK MANNERS: a packmate owns our lane or is mid-swing —
              // circle into the free slot instead of stacking a second
              // hitbox on the same swing. Waited-time relaxes the gate
              // after 1.2s so politeness can never soft-lock the pack.
              this._commitWait += dt;
              this._windupShort = 0; // don't carry a stale punish speed
              const tx = -dirZ * side;
              const tz = dirX * side;
              const radial = (dist - cfg.attackRange) * 0.6;
              const mx = tx * 1.7 + dirX * radial;
              const mz = tz * 1.7 + dirZ * radial;
              const ml = Math.hypot(mx, mz) || 1;
              const av = this._avoidColliders(mx / ml, mz / ml);
              this.position.x += av.x * ml * dt;
              this.position.z += av.z * ml * dt;
            } else {
              // Lane free — commit to the swing (jittered windup so a pack
              // doesn't telegraph in sync). Feint profiles may fake the
              // telegraph and reset the spacing instead.
              this._commitWait = 0;
              this._willFeint = !this._windupShort && Math.random() < ai.feint;
              this._delayedHeavy = !this._windupShort && !this._willFeint && Math.random() < 0.25;
              this._windupJitter = this._delayedHeavy
                ? cfg.windup * 0.45
                : (Math.random() - 0.5) * 0.34;
              this._setState(EnemyState.WINDUP);
              this.hooks.onWindup?.();
            }
          }
        } else {
          // No attack token: circle at weapon range, waiting for a turn.
          this._gait = 'walk';
          const tx = -dirZ * side;
          const tz = dirX * side;
          const radial = (dist - holdRange) * 0.9;
          const mx = tx * 1.9 + dirX * radial;
          const mz = tz * 1.9 + dirZ * radial;
          const ml = Math.hypot(mx, mz) || 1;
          const av = this._avoidColliders(mx / ml, mz / ml);
          this.position.x += av.x * ml * dt;
          this.position.z += av.z * ml * dt;
        }
        // Defensive side-dash (set above when the player committed).
        if (this._defT > 0) {
          this.position.x += -dirZ * side * 2.6 * dt;
          this.position.z += dirX * side * 2.6 * dt;
        }
        break;
      }

      case EnemyState.WINDUP: {
        // Slow tracking — the telegraph is readable and dodgeable.
        // Point-blank deadzone stops the classic orbit-spin when the
        // player walks through the swing line.
        const trackRate = dist < 1.4 ? 1.2 : 2.2;
        this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, trackRate * dt));
        const total = (this._windupShort || cfg.windup) + this._windupJitter;
        // Feint: bail out of the telegraph halfway and reset the spacing —
        // players who swing at every windup eat fresh air. (Casts and
        // leaps set _windupShort, so they can never feint away.)
        if (this._willFeint && this.stateT >= cfg.windup * 0.45) {
          this._willFeint = false;
          this._delayedHeavy = false;
          this._windupShort = 0; // don't carry the roll-punish speed into a later swing
          this._strafeSide *= -1;
          this._tg?.hide();
          this._setState(EnemyState.CHASE);
          break;
        }
        // Ground decal: fills across the windup, amber→red as it commits,
        // so the zone reads both "where" and "when" (souls readability).
        this._paintWindup(total, player, dist);
        if (this.stateT >= total) {
          this._windupShort = 0;
          this.strikeDir = {
            x: Math.sin(this.facing),
            z: Math.cos(this.facing),
          };
          this.strikeDidHit = false;
          this._setState(EnemyState.STRIKE);
          this.hooks.onStrike?.();
        }
        break;
      }

      case EnemyState.STRIKE: {
        /* ---- HEXER: loose the bolt instead of lunging. The projectile
           resolves later in _updateBolts (it outlives this state). ---- */
        if (this._cast) {
          if (!this.strikeDidHit && this.stateT >= 0.06) {
            this.strikeDidHit = true;
            this._fireBolt(player);
          }
          if (this.stateT >= 0.16) {
            this._tg?.hide();
            this._setState(EnemyState.RECOVER);
          }
          break;
        }
        /* ---- STALKER leap: fast airborne bound with a wide landing
           swipe (arc from the archetype spec, not the melee cone). ---- */
        const leap = this._leaping ? this.ai.leap : null;
        const spd = leap ? leap.speed : 6.0;
        this.position.x += this.strikeDir.x * spd * dt;
        this.position.z += this.strikeDir.z * spd * dt;

        // Single hit sample shortly into the strike
        if (!this.strikeDidHit && this.stateT >= 0.05) {
          this.strikeDidHit = true;
          const reach = cfg.attackRange + (leap ? 1.4 : 0.55);
          if (!playerDead && dist < reach) {
            const toPlayerAngle = Math.atan2(dirX, dirZ);
            let angleDiff = Math.abs(toPlayerAngle - this.facing) % (Math.PI * 2);
            if (angleDiff > Math.PI) angleDiff = Math.PI * 2 - angleDiff;
            const arcOk = angleDiff < (leap ? leap.arc : 1.0) || dist < 0.8;
            if (arcOk) {
              const baseDmg = leap ? leap.damage : (this.isMiniBoss ? 26 : cfg.attackDamage);
              const dmg = this._delayedHeavy ? Math.round(baseDmg * 1.2) : baseDmg;
              this._delayedHeavy = false;
              const res = player.takeDamage(dmg, dirX, dirZ, this.isMiniBoss ? 6.5 : 4.5);
              if (res === 'parry') {
                // Staggered by player parry!
                this._tg?.hide();
                this._setState(EnemyState.HIT);
                this.stateT = -1.2; // Extra stagger time
                this.knockbackDir = { x: -dirX, z: -dirZ };
                this.knockbackPower = 6.0;
              }
            }
          }
        }
        // Airtime caps the leap (plus an early landing if they closed in);
        // melee keeps the original active window.
        const dur = leap ? this._leapDur : cfg.active + 0.12;
        if (this.stateT >= dur || (leap && dist < 1.3)) {
          this._tg?.hide(); // decal dies with the swing
          this._setState(EnemyState.RECOVER);
        }
        break;
      }

      case EnemyState.RECOVER: {
        // Hexers recover slower off a channel — the cast is their whole
        // turn; leaps land heavier than a swipe (staggered recovery).
        const rec = this._cast ? cfg.castRecover : cfg.recover;
        if (this.stateT >= rec) {
          this._cast = false;
          this._leaping = false;
          this._setState(EnemyState.COOLDOWN);
        }
        break;
      }

      case EnemyState.COOLDOWN:
        // Circle out during recovery — a whiffed swing buys space, not a
        // free trading window. Aggressive profiles re-engage sooner.
        this.position.x += -dirZ * this._strafeSide * 1.1 * dt;
        this.position.z += dirX * this._strafeSide * 1.1 * dt;
        this.facing = lerpAngle(this.facing, Math.atan2(dirX, dirZ), Math.min(1, (dist < 1.4 ? 3 : 8) * dt));
        {
          const cd = cfg.cooldown * (1.3 - this.ai.aggression) * this._atkCdScale;
          if (this.stateT >= cd) {
            this._setState(EnemyState.CHASE);
          }
        }
        break;

      case EnemyState.HIT: {
        // Knockback decay
        if (this.knockbackPower > 0) {
          const p = Math.max(0, 1 - this.stateT / HIT_RECOVER);
          this.position.x += this.knockbackDir.x * this.knockbackPower * p * dt * 8;
          this.position.z += this.knockbackDir.z * this.knockbackPower * p * dt * 8;
        }
        if (this.stateT >= HIT_RECOVER) {
          this.knockbackPower = 0;
          if (playerDead) {
            this.mode = 'patrol';
            this._setState(EnemyState.IDLE);
          } else {
            this.mode = 'hunt';
            this._setState(EnemyState.CHASE);
          }
        }
        break;
      }

      default:
        break;
    }

    resolveCircleColliders(this.position, cfg.radius, this.colliders, CONFIG.arena.radius);

    // Body separation vs the player
    if (!playerDead) {
      separateCircles(this.position, cfg.radius, player.position, playerRadius);
    }

    this._animate(dt);
    this._animateGlb(dt);
    this._syncModel();
  }

  /** Drive the open-source rigged zombie GLB from the AI state machine. */
  _animateGlb(dt) {
    if (!this.glb) return;
    this.glb.update(dt);

    switch (this.state) {
      case EnemyState.DEAD:
        this.glb.play('death', { once: true, fade: 0.05, retrigger: false });
        break;
      case EnemyState.STRIKE:
      case EnemyState.WINDUP:
        // Hexer casts ride the spell clip; everyone else swings. play()
        // returns false when the rig has no matching clip, so the attack
        // fallback below covers every other archetype automatically.
        if (this._cast && this.glb.play('cast', { once: true, fade: 0.08 })) break;
        this.glb.play('attack', { once: true, fade: 0.06 });
        break;
      case EnemyState.CHASE:
        // Gait matches intent: sprint only while actually closing. Circling
        // at footsies range used to play the run clip in place — a GLB
        // "dancing"/moonwalking on the spot.
        if (this._gait === 'walk') this.glb.play('walk', { fade: 0.18 });
        else this.glb.play('run', { fade: 0.18, timeScale: 1.15 });
        break;
      case EnemyState.HIT:
        this.glb.play('hit', { once: true, fade: 0.05 });
        break;
      default:
        this.glb.play('idle', { fade: 0.2 });
        break;
    }
  }

  _updateDead(dt) {
    this._deathT += dt;
    const p = Math.min(this._deathT / 1.1, 1);
    // The rigged zombie's own crawl/collapse clip plays when a GLB is
    // active; only tip the procedural husk when there is no GLB.
    if (!this.glb) {
      this.model.rotation.x = (Math.PI / 2) * easeOut(Math.min(p * 1.4, 1)); // was -PI/2 (X negates)
      this.model.position.y = this.position.y - 0.75 * easeOut(p);
    }
    const fade = 1 - Math.max(0, (p - 0.35) / 0.65);
    for (const m of this._mats) {
      m.opacity = (m.userData.baseOpacity ?? 1) * fade;
    }
    this.shadow.material.opacity = 0.55 * fade; // match constructor alpha (reset() below re-seeds it too)
    if (p >= 1) {
      // Fully vanished — the corpse leaves the world entirely.
      // setEnabled(false) on the root hides the whole subtree in Babylon
      // (mesh rendering checks isEnabled() up the parent chain).
      this.model.setEnabled(false);
      this.shadow.isVisible = false;
      this._tg?.hide();
    }
  }

  /* ---- Floating souls-style health bar (billboard sprite) ---- */
  _buildHpBar() {
    // Bar dimensions track the body it hovers over: GLB variants scale with
    // their target height (a slim stalker gets a slim bar that clears its
    // head; the orc brute's sits ABOVE its taller skull), while the stocky
    // procedural husk and the mini-boss keep their authored sizes.
    const gh = this.vt?.height; // variant GLB height (top-level entry key)
    const w = this.isMiniBoss ? 2.2 : (gh ? 0.45 * gh + 0.15 : 1.35);
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 16;
    const tex = new DynamicTexture('huskHpBarTex', canvas, this._scene, false);
    tex.hasAlpha = true;
    // SpriteManager(name, texture, capacity, {width, height}, scene) — sprites
    // billboard automatically in Babylon, exactly like THREE.Sprite did.
    //
    // cellWidth/cellHeight are TEXTURE-PIXEL frame extents (spriteRenderer
    // writes `sprite._xSize / texture.width` straight into the UV), not world
    // size. Passing the world size here (1.35 x 0.169) framed a ~1x0.17px
    // corner of the 128x16 canvas — the near-black border — so every bar was
    // invisible. Frame the whole texture; sprite.width/height give world size.
    const manager = new SpriteManager('huskHpBar', null, 1, { width: canvas.width, height: canvas.height }, this._scene);
    manager.disableDepthWrite = true; // was depthWrite:false on the SpriteMaterial
    manager.texture = tex;
    const sprite = new Sprite('hpBar', manager);
    sprite.width = w;
    sprite.height = w / 8;
    this._barY = this.isMiniBoss ? 2.45 : (gh ? gh + 0.32 : 2.15);
    sprite.position.set(this.position.x, this._barY, this.position.z);
    sprite.isVisible = false;
    this.hpBar = sprite;
    this._hpBarManager = manager;
    this._bar = { canvas, ctx: canvas.getContext('2d'), tex };
    this._barRatio = 1;
    this._drawHpBar(1);
  }

  _drawHpBar(ratio) {
    const { canvas, ctx, tex } = this._bar;
    const W = canvas.width;
    const H = canvas.height;
    const r = Math.max(0, Math.min(1, ratio));
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(5, 7, 12, 0.92)'; // frame
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#1c2434'; // track
    ctx.fillRect(2, 2, W - 4, H - 4);
    ctx.fillStyle = r > 0.5 ? '#4ade80' : r > 0.25 ? '#fbbf24' : '#ef4444';
    ctx.fillRect(2, 2, (W - 4) * r, H - 4);
    tex.update(); // was tex.needsUpdate = true
  }

  /**
   * Souls-style HP bar rules: idle husks never advertise themselves across
   * the map. The bar shows only once the husk is engaged — chasing/attacking
   * or already wounded — and only inside CONFIG.husk.barRange metres; past
   * that it is a green strip floating over an unreadable silhouette. The
   * no-arg call from reset() skips the range gate (a freshly reset husk is
   * IDLE at full health, so its bar stays hidden regardless).
   */
  _updateHpBar(dist) {
    if (!this.hpBar) return;
    const engaged = this.state !== EnemyState.IDLE || this.health < this.maxHealth;
    const inRange = dist === undefined || dist <= this.cfg.barRange;
    this.hpBar.isVisible = !this.dead && engaged && inRange;
    if (!this.hpBar.isVisible) return;
    const ratio = this.maxHealth > 0 ? this.health / this.maxHealth : 0;
    if (Math.abs(ratio - this._barRatio) > 0.003) {
      this._barRatio = ratio;
      this._drawHpBar(ratio);
    }
  }

  _updateFlash() {
    const flashing = this.flashT > 0;
    for (const m of this._mats) {
      if (!m.emissive) continue;
      if (flashing) {
        m.emissive.setHex(0x9a2020);
        m.emissiveIntensity = 0.9;
      } else {
        m.emissive.setHex(m.userData.baseEmissive);
        m.emissiveIntensity = m.userData.baseEmissiveIntensity;
      }
    }
  }

  _animate(dt) {
    const P = this.parts;
    const cfg = this.cfg;
    const t = this._shamble;

    // NOTE: Babylon is left-handed — every X/Y rotation term is negated vs
    // the Three code so the poses read identically (Z terms stay as written).
    switch (this.state) {
      case EnemyState.IDLE: {
        // Low sway, head drift
        P.armL.rotation.x = -(0.25 + Math.sin(t * 1.3) * 0.06);
        P.armR.rotation.x = -(0.25 + Math.cos(t * 1.1) * 0.06);
        P.legL.rotation.x = 0;
        P.legR.rotation.x = 0;
        P.head.rotation.y = -(Math.sin(t * 0.5) * 0.4);
        P.core.rotation.x = -0.22;
        this.emberMaterial.emissiveIntensity = 0.8;
        break;
      }

      case EnemyState.CHASE: {
        // Shambling walk
        const w = Math.sin(t * 6.5);
        P.legL.rotation.x = -(w * 0.5);
        P.legR.rotation.x = -(-w * 0.5);
        P.armL.rotation.x = -(0.35 - w * 0.18);
        P.armR.rotation.x = -(0.35 + w * 0.18);
        P.head.rotation.y = 0;
        P.torso.rotation.x = -(0.22 + 0.08);
        this.emberMaterial.emissiveIntensity = 1.1;
        break;
      }

      case EnemyState.WINDUP: {
        // TELEGRAPH: arms rise, core flares bright, crouch
        const p = Math.min(this.stateT / cfg.windup, 1);
        const raise = easeOut(p);
        P.armL.rotation.x = -(0.3 - 2.5 * raise);
        P.armR.rotation.x = -(0.3 - 2.5 * raise);
        P.armL.rotation.z = -0.5 * raise;
        P.armR.rotation.z = 0.5 * raise;
        P.torso.rotation.x = -(0.3 - 0.28 * raise);
        P.legL.rotation.x = -(-0.25 * raise);
        P.legR.rotation.x = -(-0.25 * raise);
        // Flare: pulse faster as the strike lands
        this.emberMaterial.emissiveIntensity = 0.8 + raise * (1.6 + Math.sin(t * 30) * 0.5);
        break;
      }

      case EnemyState.STRIKE: {
        // Arms slam down
        const p = Math.min(this.stateT / 0.14, 1);
        const slam = easeOut(p);
        P.armL.rotation.x = -(-2.2 + 3.1 * slam);
        P.armR.rotation.x = -(-2.2 + 3.1 * slam);
        P.armL.rotation.z = -0.5 + 0.5 * slam;
        P.armR.rotation.z = 0.5 - 0.5 * slam;
        P.torso.rotation.x = -(0.02 + 0.3 * slam);
        this.emberMaterial.emissiveIntensity = 2.2;
        break;
      }

      case EnemyState.RECOVER: {
        const p = Math.min(this.stateT / cfg.recover, 1);
        P.armL.rotation.x = -(0.9 - 0.65 * p);
        P.armR.rotation.x = -(0.9 - 0.65 * p);
        P.torso.rotation.x = -(0.32 - 0.1 * p);
        this.emberMaterial.emissiveIntensity = 1.6 - 0.8 * p;
        break;
      }

      case EnemyState.COOLDOWN: {
        P.armL.rotation.x = -(0.25 + Math.sin(t * 2) * 0.05);
        P.armR.rotation.x = -(0.25 + Math.cos(t * 1.7) * 0.05);
        P.torso.rotation.x = -0.22;
        this.emberMaterial.emissiveIntensity = 0.9;
        break;
      }

      case EnemyState.HIT: {
        const p = Math.max(0, 1 - this.stateT / HIT_RECOVER);
        P.armL.rotation.x = -(0.6 * p);
        P.armR.rotation.x = -(0.6 * p);
        P.torso.rotation.x = -(0.22 - 0.3 * p);
        break;
      }

      default:
        break;
    }
  }

  _syncModel() {
    // Adhere to the real-relief heightfield (y owns terrain; the death
    // sink keeps control of model y once the husk falls).
    const gy = terrainHeight(this.position.x, this.position.z);
    this.position.y = gy;
    if (!this.dead) this.model.position.y = gy;
    this.model.position.set(this.position.x, this.model.position.y, this.position.z);
    // Zombie GLB is authored facing -Z (no baked root quat): its visual forward
    // = model.rotation.y + π. To face travel `facing`, model.rotation.y = facing − π.
    // (-facing mirrored the husk so swings didn't track the player.)
    this.model.rotation.y = this.facing - Math.PI;
    this.shadow.position.set(this.position.x, gy + 0.011, this.position.z);
    if (this.hpBar) {
      this.hpBar.position.set(this.position.x, gy + this._barY, this.position.z);
    }
  }

  /** Group aggro (CONFIG.ai.huskGroupAggro): a screaming neighbour
   *  pulls this one off its vigil — but through a DISTANCE-SCALED
   *  wake delay (squad.js), so packs ripple awake as individuals
   *  noticing instead of snapping as a hive mind. State stays IDLE
   *  during the delay; IDLE branch counts it down. */
  alert() {
    if (this.dead || this.state !== EnemyState.IDLE || this._alertT !== null) return;
    // A husk mid-leash-return (far from its post) honours the leash
    // instead: CHASE would break instantly (>25m) and Engine's per-frame
    // alert would flap us IDLE↔CHASE forever.
    const homeD = Math.hypot(this.spawn.x - this.position.x, this.spawn.z - this.position.z);
    if (homeD > 20) return;
    this.mode = 'investigate';
    this._alertT = wakeDelay(this);
  }

  /** Stop attacking (world calm after the boss falls). */
  calm() {
    if (this.dead) return;
    this.mode = 'patrol';
    this._alertT = null;
    this._mem = { x: null, z: null, t: Infinity };
    this._commitWait = 0;
    this._cast = false;
    this._leaping = false;
    this._delayedHeavy = false;
    this._tg?.hide();
    this._setState(EnemyState.IDLE);
  }

  /** Restore to spawn point with full health. */
  reset() {
    this.position.set(this.spawn.x, 0, this.spawn.z);
    this.facing = Math.atan2(-this.spawn.x, -this.spawn.z);
    // Re-read the threat curve — the player may have leveled since last rest.
    this.maxHealth = Math.round((this._baseMaxHealth || this.cfg.maxHealth) * threatMults(Progress.level).hp);
    this.health = this.maxHealth;
    this.dead = false;
    this.state = EnemyState.IDLE;
    this.stateT = 0;
    this.flashT = 0;
    this.knockbackPower = 0;
    this._deathT = 0;
    // AI-maneuver flags: a revived husk forgets feints/punish timers.
    this._willFeint = false;
    this._delayedHeavy = false;
    this._windupShort = 0;
    this._defT = 0;
    this._healRush = false;
    // AI layer: forget the trail, pending wake, poise bank, cast/leap
    // commitments; any live bolt fizzles with the rest (dispose() below
    // catches anything the entity teardown still owns).
    this.mode = 'patrol';
    this._alertT = null;
    this._mem = { x: null, z: null, t: Infinity };
    this._aware = false;
    this._seenPlayer = false;
    this._commitWait = 0;
    this._poise = 0;
    this._poiseT = 0;
    this._cast = false;
    this._castCd = 0;
    this._leaping = false;
    this._leapCd = 0;
    this._leapDur = 0;
    this._tg?.hide();
    for (const b of this._bolts) b.dispose();
    this._bolts.length = 0;
    this.model.rotation.set(0, this.facing - Math.PI, 0); // match _syncModel (net visual = facing)
    this.model.position.set(this.position.x, 0, this.position.z);
    this.model.setEnabled(true);
    // The blob disc is redundant while the cascaded shadows are on — the
    // engine clears `blobShadowEnabled` then, and reset() must not undo it.
    this.shadow.isVisible = this.blobShadowEnabled !== false;
    this._culled = false;
    for (const m of this._mats) {
      m.opacity = m.userData.baseOpacity;
    }
    this.shadow.material.opacity = 0.55; // keep in sync with constructor (enterGame() resets every husk)
    this._barRatio = -1; // force a health bar redraw
    this._updateHpBar();
  }

  /** Remove from the scene and free GPU buffers. */
  dispose() {
    unregisterSquadMember(this); // pack registry (squad.js)
    this._tg?.dispose();         // ground telegraph meshes + material
    this._tg = null;
    for (const b of this._bolts) b.dispose();
    this._bolts.length = 0;
    this.model.traverse((obj) => {
      if (obj instanceof Mesh) obj.dispose(false, true); // geometry + materials
    });
    this.shadow.dispose(false, true);
    if (this.hpBar) {
      this.hpBar.dispose();
      this._bar.tex.dispose();
      this._hpBarManager.dispose();
      this.hpBar = null;
    }
  }
}
