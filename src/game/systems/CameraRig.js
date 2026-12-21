/* ============================================================
   CameraRig — third-person over-the-shoulder action camera.
   Responsive mouse control (Pointer Lock + drag fallback).
   Smooth damping, pitch clamping, collision pull-in.
   Seamless soft-lock: locking a target NEVER moves the camera.
   ============================================================ */

import { Ray, Vector3 } from '@babylonjs/core';
import { CONFIG } from '../config.js';
import { terrainHeight } from './terrain.js';

export class CameraRig {
  constructor(camera, input, obstacles) {
    this.camera = camera;
    this.input = input;
    this.obstacles = obstacles;

    this.yaw = 0;
    this.pitch = 0.28;
    this._shake = 0;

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
    const cp = Math.cos(this.pitch);
    const d = cfg.camDistance;
    this.camera.position.set(
      this._target.x + Math.sin(this.yaw) * cp * d,
      this._target.y + Math.sin(this.pitch) * d,
      this._target.z + Math.cos(this.yaw) * cp * d
    );
    this.camera.setTarget(this._target);
  }

  update(dt, targetPos, settings, lockTarget = null, eyeOffset = 0, distOffset = 0) {
    const cfg = CONFIG.player;

    /* ---- Mouse input ---- */
    const d = this.input.consumeMouseDelta();
    const sens = cfg.camSensitivity * (settings?.sensitivity || 1.0);

    // SOFT LOCK — the camera NEVER moves because of a lock (seamless
    // souls-style soft lock): no yaw pull toward the target, no blended
    // look target, no distance change. This rig stays 100% mouse-driven
    // whether or not a target is locked; the lock only feeds the reticle
    // and the player's soft-strafe / attack homing (Engine.lockTarget →
    // Player.update). `lockTarget` is kept for call-signature parity.
    void lockTarget;

    // Camera forward is (-sin yaw, -cos yaw); d( forward )/d(yaw) points at
    // camera-right, so mouse-right must RAISE yaw. The Three.js port kept
    // `yaw -=`, which mirrored horizontal look (mouse right → view left).
    this.yaw += d.x * sens;
    this.pitch += d.y * sens * (settings?.invertY ? -1 : 1);
    this.pitch = Math.max(cfg.camPitchMin, Math.min(cfg.camPitchMax, this.pitch));

    // Action RPG slight right-shoulder offset
    const shoulderX = Math.cos(this.yaw) * 0.35;
    const shoulderZ = -Math.sin(this.yaw) * 0.35;
    this._target.set(targetPos.x + shoulderX, targetPos.y + cfg.eyeHeight + eyeOffset, targetPos.z + shoulderZ);

    /* ---- Desired position on the orbit sphere ---- */
    const dist = Math.max(2, cfg.camDistance + distOffset);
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

    let goal = this._desired;
    if (hit && hit.hit) {
      const cd = Math.max(hit.distance - 0.3, 0.6);
      goal = this._dir.scale(cd).add(this._target);
    }

    /* ---- Smooth follow + look ---- */
    const k = 1 - Math.exp(-15 * dt);
    Vector3.LerpToRef(this.camera.position, goal, k, this.camera.position);
    // Terrain clearance — with real relief the orbit can otherwise sink
    // into a hillside between the collision ray and the final position.
    const gy = terrainHeight(this.camera.position.x, this.camera.position.z);
    if (this.camera.position.y < gy + 1.0) this.camera.position.y = gy + 1.0;
    this.camera.setTarget(this._target);

    /* ---- Impact shake ---- */
    if (this._shake > 0.001) {
      this._shake *= Math.exp(-7.0 * dt);
      const s = this._shake * 0.35;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s;
      this.camera.position.z += (Math.random() - 0.5) * s;
    }
  }

  shake(intensity) {
    this._shake = Math.min(this._shake + intensity, 0.7);
  }
}
