/* ============================================================
   CameraRig — third-person over-the-shoulder action camera.
   Responsive mouse control (Pointer Lock + drag fallback).
   Smooth damping, pitch clamping, asymmetric wall pull-in.
   Soft-lock framing: locking a target never moves the CAMERA —
   it eases the LOOK point toward the fight (CONFIG.lockOn.softness).

   Combat-feel pass (see game/combat/feel.js):
     • trauma² directional screen shake — Engine's cameraRig.shake(n)
       and Player's Feel.impact() events both feed ONE trauma pool;
       shake amplitude scales with trauma² so small taps stay subtle
       and parries/knockdowns read as real impacts
     • FOV kick — sprint stretch + impact punch, eased, reduced-motion
       aware (prefers-reduced-motion scales it down)
     • R = realign the camera behind the player (consumeRealign)
     • asymmetric wall ray — yanks in fast (26/s) when geometry
       intrudes, eases back out slow (7/s) so a passing pillar never
       snaps the lens back at you
   ============================================================ */

import { Ray, Vector3 } from '@babylonjs/core';
import { CONFIG } from '../config.js';
import { terrainHeight } from './terrain.js';
import { Feel, SHAKE, FOV, angleDelta } from '../combat/feel.js';

/* Same probe AtmosphereSystem uses: one module-load read, no per-frame
 * matchMedia cost. Reduced motion scales shake/FOV down, never off —
 * impact feedback is gameplay information. */
const REDUCED = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

/* ---- Framing / realign tuning ---- */
const REALIGN_TIME = 0.3;    // seconds for the R-key swing behind you
const FRAME_RATE = 6;        // 1/s easing of the lock-on look offset
const FRAME_PULL = 0.22;     // share of the player→target distance pulled
const FRAME_MAX_DIST = 6;    // …capped so close foes don't over-rotate
const GUARD_TUCK = 0.45;     // metres the lens tucks in while guarding

function easeOut(p) {
  return 1 - (1 - p) * (1 - p);
}

export class CameraRig {
  constructor(camera, input, obstacles) {
    this.camera = camera;
    this.input = input;
    this.obstacles = obstacles;

    this.yaw = 0;
    this.pitch = 0.28;

    /* ---- Feel state (trauma / FOV / realign) ---- */
    this._trauma = 0;      // accumulated shake energy (0..SHAKE.clamp)
    this._dirX = 0;        // last impact direction (shake kick axis)
    this._dirZ = 0;
    this._shakeT = 0;      // phase clock for the directional oscillation
    this._fovKick = 0;     // impact FOV impulse (radians, decaying)
    this._baseFov = null;  // lens baseline captured on first update
    this._realignT = 1;    // >= 1 = no realign in flight
    this._realignFrom = 0;
    this._realignTo = 0;
    this._frameW = 0;      // eased lock-on look-offset weight

    /* ---- Follow state ---- */
    // The follow lerps THIS un-shaken base, never camera.position — otherwise
    // every shake frame would bleed random offsets into the damping and the
    // camera would drift in a noisy random walk.
    this._basePos = new Vector3();
    this._baseInit = false;  // false until reset() (or first update) seeds it
    this._goal = new Vector3();
    this._wallDist = CONFIG.player.camDistance; // smoothed collision distance
    this._look = new Vector3();

    // Babylon's Ray stores origin/direction BY REFERENCE, so give it two
    // vectors it owns outright and write into them per frame.
    this._ray = new Ray(new Vector3(0, 0, 0), new Vector3(0, 0, 1), 1);
    this._target = new Vector3();
    this._desired = new Vector3();
    this._dir = new Vector3();
    // Wall-occlusion pick filter. Three's
    // `raycaster.intersectObjects(obstacles, false)` was a pure membership
    // test against the meshes buildWorld returned in `obstacles` — a Set
    // lookup reproduces it exactly (no userData/metadata flag needed; when a
    // predicate is supplied, Babylon skips its own isPickable/isEnabled/
    // isVisible checks and lets the predicate decide).
    this._obstacleSet = new Set(obstacles || []);
    this._pickObstacle = (m) => this._obstacleSet.has(m);
  }

  reset(targetPos, facing) {
    this.yaw = facing + Math.PI;
    this.pitch = 0.28;
    const cfg = CONFIG.player;
    this._target.set(targetPos.x, targetPos.y + cfg.eyeHeight, targetPos.z);
    this._look.copyFrom(this._target);
    const cp = Math.cos(this.pitch);
    const d = cfg.camDistance;
    this._basePos.set(
      this._target.x + Math.sin(this.yaw) * cp * d,
      this._target.y + Math.sin(this.pitch) * d,
      this._target.z + Math.cos(this.yaw) * cp * d
    );
    this.camera.position.copyFrom(this._basePos);
    this.camera.setTarget(this._look);
    this._baseInit = true;
    // Fresh life, fresh lens: no leftover trauma/kick, collision distance
    // back to full, realign complete.
    this._trauma = 0;
    this._fovKick = 0;
    this._wallDist = d;
    this._realignT = 1;
    this._frameW = 0;
  }

