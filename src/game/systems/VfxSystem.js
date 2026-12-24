/* ============================================================
   VfxSystem — weapon slash arcs, impact shockwaves, dust puffs,
   and 3D lock-on reticle.
   Procedural Babylon.js geometry with smooth fades.
   ============================================================ */

import {
  Mesh,
  MeshBuilder,
  ParticleSystem,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import { unlitMat, canvasTexture, color4FromHex, Engine } from '../core/babylonKit.js';
import { CONFIG } from '../config.js';

/** Gravity default for pooled bursts (shared instance — never allocated
 *  per burst; _burst() re-points every system back to it). */
const DEFAULT_GRAVITY = new Vector3(0, -2.5, 0);

/** Death-dissolve motes leave the corpse already rising, so they only get
 *  a light downward pull to arc them over — also a shared instance. */
const ASH_GRAVITY = new Vector3(0, -0.6, 0);

/** Tiny soft radial dot used as the particle sprite (procedural only). */
function makeDotTexture(name) {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = canvasTexture(canvas, { alpha: true });
  tex.name = name;
  return tex;
}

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

    // Shared materials
    this.matPlayerSlash = mkArcMat(scene, 0x8ec5fc, 0.85);
    this.matPlayerFlameSlash = mkArcMat(scene, 0xff7b28, 0.92);
    this.matBossSlash = mkArcMat(scene, 0xff6a28, 0.85);
    this.matBossSlashP2 = mkArcMat(scene, 0xff2828, 0.9);
    this.matShockwave = mkArcMat(scene, 0xff9944, 0.8);
    this.matSlamDecal = mkArcMat(scene, 0xff6020, 0.78);
    this.matImpact = mkArcMat(scene, 0xfff2d8, 1.0);   // white-hot contact flash
    this.matCast = mkArcMat(scene, 0xb14cff, 0.9);     // violet hexer cast flare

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

    this.reticleGroup.setEnabled(false); // was reticleGroup.visible = false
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
  }

  /** Base ParticleSystem (§8): procedural dot sprite, additive, gravity-ready. */
  _makeParticleSystem(name, capacity) {
    const ps = new ParticleSystem(name, capacity, this.scene);
    ps.particleTexture = makeDotTexture(`${name}_tex`);
    ps.blendMode = ParticleSystem.BLENDMODE_ADD;
    ps.minEmitBox = new Vector3(0, 0, 0);
    ps.maxEmitBox = new Vector3(0, 0, 0);
    ps.gravity = new Vector3(0, -2.5, 0); // the old dust branch pulled y down 2.5/s²
    ps.disposeOnStop = false; // pooled — kept alive for reuse
    return ps;
  }

  /** Restart a pooled system with per-burst settings and a fade-out.
   *  `gravity` re-points the system every burst (shared constants — the
   *  default keeps the old dust pull, ASH_GRAVITY lifts death motes). */
  _burst(ps, opts) {
    const {
      emitter, direction1, direction2, color, alpha, size, life, count,
      emitMin, emitMax, gravity,
    } = opts;
    ps.reset();
    ps.emitter = emitter;
    ps.gravity = gravity ?? DEFAULT_GRAVITY;
    // Emit boxes are relative to the emitter (the emitter is the box centre).
    ps.minEmitBox = emitMin ?? new Vector3(0, 0, 0);
    ps.maxEmitBox = emitMax ?? new Vector3(0, 0, 0);
    ps.direction1 = direction1;
    ps.direction2 = direction2;
    ps.minSize = size;
    ps.maxSize = size;
    ps.minLifeTime = life;
    ps.maxLifeTime = life;
    ps.emitRate = count / life; // ≈ `count` particles over the burst's life
    ps.targetStopDuration = life;
    // Linear alpha fade over the particle lifetime (the old mat.opacity fade).
    ps.removeColorGradient(0);
    ps.removeColorGradient(1);
    ps.addColorGradient(0, color4FromHex(color, alpha));
    ps.addColorGradient(1, color4FromHex(color, 0));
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

    // Hollow tapered crescent blade arc in the XY plane (sweeps [0, arcAngle]
    // from +X CCW so the existing -arcAngle/2 rotation centers it identically).
    const steps = isSpin ? 36 : 24;
    const innerPts = [];
    const outerPts = [];
    for (let i = 0; i <= steps; i += 1) {
      const u = i / steps;
      const a = u * arcAngle;
      const c = Math.cos(a);
      const s = Math.sin(a);
      // Taper thickness at both tips (unless full 360° spin)
      const belly = isSpin ? 1 : Math.sin(u * Math.PI);
      const rIn = radius * (0.9 - 0.34 * belly);
      innerPts.push(new Vector3(c * rIn, s * rIn, 0));
      outerPts.push(new Vector3(c * radius, s * radius, 0));
    }
    const mesh = MeshBuilder.CreateRibbon('slashArc', {
      pathArray: [innerPts, outerPts],
      sideOrientation: Mesh.DOUBLESIDE,
    }, this.scene);
    const mat = (isFlame
      ? this.matPlayerFlameSlash
      : isPlayer
        ? this.matPlayerSlash
        : (phase2 ? this.matBossSlashP2 : this.matBossSlash)).clone();
    mesh.material = mat;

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

    this.activeVfx.push({
      mesh,
      mat,
      t: 0,
      duration,
      initialScale: 0.75,
      targetScale: 1.15,
      type: 'slash',
    });
  }

  spawnShockwave(pos, maxRadius = 7.5, duration = 0.55) {
    // Flat expanding ring — CreateDisc (ground-parallel like the old RingGeometry).
    const mesh = MeshBuilder.CreateDisc('shockwave', { radius: 0.9, tessellation: 32 }, this.scene);
    const mat = this.matShockwave.clone();
    mesh.material = mat;
    mesh.rotation.x = Math.PI / 2; // flat on the ground (was -PI/2 in Three)
    mesh.position.set(pos.x, 0.04, pos.z);

    this.activeVfx.push({
      mesh,
      mat,
      t: 0,
      duration,
      initialScale: 0.4,
      targetScale: maxRadius,
      type: 'shockwave',
    });
  }

  /** Ground-hugging impact crack ring for heavy slams, plunges, and Weapon Art. */
  spawnSlamDecal(pos, radius = 2.2) {
    if (!pos) return;
    const mesh = MeshBuilder.CreateTorus('slamDecal', {
      diameter: radius * 1.6,
      thickness: 0.12,
      tessellation: 20,
    }, this.scene);
    const mat = this.matSlamDecal.clone();
    mesh.material = mat;
    mesh.scaling.set(1, 0.18, 1);
    mesh.position.set(pos.x, (pos.y ?? 0) + 0.05, pos.z);
    this.activeVfx.push({
      mesh,
      mat,
      t: 0,
      duration: 1.25,
      initialScale: 0.55,
      targetScale: 1.15,
      type: 'decal',
    });
  }

  spawnShieldSparks(pos, isParry = false) {
    const count = isParry ? 24 : 12;
    const speed = isParry ? 4.5 : 2.5;
    const duration = isParry ? 0.35 : 0.22;
    const color = isParry ? 0xffea77 : 0xffa044;
    const size = isParry ? 0.22 : 0.15;

    this._burst(this._psSparks, {
      emitter: new Vector3(pos.x, pos.y + 1.2, pos.z),
      // old burst: x/z in ±speed*0.5, upward speed*0.8 + 0.5
      direction1: new Vector3(-speed * 0.5, 0.5, -speed * 0.5),
      direction2: new Vector3(speed * 0.5, speed * 0.8 + 0.5, speed * 0.5),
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
      emitter: new Vector3(pos.x, 0, pos.z),
      emitMin: new Vector3(-0.25, 0.1, -0.25),
      emitMax: new Vector3(0.25, 0.3, 0.25),
      direction1: new Vector3(-1.1, 0.3, -1.1),
      direction2: new Vector3(1.1, 1.5, 1.1),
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
     Each = one billboarded flash disc (cloned material, disposed with the
     mesh) + one burst on a DEDICATED pooled system, so simultaneous beats
     (parry sparks + hit sparks, roll dust + death ash) never reset each
     other mid-flight. All bookkeeping rides activeVfx → update()/clearAll(). */

  /** Blade-meets-armour flash at the swing point. `heavy` = crit/heavy
   *  landing: bigger pop, wider spark cone, slightly longer spark life. */
  spawnImpact(pos, heavy = false) {
    const dur = heavy ? 0.24 : 0.16;
    const mesh = MeshBuilder.CreateDisc('impactFlash', {
      radius: 0.5, tessellation: 16,
    }, this.scene);
    const mat = this.matImpact.clone();
    mesh.material = mat;
    mesh.billboardMode = Mesh.BILLBOARDMODE_ALL; // always square to camera
    mesh.position.set(pos.x, pos.y, pos.z);
    this.activeVfx.push({
      mesh, mat, t: 0, duration: dur, type: 'flash',
      initialScale: heavy ? 1.2 : 0.8,
      targetScale: heavy ? 3.4 : 2.2,
      peakAlpha: 1.0,
    });

    const life = heavy ? 0.42 : 0.3;
    const speed = heavy ? 4.6 : 3.0;
    this._burst(this._psImpact, {
      emitter: new Vector3(pos.x, pos.y, pos.z),
      direction1: new Vector3(-speed, -0.4, -speed),
      direction2: new Vector3(speed, speed * 1.4, speed),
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
      emitter: new Vector3(pos.x, pos.y, pos.z),
      // Emit box hugs the body: wide enough for a boss silhouette, low
      // enough that motes read as leaving the corpse, not the sky.
      emitMin: new Vector3(-0.45, 0.1, -0.45),
      emitMax: new Vector3(0.45, 1.9, 0.45),
      direction1: new Vector3(-0.5, 1.0, -0.5),
      direction2: new Vector3(0.5, 2.6, 0.5),
      gravity: ASH_GRAVITY,      // gentle arc up, never rains back down
      color: 0xc9c2b8,           // bone-grey ash with a warm bias
      alpha: 0.85,
      size: 0.16,
      life,
      count: 46,
    });
    this.activeVfx.push({ ps: this._psAsh, t: 0, duration: life, type: 'dust' });

    // Dissolve pop at chest height — quick, low-alpha, never a white-out.
    const mesh = MeshBuilder.CreateDisc('deathFlash', {
      radius: 0.5, tessellation: 16,
    }, this.scene);
    const mat = this.matImpact.clone();
    mesh.material = mat;
    mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
    mesh.position.set(pos.x, pos.y + 1.1, pos.z);
    this.activeVfx.push({
      mesh, mat, t: 0, duration: 0.35, type: 'flash',
      initialScale: 0.6, targetScale: 2.6, peakAlpha: 0.6,
    });
  }

  /** Hexer bolt release (docs/INTEGRATION.md → ashen-ai onCast hand-off):
   *  violet flare at the caster's chest + a small spark lift, so the cast
   *  reads even at pack distance where the bolt itself is tiny. */
  spawnCastFlash(pos) {
    if (!pos) return;

    const mesh = MeshBuilder.CreateDisc('castFlash', {
      radius: 0.5, tessellation: 16,
    }, this.scene);
    const mat = this.matCast.clone();
    mesh.material = mat;
    mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
    mesh.position.set(pos.x, pos.y + 1.35, pos.z);
    this.activeVfx.push({
      mesh, mat, t: 0, duration: 0.3, type: 'flash',
      initialScale: 0.4, targetScale: 1.9, peakAlpha: 0.9,
    });

    const life = 0.5;
    this._burst(this._psCast, {
      emitter: new Vector3(pos.x, pos.y + 1.3, pos.z),
      direction1: new Vector3(-0.7, 0.4, -0.7),
      direction2: new Vector3(0.7, 2.2, 0.7),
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

    for (let i = this.activeVfx.length - 1; i >= 0; i -= 1) {
      const fx = this.activeVfx[i];
      fx.t += dt;
      const p = Math.min(fx.t / fx.duration, 1.0);

      if (fx.type === 'slash') {
        const scale = fx.initialScale + (fx.targetScale - fx.initialScale) * p;
        fx.mesh.scaling.set(scale, scale, scale);
        fx.mat.alpha = Math.max(0, (1 - p) * 0.9);
      } else if (fx.type === 'shockwave') {
        const scale = fx.initialScale + (fx.targetScale - fx.initialScale) * Math.sqrt(p);
        fx.mesh.scaling.set(scale, scale, 1);
        fx.mat.alpha = Math.max(0, (1 - p) * 0.8);
      } else if (fx.type === 'decal') {
        const e = 1 - (1 - p) * (1 - p);
        const scale = fx.initialScale + (fx.targetScale - fx.initialScale) * Math.min(1, e * 3.5);
        fx.mesh.scaling.set(scale, 0.18, scale);
        fx.mat.alpha = Math.max(0, (1 - p) * 0.78);
      } else if (fx.type === 'flash') {
        // Billboarded contact/cast/death pop: ease-out scale so it snaps
        // open then settles, alpha falls off faster than linear (quadratic
        // read: bright first frame, gone before it can smear).
        const e = 1 - (1 - p) * (1 - p);
        const scale = fx.initialScale + (fx.targetScale - fx.initialScale) * e;
        fx.mesh.scaling.set(scale, scale, scale);
        fx.mat.alpha = fx.peakAlpha * (1 - p) * (1 - p);
      } else if (fx.type === 'dust') {
        // Particles are simulated (and faded) by Babylon now — only the
        // lifetime bookkeeping stays here.
      }

      if (p >= 1.0) {
        if (fx.ps) {
          fx.ps.stop(); // pooled — kept alive for the next burst
        } else {
          fx.mesh.dispose(false, true); // mesh + cloned material
        }
        this.activeVfx.splice(i, 1);
      }
    }
  }

  clearAll() {
    this.activeVfx.forEach((fx) => {
      if (fx.ps) {
        fx.ps.stop();
      } else {
        fx.mesh.dispose(false, true); // mesh + cloned material
      }
    });
    this.activeVfx = [];
    this.reticleGroup.setEnabled(false);
  }

  dispose() {
    this.clearAll();
    this._psSparks.dispose();
    this._psDust.dispose();
    this._psImpact.dispose();
    this._psAsh.dispose();
    this._psCast.dispose();
    // Shared arc materials (the per-burst clones died with their meshes).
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
