/* ============================================================
   VfxSystem — weapon slash arcs, impact shockwaves, dust puffs,
   and 3D lock-on reticle.
   Procedural Babylon.js geometry with smooth fades.

   PERFORMANCE MODEL (graphics pass)
   ----------------------------------
   Every effect used to build a mesh with MeshBuilder, clone a
   material, and dispose both when its fade finished. In a fight
   that is a mesh + geometry + material + shader-effect lookup per
   swing, per hit and per death — GPU buffer churn and GC pressure
   exactly when the frame budget is tightest.

   Now every mesh effect comes from a FIXED pool created once in
   the constructor:

     • one pre-built mesh per slot, reused forever (no create /
       dispose in combat),
     • NO per-event material clones: a slot points at one of the
       shared colour materials and fades through `mesh.visibility`
       (Babylon's per-mesh alpha, which needs no material change),
     • slash arcs rewrite their vertex positions in place through
       CreateRibbon({ instance }) with pre-allocated scratch paths,
     • particle bursts reuse pooled systems and scratch vectors.

   Pools are bounded: when a type is exhausted the OLDEST live
   effect of that type is recycled, so memory never grows and a
   busy fight just shortens the tail of the oldest fade.
   ============================================================ */

import {
  BoundingInfo,
  Mesh,
  MeshBuilder,
  ParticleSystem,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import {
  unlitMat, color4FromHex, Engine, sharedDotTexture,
} from '../core/babylonKit.js';
import { CONFIG } from '../config.js';

/** Gravity default for pooled bursts (shared instance — never allocated
 *  per burst; _burst() re-points every system back to it). */
const DEFAULT_GRAVITY = new Vector3(0, -2.5, 0);

/** Death-dissolve motes leave the corpse already rising, so they only get
 *  a light downward pull to arc them over — also a shared instance. */
const ASH_GRAVITY = new Vector3(0, -0.6, 0);

/** Ribbon resolution. Fixed for every arc so one pooled geometry can be
 *  rewritten in place by CreateRibbon({ instance }). */
const ARC_STEPS = 36;

/** Shared look for every additive slash/shockwave arc material. */
function mkArcMat(scene, color, alpha) {
  const m = unlitMat(scene, { color, alpha, doubleSided: true });
  m.alphaMode = Engine.ALPHA_ADD;
  m.disableDepthWrite = true;
  return m;
}

export class VfxSystem {
  constructor(scene) {
    this.scene = scene;
    this.activeVfx = [];

    // Shared materials — ONE per colour, never cloned. Fades ride
    // mesh.visibility, so a slot can swap colour by swapping its
    // material reference.
    this.matPlayerSlash = mkArcMat(scene, 0x8ec5fc, 0.85);
    this.matPlayerFlameSlash = mkArcMat(scene, 0xff7b28, 0.92);
    this.matBossSlash = mkArcMat(scene, 0xff6a28, 0.85);
    this.matBossSlashP2 = mkArcMat(scene, 0xff2828, 0.9);
    this.matShockwave = mkArcMat(scene, 0xff9944, 0.8);
    this.matSlamDecal = mkArcMat(scene, 0xff6020, 0.78);
    this.matImpact = mkArcMat(scene, 0xfff2d8, 1.0);   // white-hot contact flash
    this.matCast = mkArcMat(scene, 0xb14cff, 0.9);     // violet hexer cast flare

    // Scratch geometry for the slash ribbon: two paths of ARC_STEPS+1
    // points, rewritten in place for every arc (no per-swing vectors).
    this._innerPts = [];
    this._outerPts = [];
    for (let i = 0; i <= ARC_STEPS; i += 1) {
      this._innerPts.push(new Vector3(0, 0, 0));
      this._outerPts.push(new Vector3(0, 0, 0));
    }

    /* ---- Mesh pools ------------------------------------------------
       Each slot = { mesh, live: fx|null }. `live` points at the active
       effect record so the oldest can be recycled when the pool is dry. */
    this._pools = {
      slash: this._makePool('slashArc', 8, () => MeshBuilder.CreateRibbon('slashArc', {
        pathArray: [this._innerPts, this._outerPts],
        sideOrientation: Mesh.DOUBLESIDE,
        updatable: true,
      }, scene), this.matPlayerSlash),
      shockwave: this._makePool('shockwave', 4, () => MeshBuilder.CreateDisc(
        'shockwave', { radius: 0.9, tessellation: 32 }, scene), this.matShockwave),
      decal: this._makePool('slamDecal', 4, () => MeshBuilder.CreateTorus('slamDecal', {
        // Unit torus: the caller bakes its radius into the mesh scaling, so
        // one geometry serves every slam size. Thickness is the same ratio
        // to diameter the per-event torus used (0.12 / 3.52).
        diameter: 1, thickness: 0.036, tessellation: 20,
      }, scene), this.matSlamDecal),
      flash: this._makePool('impactFlash', 10, () => MeshBuilder.CreateDisc(
        'impactFlash', { radius: 0.5, tessellation: 16 }, scene), this.matImpact),
    };
    for (const key of Object.keys(this._pools)) {
      for (const slot of this._pools[key]) {
        if (key === 'flash') slot.mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
        if (key === 'shockwave') slot.mesh.rotation.x = Math.PI / 2; // flat on the ground
        if (key === 'slash') {
          // The arc's vertex positions are rewritten per swing and the pool is
          // built from all-zero paths, which would leave a zero-sized box (and
          // a culled arc). Every arc lives in the local XY plane inside the
          // largest radius used below, so one generous LOCAL box set once is
          // correct for all of them; Babylon re-syncs it with the world matrix
          // as the mesh moves, and the ribbon update passes updateExtends=false
          // so it never overwrites these extents.
          slot.mesh.setBoundingInfo(new BoundingInfo(
            new Vector3(-4, -4, -0.5), new Vector3(4, 4, 0.5)
          ));
        }
      }
    }

    // 3D Lock-On Reticle (souls-style amber dot — CONFIG.lockOn.reticleColor)
    this.reticleGroup = new TransformNode('lockOnReticle', scene);
    const reticleMat = unlitMat(scene, {
      color: parseInt(CONFIG.lockOn.reticleColor.slice(1), 16),
      alpha: 0.9,
    });
    reticleMat.wireframe = true;
    const reticleInnerMat = unlitMat(scene, { color: 0xffddaa });
    this._reticleMat = reticleMat;
    this._reticleInnerMat = reticleInnerMat;
    this._reticleBaseColor = parseInt(CONFIG.lockOn.reticleColor.slice(1), 16);
    this._reticleCrit = false;

    const diamond = MeshBuilder.CreatePolyhedron('lockOnDiamond', { type: 1, size: 0.24 }, scene);
    diamond.material = reticleMat;
    diamond.scaling.set(0.9, 1.2, 0.4);
    diamond.parent = this.reticleGroup;
    this._reticleDiamond = diamond; // Babylon has no .children on TransformNode

    const pip = MeshBuilder.CreateSphere('lockOnPip', { diameter: 0.12, segments: 6 }, scene);
    pip.material = reticleInnerMat;
    pip.parent = this.reticleGroup;

    this.reticleGroup.setEnabled(false);
    this._reticleRot = 0;

    // Pooled particle systems (sparks + dust — the THREE.Points replacement).
    // Reused via start()/stop() like the old per-burst Points objects.
    this._psSparks = this._makeParticleSystem('vfx_sparks', 96);
    this._psDust = this._makeParticleSystem('vfx_dust', 64);
    // Dedicated pools for the two busiest combat beats: hit sparks share a
    // frame with parry shield-sparks (a reset would kill the other burst
    // mid-flight), and death-dissolve motes share a frame with roll dust.
    this._psImpact = this._makeParticleSystem('vfx_impact', 96);
    this._psAsh = this._makeParticleSystem('vfx_ash', 128);
    this._psCast = this._makeParticleSystem('vfx_cast', 48);

    // Scratch colour pair for _burst gradients — a burst must not allocate.
    this._c0 = color4FromHex(0xffffff, 1);
    this._c1 = color4FromHex(0xffffff, 0);
  }

  /** Build a bounded pool of identical, hidden meshes. */
  _makePool(name, size, build, material) {
    const pool = [];
    for (let i = 0; i < size; i += 1) {
      const mesh = build();
      mesh.name = `${name}_${i}`;
      mesh.material = material;
      mesh.isPickable = false;
      mesh.setEnabled(false);
      pool.push({ mesh, live: null });
    }
    return pool;
  }

  /** Take a slot for a new effect. Recycles the oldest live effect of the
   *  same kind when the pool is exhausted — bounded memory, no growth. */
  _acquire(kind) {
    const pool = this._pools[kind];
    let oldest = null;
    for (let i = 0; i < pool.length; i += 1) {
      const slot = pool[i];
      if (!slot.live) return slot;
      if (!oldest || slot.live.t > oldest.live.t) oldest = slot;
    }
    this._retire(oldest.live);
    return oldest;
  }

  /** End an effect and hand its mesh back to the pool. */
  _retire(fx) {
    if (!fx) return;
    if (fx.ps) {
      // Only stop the system when THIS record was the last one using it —
      // two dust puffs a few frames apart share a pool, and retiring the
      // first must not cut the second burst short.
      let shared = false;
      for (let i = 0; i < this.activeVfx.length; i += 1) {
        const other = this.activeVfx[i];
        if (other !== fx && other.ps === fx.ps) { shared = true; break; }
      }
      if (!shared) fx.ps.stop(); // pooled — kept alive for the next burst
    } else if (fx.slot) {
      fx.slot.mesh.setEnabled(false);
      fx.slot.mesh.visibility = 1;
      fx.slot.live = null;
      fx.slot = null;
    }
    const i = this.activeVfx.indexOf(fx);
    if (i >= 0) this.activeVfx.splice(i, 1);
  }

  /** Base ParticleSystem (§8): shared dot sprite, additive, gravity-ready.
   *  Each pooled system OWNS its scratch vectors (emitter, direction pair,
   *  emit box). They used to be shared across every system, so two bursts
   *  started in the same frame — a parry's sparks and a roll's dust, say —
   *  silently re-pointed each other's emitter and velocity box. */
  _makeParticleSystem(name, capacity) {
    const ps = new ParticleSystem(name, capacity, this.scene);
    ps.particleTexture = sharedDotTexture(32);
    ps.blendMode = ParticleSystem.BLENDMODE_ADD;
    ps.minEmitBox = new Vector3(0, 0, 0);
    ps.maxEmitBox = new Vector3(0, 0, 0);
    ps.gravity = new Vector3(0, -2.5, 0); // the old dust branch pulled y down 2.5/s²
    ps.disposeOnStop = false; // pooled — kept alive for reuse
    ps._scratch = {
      emit: new Vector3(0, 0, 0),
      dir1: new Vector3(0, 0, 0),
      dir2: new Vector3(0, 0, 0),
      min: new Vector3(0, 0, 0),
      max: new Vector3(0, 0, 0),
    };
    return ps;
  }

  /** Restart a pooled system with per-burst settings and a fade-out.
   *  `gravity` re-points the system every burst (shared constants — the
   *  default keeps the old dust pull, ASH_GRAVITY lifts death motes).
   *  Every vector argument is a {x,y,z} copied into THIS system's scratch,
   *  so callers pass plain numbers without allocating Vector3s and two
   *  bursts never disturb each other. */
  _burst(ps, opts) {
    const {
      ex, ey, ez, d1, d2, color, alpha, size, life, count, min, max, gravity,
    } = opts;
    const s = ps._scratch;
    ps.reset();
    ps.emitter = s.emit.set(ex, ey, ez);
    ps.gravity = gravity ?? DEFAULT_GRAVITY;
    // Emit boxes are relative to the emitter (the emitter is the box centre).
    if (min) ps.minEmitBox = s.min.set(min.x, min.y, min.z);
    else ps.minEmitBox = s.min.set(0, 0, 0);
    if (max) ps.maxEmitBox = s.max.set(max.x, max.y, max.z);
    else ps.maxEmitBox = s.max.set(0, 0, 0);
    ps.direction1 = s.dir1.set(d1.x, d1.y, d1.z);
    ps.direction2 = s.dir2.set(d2.x, d2.y, d2.z);
    ps.minSize = size;
    ps.maxSize = size;
    ps.minLifeTime = life;
    ps.maxLifeTime = life;
    ps.emitRate = count / life; // ≈ `count` particles over the burst's life
    ps.targetStopDuration = life;
    // Linear alpha fade over the particle lifetime (the old mat.opacity fade).
    // The two gradient Color4s are scratch objects mutated in place.
    const r = ((color >> 16) & 255) / 255;
    const g = ((color >> 8) & 255) / 255;
    const b = (color & 255) / 255;
    this._c0.set(r, g, b, alpha);
    this._c1.set(r, g, b, 0);
    ps.removeColorGradient(0);
    ps.removeColorGradient(1);
    ps.addColorGradient(0, this._c0);
    ps.addColorGradient(1, this._c1);
    ps.start();
  }

  spawnSlashArc(pos, facing, kind = 'player_light', phase2 = false) {
    const isPlayer = kind.startsWith('player');
    const isFlame = kind === 'player_flame' || kind === 'player_art';
    const isHeavy = kind === 'player_heavy' || kind === 'plunge' || isFlame;
    const isSpin = kind === 'boss_spin';
    const isSlam = kind === 'boss_slam';

    const radius = isPlayer ? (isHeavy ? 2.8 : 2.4) : 3.6;
    const arcAngle = isSpin ? Math.PI * 2 : (isPlayer ? (isHeavy ? 1.5 : 1.7) : 2.0);
    const duration = isSpin ? 0.35 : (isHeavy ? 0.28 : 0.2);

    const slot = this._acquire('slash');
    const mesh = slot.mesh;

    // Hollow tapered crescent blade arc in the XY plane (sweeps [0, arcAngle]
    // from +X CCW so the existing -arcAngle/2 rotation centers it identically).
    // Positions are rewritten into the pooled, updatable ribbon.
    const inner = this._innerPts;
    const outer = this._outerPts;
    for (let i = 0; i <= ARC_STEPS; i += 1) {
      const u = i / ARC_STEPS;
      const a = u * arcAngle;
      const c = Math.cos(a);
      const s = Math.sin(a);
      // Taper thickness at both tips (unless full 360° spin)
      const belly = isSpin ? 1 : Math.sin(u * Math.PI);
      const rIn = radius * (0.9 - 0.34 * belly);
      inner[i].set(c * rIn, s * rIn, 0);
      outer[i].set(c * radius, s * radius, 0);
    }
    MeshBuilder.CreateRibbon('slashArc', {
      pathArray: [inner, outer],
      instance: mesh,
    });
    mesh.material = isFlame
      ? this.matPlayerFlameSlash
      : isPlayer
        ? this.matPlayerSlash
        : (phase2 ? this.matBossSlashP2 : this.matBossSlash);
    mesh.visibility = 1;

    if (isSlam || isHeavy) {
      // Vertical chop arc (Y negates vs Three; Z stays as written)
      mesh.rotation.y = -facing;
      mesh.rotation.z = Math.PI / 2 - arcAngle / 2;
      mesh.position.set(
        pos.x + Math.sin(facing) * 1.1,
        pos.y + 1.2,
        pos.z + Math.cos(facing) * 1.1
      );
    } else {
      // Sweeping horizontal slash arc tilted with strike plane
      mesh.rotation.x = -(Math.PI / 2 - 0.2); // X negates vs Three
      mesh.rotation.z = -facing + Math.PI / 2 - arcAngle / 2;
      mesh.position.set(
        pos.x + Math.sin(facing) * 1.0,
        pos.y + 1.15,
        pos.z + Math.cos(facing) * 1.0
      );
    }
    mesh.setEnabled(true);

    const fx = {
      slot,
      mesh,
      t: 0,
      duration,
      initialScale: 0.75,
      targetScale: 1.15,
      type: 'slash',
    };
    slot.live = fx;
    this.activeVfx.push(fx);
  }

  spawnShockwave(pos, maxRadius = 7.5, duration = 0.55) {
    // Flat expanding ring — CreateDisc (ground-parallel like the old RingGeometry).
    const slot = this._acquire('shockwave');
    const mesh = slot.mesh;
    mesh.visibility = 1;
    mesh.position.set(pos.x, 0.04, pos.z);
    mesh.setEnabled(true);
    const fx = {
      slot,
      mesh,
      t: 0,
      duration,
      initialScale: 0.4,
      targetScale: maxRadius,
      type: 'shockwave',
    };
    slot.live = fx;
    this.activeVfx.push(fx);
  }

  /** Ground-hugging impact crack ring for heavy slams, plunges, and Weapon Art. */
  spawnSlamDecal(pos, radius = 2.2) {
    if (!pos) return;
    const slot = this._acquire('decal');
    const mesh = slot.mesh;
    mesh.visibility = 1;
    mesh.position.set(pos.x, (pos.y ?? 0) + 0.05, pos.z);
    mesh.setEnabled(true);
    const fx = {
      slot,
      mesh,
      t: 0,
      duration: 1.25,
      initialScale: 0.55,
      targetScale: 1.15,
      // The pooled torus has a unit diameter, so the radius lives in the
      // scaling — keep it on the record and re-apply it every frame.
      baseScale: radius * 1.6,
      type: 'decal',
    };
    slot.live = fx;
    this.activeVfx.push(fx);
  }

  spawnShieldSparks(pos, isParry = false) {
    const count = isParry ? 24 : 12;
    const speed = isParry ? 4.5 : 2.5;
    const duration = isParry ? 0.35 : 0.22;
    const color = isParry ? 0xffea77 : 0xffa044;
    const size = isParry ? 0.22 : 0.15;

    this._burst(this._psSparks, {
      ex: pos.x, ey: pos.y + 1.2, ez: pos.z,
      // old burst: x/z in ±speed*0.5, upward speed*0.8 + 0.5
      d1: { x: -speed * 0.5, y: 0.5, z: -speed * 0.5 },
      d2: { x: speed * 0.5, y: speed * 0.8 + 0.5, z: speed * 0.5 },
      color,
      alpha: 0.95,
      size,
      life: duration,
      count,
    });

    this.activeVfx.push({
      ps: this._psSparks,
      t: 0,
      duration,
      type: 'dust',
    });
  }

  spawnDustPuff(pos, count = 8) {
    this._burst(this._psDust, {
      // old puff: positions ±0.25 on x/z at y 0.1..0.3 around pos
      ex: pos.x, ey: 0, ez: pos.z,
      min: { x: -0.25, y: 0.1, z: -0.25 },
      max: { x: 0.25, y: 0.3, z: 0.25 },
      d1: { x: -1.1, y: 0.3, z: -1.1 },
      d2: { x: 1.1, y: 1.5, z: 1.1 },
      color: 0x8a92a6,
      alpha: 0.6,
      size: 0.18,
      life: 0.45,
      count,
    });

    this.activeVfx.push({
      ps: this._psDust,
      t: 0,
      duration: 0.45,
      type: 'dust',
    });
  }

  /* ---- Contact beats --------------------------------------------------
     spawnImpact / spawnDeathAsh / spawnCastFlash are called from Engine's
     combat hooks (Player.onHitEnemy, husk/boss onDeath, hexer onCast).
     Each = one billboarded flash disc from the POOL + one burst on a
     DEDICATED pooled system, so simultaneous beats (parry sparks + hit
     sparks, roll dust + death ash) never reset each other mid-flight.
     All bookkeeping rides activeVfx → update()/clearAll(). */

  /** Start a pooled billboard flash. */
  _flash(x, y, z, material, duration, initialScale, targetScale, peakAlpha) {
    const slot = this._acquire('flash');
    const mesh = slot.mesh;
    mesh.material = material;
    mesh.visibility = peakAlpha;
    mesh.position.set(x, y, z);
    mesh.scaling.set(initialScale, initialScale, initialScale);
    mesh.setEnabled(true);
    const fx = {
      slot, mesh, t: 0, duration, type: 'flash',
      initialScale, targetScale, peakAlpha,
    };
    slot.live = fx;
    this.activeVfx.push(fx);
    return fx;
  }

  /** Blade-meets-armour flash at the swing point. `heavy` = crit/heavy
   *  landing: bigger pop, wider spark cone, slightly longer spark life. */
  spawnImpact(pos, heavy = false) {
    const dur = heavy ? 0.24 : 0.16;
    this._flash(
      pos.x, pos.y, pos.z, this.matImpact, dur,
      heavy ? 1.2 : 0.8, heavy ? 3.4 : 2.2, 1.0
    );

    const life = heavy ? 0.42 : 0.3;
    const speed = heavy ? 4.6 : 3.0;
    this._burst(this._psImpact, {
      ex: pos.x, ey: pos.y, ez: pos.z,
      d1: { x: -speed, y: -0.4, z: -speed },
      d2: { x: speed, y: speed * 1.4, z: speed },
      color: heavy ? 0xfff2d8 : 0xffd9a0,
      alpha: 1.0,
      size: heavy ? 0.17 : 0.12,
      life,
      count: heavy ? 30 : 16,
    });
    this.activeVfx.push({ ps: this._psImpact, t: 0, duration: life, type: 'dust' });
  }

  /** Death dissolve: pale motes lift off the corpse and drift up while a
   *  soft flash marks where it stood (souls-style ash return). Engine may
   *  pass a missing position on edge-case deaths — no-op then. */
  spawnDeathAsh(pos) {
    if (!pos) return;

    const life = 1.15;
    this._burst(this._psAsh, {
      ex: pos.x, ey: pos.y, ez: pos.z,
      // Emit box hugs the body: wide enough for a boss silhouette, low
      // enough that motes read as leaving the corpse, not the sky.
      min: { x: -0.45, y: 0.1, z: -0.45 },
      max: { x: 0.45, y: 1.9, z: 0.45 },
      d1: { x: -0.5, y: 1.0, z: -0.5 },
      d2: { x: 0.5, y: 2.6, z: 0.5 },
      gravity: ASH_GRAVITY,      // gentle arc up, never rains back down
      color: 0xc9c2b8,           // bone-grey ash with a warm bias
      alpha: 0.85,
      size: 0.16,
      life,
      count: 46,
    });
    this.activeVfx.push({ ps: this._psAsh, t: 0, duration: life, type: 'dust' });

    // Dissolve pop at chest height — quick, low-alpha, never a white-out.
    this._flash(pos.x, pos.y + 1.1, pos.z, this.matImpact, 0.35, 0.6, 2.6, 0.6);
  }

  /** Hexer bolt release (docs/INTEGRATION.md → ashen-ai onCast hand-off):
   *  violet flare at the caster's chest + a small spark lift, so the cast
   *  reads even at pack distance where the bolt itself is tiny. */
  spawnCastFlash(pos) {
    if (!pos) return;

    this._flash(pos.x, pos.y + 1.35, pos.z, this.matCast, 0.3, 0.4, 1.9, 0.9);

    const life = 0.5;
    this._burst(this._psCast, {
      ex: pos.x, ey: pos.y + 1.3, ez: pos.z,
      d1: { x: -0.7, y: 0.4, z: -0.7 },
      d2: { x: 0.7, y: 2.2, z: 0.7 },
      color: 0xb14cff,
      alpha: 0.95,
      size: 0.13,
      life,
      count: 14,
    });
    this.activeVfx.push({ ps: this._psCast, t: 0, duration: life, type: 'dust' });
  }

  setLockOnTarget(target, critKind = null) {
    if (!target) {
      this.reticleGroup.setEnabled(false);
      this._reticleCrit = false;
      return;
    }
    this.reticleGroup.setEnabled(true);
    const yOff = target.radius ? target.radius * 2.2 : 1.9;
    this.reticleGroup.position.set(target.position.x, target.position.y + yOff, target.position.z);

    const isCrit = Boolean(critKind);
    if (isCrit !== this._reticleCrit) {
      this._reticleCrit = isCrit;
      const outer = isCrit ? 0xff3b30 : this._reticleBaseColor;
      const inner = isCrit ? 0xffe066 : 0xffddaa;
      this._reticleMat.emissiveColor?.set(
        ((outer >> 16) & 255) / 255,
        ((outer >> 8) & 255) / 255,
        (outer & 255) / 255
      );
      this._reticleInnerMat.emissiveColor?.set(
        ((inner >> 16) & 255) / 255,
        ((inner >> 8) & 255) / 255,
        (inner & 255) / 255
      );
    }
  }

  update(dt) {
    if (this.reticleGroup.isEnabled()) {
      this._reticleRot += dt * (this._reticleCrit ? 6.4 : 3.2);
      const d = this._reticleDiamond;
      if (d && !d.isDisposed()) {
        d.rotation.y = -this._reticleRot; // Y negates vs Three
        d.rotation.z = Math.sin(this._reticleRot * 2) * 0.2;
      }
      const amp = this._reticleCrit ? 0.24 : 0.12;
      const s = (this._reticleCrit ? 1.18 : 1.0) + Math.sin(this._reticleRot * 3) * amp;
      this.reticleGroup.scaling.set(s, s, s);
    }

    // Reverse walk: _retire() splices the current entry out of the list.
    for (let i = this.activeVfx.length - 1; i >= 0; i -= 1) {
      const fx = this.activeVfx[i];
      fx.t += dt;
      const p = Math.min(fx.t / fx.duration, 1.0);

      if (fx.type === 'slash') {
        const scale = fx.initialScale + (fx.targetScale - fx.initialScale) * p;
        fx.mesh.scaling.set(scale, scale, scale);
        fx.mesh.visibility = Math.max(0, (1 - p) * 0.9);
      } else if (fx.type === 'shockwave') {
        const scale = fx.initialScale + (fx.targetScale - fx.initialScale) * Math.sqrt(p);
        fx.mesh.scaling.set(scale, scale, 1);
        fx.mesh.visibility = Math.max(0, (1 - p) * 0.8);
      } else if (fx.type === 'decal') {
        const e = 1 - (1 - p) * (1 - p);
        const scale = (fx.initialScale + (fx.targetScale - fx.initialScale) * Math.min(1, e * 3.5))
          * fx.baseScale;
        fx.mesh.scaling.set(scale, 0.18, scale);
        fx.mesh.visibility = Math.max(0, (1 - p) * 0.78);
      } else if (fx.type === 'flash') {
        // Billboarded contact/cast/death pop: ease-out scale so it snaps
        // open then settles, alpha falls off faster than linear (quadratic
        // read: bright first frame, gone before it can smear).
        const e = 1 - (1 - p) * (1 - p);
        const scale = fx.initialScale + (fx.targetScale - fx.initialScale) * e;
        fx.mesh.scaling.set(scale, scale, scale);
        fx.mesh.visibility = fx.peakAlpha * (1 - p) * (1 - p);
      } else if (fx.type === 'dust') {
        // Particles are simulated (and faded) by Babylon now — only the
        // lifetime bookkeeping stays here.
      }

      if (p >= 1.0) this._retire(fx);
    }
  }

  clearAll() {
    // Copy first: _retire() splices out of activeVfx.
    const live = this.activeVfx.slice();
    for (let i = 0; i < live.length; i += 1) this._retire(live[i]);
    this.activeVfx.length = 0;
    this.reticleGroup.setEnabled(false);
  }

  dispose() {
    this.clearAll();
    // dispose(false): the dot sprite is SHARED (babylonKit.sharedDotTexture),
    // so it must outlive the systems.
    this._psSparks.dispose(false);
    this._psDust.dispose(false);
    this._psImpact.dispose(false);
    this._psAsh.dispose(false);
    this._psCast.dispose(false);
    for (const key of Object.keys(this._pools)) {
      for (const slot of this._pools[key]) slot.mesh.dispose(false, false);
    }
    this._pools = {};
    // Shared arc materials (never cloned, so nothing else owns them).
    this.matPlayerSlash.dispose();
    this.matPlayerFlameSlash.dispose();
    this.matBossSlash.dispose();
    this.matBossSlashP2.dispose();
    this.matShockwave.dispose();
    this.matSlamDecal.dispose();
    this.matImpact.dispose();
    this.matCast.dispose();
    this.reticleGroup.getChildMeshes().forEach((m) => m.dispose(false, true));
    this.reticleGroup.dispose();
  }
}