  update(dt, targetPos, settings, lockTarget = null, eyeOffset = 0, distOffset = 0) {
    const cfg = CONFIG.player;

    /* ---- Mouse input ---- */
    const d = this.input.consumeMouseDelta();
    const sens = cfg.camSensitivity * (settings?.sensitivity || 1.0);

    // Camera forward is (-sin yaw, -cos yaw); d( forward )/d(yaw) points at
    // camera-right, so mouse-right must RAISE yaw. The Three.js port kept
    // `yaw -=`, which mirrored horizontal look (mouse right → view left).
    this.yaw += d.x * sens;
    this.pitch += d.y * sens * (settings?.invertY ? -1 : 1);
    this.pitch = Math.max(cfg.camPitchMin, Math.min(cfg.camPitchMax, this.pitch));

    /* ---- R: realign behind the player ---- */
    // Requested by InputManager.consumeRealign (R key). Blends yaw to
    // "behind the player's facing" over REALIGN_TIME — short enough to feel
    // like a snap, long enough to read as a move instead of a teleport.
    if (this.input.consumeRealign?.()) {
      this._realignT = 0;
      this._realignFrom = this.yaw;
      this._realignTo = Feel.flags.facing + Math.PI;
    }
    if (this._realignT < 1) {
      this._realignT = Math.min(1, this._realignT + dt / REALIGN_TIME);
      this.yaw = this._realignFrom
        + angleDelta(this._realignFrom, this._realignTo) * easeOut(this._realignT);
    }

    /* ---- Combat-feel bus: drain Player/Engine events into this frame ---- */
    const ev = Feel.consume();
    if (ev.trauma > 0) {
      this._trauma = Math.min(SHAKE.clamp, this._trauma + ev.trauma);
      // Direction is last-writer-wins (Feel already normalised it).
      this._dirX = ev.dirX;
      this._dirZ = ev.dirZ;
    }
    if (ev.fov > 0) this._fovKick = Math.min(FOV.maxImpulse * 2, this._fovKick + ev.fov);
    this._trauma *= Math.exp(-SHAKE.decay * dt);   // exponential bleed-off
    if (this._trauma < 0.003) this._trauma = 0;
    this._fovKick *= Math.exp(-FOV.impulseDecay * dt);
    if (this._fovKick < 0.001) this._fovKick = 0;
    this._shakeT += dt;

    /* ---- Eye: over-shoulder offset (guard tucks the lens in behind the shield) ---- */
    const shoulder = 0.42;
    const shoulderX = Math.cos(this.yaw) * shoulder;
    const shoulderZ = -Math.sin(this.yaw) * shoulder;
    this._target.set(
      targetPos.x + shoulderX,
      targetPos.y + cfg.eyeHeight + eyeOffset,
      targetPos.z + shoulderZ
    );

    /* ---- Look point: soft-lock framing (eased, never moves the camera) ---- */
    // Locking pulls the LOOK point toward the player→target line so the foe
    // sits off-centre in frame (over-shoulder duel framing). Weight eases in
    // and out so a target swap never snaps the lens; softness 0 disables it.
    const frameGoal = lockTarget && !lockTarget.dead ? CONFIG.lockOn.softness : 0;
    this._frameW += (frameGoal - this._frameW) * (1 - Math.exp(-FRAME_RATE * dt));
    this._look.copyFrom(this._target);
    if (this._frameW > 1e-4 && lockTarget && !lockTarget.dead) {
      const tdx = lockTarget.position.x - targetPos.x;
      const tdz = lockTarget.position.z - targetPos.z;
      const td = Math.hypot(tdx, tdz);
      if (td > 1e-4) {
        const pull = Math.min(td, FRAME_MAX_DIST) * FRAME_PULL * this._frameW;
        this._look.x += (tdx / td) * pull;
        this._look.z += (tdz / td) * pull;
        // Slight vertical lead so tall foes stay in frame.
        this._look.y += Math.min(1.2, (lockTarget.position.y - targetPos.y) * 0.15 * this._frameW);
      }
    }

    /* ---- Desired position on the orbit sphere ---- */
    // Guard framing: tuck in behind the shield (defensive hunch).
    const tuck = Feel.flags.guarding ? GUARD_TUCK : 0;
    const dist = Math.max(2, cfg.camDistance + distOffset - tuck);
    const cp = Math.cos(this.pitch);
    this._desired.set(
      this._target.x + Math.sin(this.yaw) * cp * dist,
      this._target.y + Math.sin(this.pitch) * dist,
      this._target.z + Math.cos(this.yaw) * cp * dist
    );

    /* ---- Camera collision: ray from target toward desired ---- */
    this._dir.copyFrom(this._desired).subtractInPlace(this._target);
    const len = this._dir.length();
    this._dir.normalize();
    this._ray.origin.copyFrom(this._target);
    this._ray.direction.copyFrom(this._dir);
    this._ray.length = len;
    const scene = this.camera.getScene();
    const hit = scene.pickWithRay(this._ray, this._pickObstacle);

    // Asymmetric wall distance: intruding geometry yanks the lens in fast,
    // clearing it eases the lens back out slowly — the classic "snap shut,
    // breathe open" that keeps walls from flickering the camera.
    let desiredDist = len;
    if (hit && hit.hit) desiredDist = Math.max(hit.distance - 0.3, 0.6);
    if (this._wallDist > len) this._wallDist = len; // dist shrank (dismount)
    const rate = desiredDist < this._wallDist ? 26 : 7;
    this._wallDist += (desiredDist - this._wallDist) * (1 - Math.exp(-rate * dt));

    /* ---- Smooth follow of the UN-SHAKEN base ---- */
    // First frame without a reset() seeds the base from wherever the camera
    // already is, so the rig never lerps in from the world origin.
    if (!this._baseInit) {
      this._basePos.copyFrom(this.camera.position);
      this._baseInit = true;
    }
    this._goal.copyFrom(this._dir).scaleInPlace(this._wallDist).addInPlace(this._target);
    const k = 1 - Math.exp(-15 * dt);
    Vector3.LerpToRef(this._basePos, this._goal, k, this._basePos);
    // Terrain clearance — with real relief the orbit can otherwise sink
    // into a hillside between the collision ray and the final position.
    const gy = terrainHeight(this._basePos.x, this._basePos.z);
    if (this._basePos.y < gy + 1.0) this._basePos.y = gy + 1.0;
    this.camera.position.copyFrom(this._basePos);

    /* ---- FOV kick: sprint stretch + impact punch ---- */
    if (this._baseFov === null) this._baseFov = this.camera.fov; // Engine's 58°
    const reducedFov = REDUCED ? FOV.reducedFactor : 1;
    const goalFov = this._baseFov
      + (Feel.flags.sprint ? FOV.sprintKick * reducedFov : 0)
      + this._fovKick * reducedFov;
    this.camera.fov += (goalFov - this.camera.fov) * Math.min(1, FOV.lerp * dt);

    /* ---- Trauma² directional shake (applied AFTER the follow) ---- */
    if (this._trauma > 0) {
      const t2 = this._trauma * this._trauma; // small taps stay subtle
      const amp = SHAKE.amp * t2 * (REDUCED ? SHAKE.reducedFactor : 1);
      const rnd = (1 - SHAKE.dirBoost) * amp;
      // Random white-noise share…
      this.camera.position.x += (Math.random() - 0.5) * rnd * 2;
      this.camera.position.y += (Math.random() - 0.5) * rnd * 2;
      this.camera.position.z += (Math.random() - 0.5) * rnd * 2;
      // …plus an oscillating kick along the hit direction (a constant offset
      // would just re-centre the camera; sin() makes it shove and return).
      const osc = Math.sin(this._shakeT * 43);
      this.camera.position.x += this._dirX * SHAKE.dirBoost * amp * osc;
      this.camera.position.z += this._dirZ * SHAKE.dirBoost * amp * osc;

      // Look-target jitter reads as angular kick without moving the lens.
      const jt = SHAKE.targetJitter * t2 * (REDUCED ? SHAKE.reducedFactor : 1);
      this._look.x += (Math.random() - 0.5) * jt * 2;
      this._look.y += (Math.random() - 0.5) * jt * 2;
    }

    this.camera.setTarget(this._look);
  }

  /**
   * Legacy shake API — Engine's hooks call shake(intensity) with their own
   * weights (0.16 light hit … 0.65 boss roar). Mapped straight onto the
   * shared trauma pool so Engine hits and Feel events compose instead of
   * fighting: amplitude then rides trauma² in update().
   */
  shake(intensity) {
    if (!(intensity > 0)) return;
    this._trauma = Math.min(SHAKE.clamp, this._trauma + intensity);
  }
}
