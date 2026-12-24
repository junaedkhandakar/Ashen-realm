/* ============================================================
   adaptiveQuality — frame-rate governor.

   A pure state machine (no Babylon, no DOM, no timers) that watches
   frame times and decides two things:

     1. the render scale to apply on top of the tier's resolution cap
        (hardware scaling level = 1 / (cap · renderScale)), and
     2. when the scale has bottomed out and the frame rate is STILL
        under target, to step the effective quality tier down one notch.

   It is deliberately free of side effects: the caller feeds it a frame
   delta and applies whatever the returned decision says. That keeps it
   unit-testable headlessly (see __tests__/graphics.test.js) and makes
   it impossible for the governor to reach into the renderer behind the
   engine's back.

   Design rules (from the approved plan):
     • Samples are only taken while the game is actually simulating —
       paused menus, hit-stop and loading frames are dropped by the
       caller (`sample: false`), because a 60 Hz menu over a frozen sim
       is not a measurement of GPU load.
     • No automatic change during the warm-up window: the first seconds
       after a tier change are shader compiles and texture uploads, and
       reacting to them would cascade the tier straight to 'low'.
     • Scale only ever steps DOWN within a tier; stepping back up needs
       a sustained surplus and a full re-warm, so it cannot oscillate.
     • Tier step-down is one-way for the session unless the player picks
       a tier by hand (the engine disables the governor when they do).
   ============================================================ */

/** Tiers the governor may fall through, cheapest last. */
export const QUALITY_ORDER = ['ultra', 'high', 'medium', 'low'];

/** One notch below `quality`, or null when it is already the floor. */
export function lowerTier(quality) {
  const i = QUALITY_ORDER.indexOf(quality);
  if (i < 0 || i >= QUALITY_ORDER.length - 1) return null;
  return QUALITY_ORDER[i + 1];
}

const DEFAULTS = {
  targetFps: 50,
  minRenderScale: 0.7,
  maxRenderScale: 1.0,
  windowSeconds: 2,
  stepDownSeconds: 5,
  warmupSeconds: 8,
  /* A render-scale move only resizes the backbuffer — no shader compiles —
     so it needs a short settle window (one measurement window), not the
     full warm-up. Without this the governor spent ~8 s per 12% scale step
     and took over half a minute to reach the floor of its band. */
  scaleSettleSeconds: 2,
  /* Relative FPS change that counts as "sustainable" — inside this dead
     band the governor leaves the scale alone, which is what stops it
     hunting between two values on a noisy frame-time signal. */
  hysteresis: 0.08,
  /* Multiplicative step per adjustment. 12% render scale ≈ 22% of the
     pixels, enough to move the needle without a visible resolution pop. */
  scaleStep: 0.88,
  /* Scale is only restored when the surplus over target is this large. */
  recoverMargin: 0.25,
  /* A single hitch (GC, shader compile, tab switch) must not poison the
     average — frames longer than this are ignored outright. */
  maxFrameSeconds: 0.25,
};

export class AdaptiveQuality {
  /**
   * @param {object} [opts] overrides for CONFIG.render.adaptive plus the
   *   internal tuning constants above.
   */
  constructor(opts = {}) {
    const cfg = { ...DEFAULTS, ...opts };
    this.cfg = cfg;
    this.enabled = true;
    this.tier = opts.tier ?? 'high';

    this.renderScale = cfg.maxRenderScale;
    this._acc = 0;         // seconds accumulated in the current window
    this._frames = 0;      // frames accumulated in the current window
    this._fps = 0;         // last completed window's average FPS
    this._warmT = 0;       // seconds since the last TIER change (shaders)
    this._settleT = 0;     // seconds since the last resolution change
    this._slowT = 0;       // seconds spent slow while scale is bottomed out
    this._surplusT = 0;    // seconds spent comfortably above target
  }

  /** Average FPS of the last completed window (0 before the first one). */
  get fps() { return this._fps; }

  /** Hardware scaling level for a tier pixel-ratio cap at the current scale.
   *  Inverse of the device pixel ratio Babylon should render at. */
  hardwareScaling(cap = 1) {
    return 1 / Math.max(0.1, cap * this.renderScale);
  }

