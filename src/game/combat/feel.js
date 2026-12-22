/* ============================================================
   Feel — combat-feel bus: trauma (screen shake), FOV kick and the
   per-frame player flags the camera needs but the Engine call
   signature does not carry.

   Why a bus: hit feedback belongs to combat, but the camera lives
   in systems/CameraRig and Engine.js (rAF loop + hit-stop) is owned
   by another agent. Player/CombatSystem push one-shot events here;
   CameraRig drains them on its own update and folds them into its
   trauma/FOV state. Zero Engine hooks required.

   Flow:  Player ──impact()──▶ pending ──consume()──▶ CameraRig
          Player ──flags────▶ flags   (read live each camera frame)
   ============================================================ */

/* ---- Screen-shake tuning (trauma² amplitude: small taps stay
      subtle, parries/knockdowns read as real impacts) ---- */
export const SHAKE = {
  decay: 6.2,        // trauma bleed-off rate (1/s)
  amp: 0.5,          // metres of travel at trauma = 1
  dirBoost: 0.6,     // share of the amplitude pushed along the hit direction
  targetJitter: 0.28,// look-target jitter (reads as angular kick)
  clamp: 0.85,       // hard cap so stacked events never nauseate
  reducedFactor: 0.35, // prefers-reduced-motion scale (matches atmosphere)
};

/* ---- FOV kick tuning (radians on top of the base 58°) ---- */
export const FOV = {
  sprintKick: 0.055,   // ~3.2° stretch while sprinting
  maxImpulse: 0.10,    // cap on accumulated impact punch
  impulseDecay: 7.5,   // impact kick bleed-off (1/s)
  lerp: 12,            // how fast the lens eases to its goal (1/s)
  reducedFactor: 0.45, // gentler under prefers-reduced-motion
};

/** Shortest signed angle from `a` to `b`, in radians (-π..π). */
export function angleDelta(a, b) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export const Feel = {
  /* Pending one-shot events — drained by CameraRig each camera frame. */
  _trauma: 0,
  _dirX: 0,
  _dirZ: 0,
  _fov: 0,

  /* Live player flags — written by Player.update, read by CameraRig
     (sprint FOV, realign target yaw, guard framing). */
  flags: {
    sprint: false,
    speed: 0,
    guarding: false,
    grounded: true,
    facing: 0,
  },

  /**
   * Bank a combat-feel event. Everything is optional; trauma and fov
   * accumulate (capped), direction is last-writer-wins so a later
   * directionless tap does not re-aim an in-flight directional jolt
   * more than its own weight.
   */
  impact({ trauma = 0, dirX = 0, dirZ = 0, fov = 0 } = {}) {
    if (trauma > 0) {
      this._trauma = Math.min(SHAKE.clamp, this._trauma + trauma);
      const l = Math.hypot(dirX, dirZ);
      this._dirX = l > 1e-4 ? dirX / l : 0;
      this._dirZ = l > 1e-4 ? dirZ / l : 0;
    }
    if (fov > 0) this._fov = Math.min(FOV.maxImpulse * 2, this._fov + fov);
  },

  /** Drain the pending events (CameraRig calls this once per frame). */
  consume() {
    const ev = { trauma: this._trauma, dirX: this._dirX, dirZ: this._dirZ, fov: this._fov };
    this._trauma = 0;
    this._dirX = 0;
    this._dirZ = 0;
    this._fov = 0;
    return ev;
  },

  /** Drop anything banked while the camera was not running (reset/pause). */
  reset() {
    this.consume();
  },
};