  /** Forget the in-flight window and re-arm the warm-up. Called whenever
   *  something outside the governor changed the cost of a frame (a tier
   *  switch, a resolution change, returning from a menu). */
  reset(warmup = true) {
    this._acc = 0;
    this._frames = 0;
    this._warmT = warmup ? 0 : this.cfg.warmupSeconds;
    this._settleT = warmup ? 0 : this.cfg.scaleSettleSeconds;
    this._slowT = 0;
    this._surplusT = 0;
  }

  /** The player picked a tier by hand: the governor stops second-guessing
   *  them but keeps reporting FPS. */
  disable() {
    this.enabled = false;
    this.renderScale = this.cfg.maxRenderScale;
    this.reset(false);
  }

  /**
   * Feed one frame.
   * @param {number} dt seconds since the previous frame
   * @param {boolean} [sample=true] false for frames that do not represent
   *   gameplay rendering (paused, hit-stop, loading) — they are ignored.
   * @returns {null | { renderScale: number, tierChanged: boolean,
   *   tier: string, reason: string }}
   *   null when nothing changed; otherwise the decision to apply.
   */
  update(dt, sample = true) {
    if (!Number.isFinite(dt) || dt <= 0) return null;
    // Wall-clock always advances (so warm-up and step-down timers run
    // during hit-stop too), but only valid frames feed the FPS average.
    this._warmT += dt;
    this._settleT += dt;
    if (!sample || dt > this.cfg.maxFrameSeconds) return null;

    this._acc += dt;
    this._frames += 1;
    if (this._acc < this.cfg.windowSeconds) return null;

    const fps = this._frames / this._acc;
    const span = this._acc;
    this._fps = fps;
    this._acc = 0;
    this._frames = 0;

    if (!this.enabled) return null;
    const cfg = this.cfg;
    if (this._warmT < cfg.warmupSeconds) return null;
    // Full warm-up after a TIER change (shader compiles), a short settle
    // after a resolution change.
    if (this._settleT < cfg.scaleSettleSeconds) return null;

    const target = cfg.targetFps;
    const atFloor = this.renderScale <= cfg.minRenderScale + 1e-4;
    const under = fps < target * (1 - cfg.hysteresis);
    const over = fps > target * (1 + cfg.recoverMargin);

    this._slowT = under && atFloor ? this._slowT + span : 0;
    this._surplusT = over ? this._surplusT + span : 0;

    /* ---- Step 2: scale is already as low as it goes and we are still
       missing the target — drop a tier. ---- */
    if (this._slowT >= cfg.stepDownSeconds) {
      const next = lowerTier(this.tier);
      this._slowT = 0;
      if (!next) return null;         // already on 'low' — nothing left to cut
      this.tier = next;
      // A new tier removes passes, so give the scale its headroom back.
      this.renderScale = cfg.maxRenderScale;
      this.reset(true);
      return { renderScale: this.renderScale, tierChanged: true, tier: next, reason: 'slow' };
    }

    /* ---- Step 1: move the render scale inside its band. ---- */
    if (under && !atFloor) {
      this.renderScale = Math.max(cfg.minRenderScale, this.renderScale * cfg.scaleStep);
      this._settleT = 0;              // resolution changed → re-measure
      this._surplusT = 0;
      return { renderScale: this.renderScale, tierChanged: false, tier: this.tier, reason: 'slow' };
    }
    if (over && this.renderScale < cfg.maxRenderScale - 1e-4
        && this._surplusT >= cfg.stepDownSeconds) {
      this.renderScale = Math.min(cfg.maxRenderScale, this.renderScale / cfg.scaleStep);
      this._settleT = 0;
      this._surplusT = 0;
      return { renderScale: this.renderScale, tierChanged: false, tier: this.tier, reason: 'fast' };
    }
    return null;
  }
}

/**
 * Decide whether a settings patch touches the render stack.
 * Pure helper so Engine.updateSettings can skip the (expensive) graphics
 * rebuild for volume / sensitivity / invertY changes — the audit found
 * every slider tick was tearing down and rebuilding the post pipeline.
 *
 * @param {object} current settings before the patch
 * @param {object} patch   the incoming settings (full or partial)
 * @returns {boolean} true when quality or the auto-graphics switch changed
 */
export function graphicsSettingsChanged(current, patch) {
  if (!patch) return false;
  const keys = ['quality', 'autoGraphics'];
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (patch[k] !== undefined && patch[k] !== current[k]) return true;
  }
  return false;
}
