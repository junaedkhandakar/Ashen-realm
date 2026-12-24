/* ============================================================
   InputManager — keyboard + mouse + touch controls.
   Controls:
     • Space: Jump (Press attack in air for Plunging Attack)
     • Shift / C: Dodge Roll (with invulnerability frames). A TAP (< 140 ms) dodges; a HOLD sprints. C is always an instant dodge.
     • Left Click: Light Attack Combo (3-hit chain)
     • Right Click (Hold): Shield Block / Guard (85% deflection)
     • Right Click (Tap on impact): Shield Parry (Staggers attacker!)
     • Q / Middle Click: Heavy Attack / Slam — HOLD past the windup to charge (+75% damage)
     • E: Heal with Estus
     • Tab: Toggle Lock-on
     • Mouse Wheel: Cycle lock-on target (locked or not) — R recenters the camera behind you
     • F: Read an in-world pilgrim message
   • Y: Kindle a checkpoint bonfire (sets respawn)
     • W A S D: Move / Strafe
   ============================================================ */

/* Buffered-action time-to-live (ms): how long a pressed action stays queued
 * before the Player's poll may discard it. Attacks and dodges must feel
 * instant — a stale attack firing late reads as input lag — while utility
 * actions (heal / interact / jump) keep a forgiving grace window. */
const BUFFER_TTL = {
  light: 380,
  heavy: 480,
  art: 480,
  dodge: 300,
  heal: 900,
  interact: 900,
  jump: 420,
};

export class InputManager {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.mouseButtons = new Set();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.lastClientX = null;
    this.lastClientY = null;
    this.isDragging = false;
    this.locked = false;
    this.lockOnQueued = false;
    this.cycleQueued = 0; // mouse-wheel lock-on target cycling (+1 / -1)
    this.checkpointQueued = false;
    this.interactQueued = false;
    this.mountQueued = false;
    this.realignQueued = false;

    // ---- Touch state (driven by the on-screen MobileControls overlay) ----
    // The overlay calls these public methods directly so touch input feeds
    // the same buffer and hold-state paths as keyboard and mouse input.
    this.touchMove = { x: 0, z: 0 };
    this.touchHeld = new Set();
    // Mobile browsers synthesise mouse events after a touch. While the
    // on-screen pad is driving input those would fire phantom attacks and
    // camera jumps, so mouse handlers ignore events in touch mode.
    this.touchMode = false;

    // Buffered gameplay actions
    this._buffered = [];

    /* Feel-state timestamps (added for the combat-feel pass): the parry window
     * is anchored to when guard was PRESSED — not how long it has been held —
     * so a shield held for seconds can't parry on a random re-press, and Shift
     * needs a press timestamp to arbitrate tap (dodge) vs hold (sprint). */
    this._guardSince = -1;
    this._shiftDownAt = -1;
    this._shiftDodged = false;

    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onMouseMove = this._handleMouseMove.bind(this);
    this._onMouseDown = this._handleMouseDown.bind(this);
    this._onMouseUp = this._handleMouseUp.bind(this);
    this._onLockChange = this._handleLockChange.bind(this);
    this._onContextMenu = this._handleContextMenu.bind(this);
    this._onWheel = this._handleWheel.bind(this);

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mousemove', this._onMouseMove);
    window.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mouseup', this._onMouseUp);
    document.addEventListener('pointerlockchange', this._onLockChange);
    this.canvas.addEventListener('contextmenu', this._onContextMenu);
    window.addEventListener('contextmenu', this._onContextMenu);
    // Wheel only used for lock-on target cycling (never scrolls — the game canvas owns the page)
    window.addEventListener('wheel', this._onWheel, { passive: false });
  }

  _handleKeyDown(e) {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    this.keys.add(e.code);

    if (e.repeat) return;

    if (e.code === 'Space') {
      // Space is the universal Jump key
      this._buffer('jump');
      e.preventDefault();
    } else if (e.code === 'KeyC') {
      // C is always an instant dodge roll
      this._buffer('dodge');
      e.preventDefault();
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      // Shift arbitrates tap vs hold: a quick tap (< 140 ms) dodges, a hold
      // sprints. When the player has NO movement keys down there is no sprint
      // to cancel into — a press dodges instantly (stationary dodge stays
      // responsive), and the keyup tap check is suppressed for that press.
      if (this._shiftDownAt < 0) {
        this._shiftDownAt = performance.now();
        const a = this.getAxes();
        if (a.x === 0 && a.z === 0 && !this.keys.has('Space')) {
          this._buffer('dodge');
          this._shiftDodged = true;
        }
      }
      e.preventDefault();
    } else if (e.code === 'KeyR') {
      // R: realign the camera behind the player (consumed by CameraRig)
      this.realignQueued = true;
    } else if (e.code === 'KeyQ') {
      const shifted = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
      if (shifted) {
        this._shiftDodged = true; // don't fire a dodge on Shift release
        // A stationary Shift press already queued an instant dodge — that
        // same chord is the Weapon Art, so drop the pending dodge(s) or the
        // knight rolls before the art can start.
        this._buffered = this._buffered.filter((b) => b.type !== 'dodge');
        this._buffer('art');
      } else {
        this._buffer('heavy');
      }
      e.preventDefault();
    } else if (e.code === 'KeyE') {
      this._buffer('heal');
    } else if (e.code === 'Tab') {
      this.lockOnQueued = true;
      e.preventDefault();
    } else if (e.code === 'KeyY') {
      this.checkpointQueued = true;
    } else if (e.code === 'KeyF') {
      // Read an in-world pilgrim message (consume-once, like KeyY)
      this.interactQueued = true;
    } else if (e.code === 'KeyH') {
      // Summon / dismiss the horse (consume-once, Elden Ring style)
      this.mountQueued = true;
    }
  }

  _handleKeyUp(e) {
    if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && this._shiftDownAt >= 0) {
      // Tap-vs-hold arbitration: a Shift held < 140 ms was a tap → dodge now.
      // Skipped if the press already dodged instantly (no movement keys down).
      // Longer holds were sprints and simply end here.
      const held = performance.now() - this._shiftDownAt;
      if (held < 140 && !this._shiftDodged) this._buffer('dodge');
      this._shiftDownAt = -1;
      this._shiftDodged = false;
    }
    this.keys.delete(e.code);
  }

  _handleMouseMove(e) {
    if (this.touchMode) return;
    if (this.locked) {
      const mx = Math.max(-60, Math.min(60, e.movementX || 0));
      const my = Math.max(-60, Math.min(60, e.movementY || 0));
      this.mouseDX += mx;
      this.mouseDY += my;
    } else {
      // Seamless fallback: If pointer lock is unsupported or denied,
      // moving mouse across the canvas rotates camera directly!
      if (this.lastClientX !== null) {
        const dx = Math.max(-60, Math.min(60, e.clientX - this.lastClientX));
        const dy = Math.max(-60, Math.min(60, e.clientY - this.lastClientY));
        this.mouseDX += dx;
        this.mouseDY += dy;
      }
      this.lastClientX = e.clientX;
      this.lastClientY = e.clientY;
    }
  }

  _handleMouseDown(e) {
    if (this.touchMode) return;
    this.mouseButtons.add(e.button);
    this.isDragging = true;
    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;

    if (e.button === 0) {
      // Left Click: Light Attack
      this._buffer('light');
    } else if (e.button === 2) {
      // Right Click: Block / Guard (tap = parry). Guard state itself is polled
      // via isGuarding(); the press timestamp recorded there anchors the parry
      // window, so no guard_start/guard_end actions are buffered anymore.
    } else if (e.button === 1) {
      // Middle Click mirrors Q exactly: plain = heavy, Shift-chord = Weapon Art.
      const shifted = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
      if (shifted) {
        this._shiftDodged = true;
        this._buffered = this._buffered.filter((b) => b.type !== 'dodge');
        this._buffer('art');
      } else {
        this._buffer('heavy');
      }
      e.preventDefault();
    }
  }

  _handleMouseUp(e) {
    if (this.touchMode) return;
    this.mouseButtons.delete(e.button);
    if (this.mouseButtons.size === 0) {
      this.isDragging = false;
    }
    // Guard release needs no buffered action: isGuarding() flips false and the
    // Player drops the shield on its next poll (previously buffered guard_end).
  }

  _handleLockChange() {
    this.locked = document.pointerLockElement === this.canvas;
    if (this.locked) {
      this._buffered.length = 0;
      this.lockOnQueued = false;
    }
  }

  _handleContextMenu(e) {
    e.preventDefault();
  }

  _handleWheel(e) {
    // Mouse-wheel lock-on cycling — works WITH OR WITHOUT pointer lock
    // (the drag-fallback player needs target swap too). The queue is
    // clamped so idle scrolling on the title screen can't bank a burst
    // of swaps; clearDeltas() also wipes it on every mode change.
    this.cycleQueued = Math.max(-2, Math.min(2, this.cycleQueued + (e.deltaY > 0 ? 1 : -1)));
    // Swallow the scroll so the page never moves under the canvas.
    e.preventDefault();
  }

  _buffer(type) {
    // Dedupe: a mirror action arriving inside 80 ms of the same queued action
    // is the same intent (e.g. Space buffered both by keydown and a double
    // tap) — swallowing it keeps the queue honest so one press = one action.
    const now = performance.now();
    const last = this._buffered[this._buffered.length - 1];
    if (last && last.type === type && now - last.t < 80) return;
    this._buffered.push({ type, t: now });
    if (this._buffered.length > 5) this._buffered.shift();
  }

  /* ===================== TOUCH INPUT API ===================== */

  /** Switch the manager into touch mode (called when the pad mounts). */
  setTouchMode(on) {
    this.touchMode = Boolean(on);
  }

  /** Analog move stick. x/z are in [-1, 1]; z > 0 is forward. */
  setTouchMove(x, z) {
    this.touchMove.x = Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0;
    this.touchMove.z = Number.isFinite(z) ? Math.max(-1, Math.min(1, z)) : 0;
  }

  /** Camera look from a touch drag, in screen pixels. */
  addTouchLook(dx, dy) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    this.mouseDX += Math.max(-60, Math.min(60, dx));
    this.mouseDY += Math.max(-60, Math.min(60, dy));
  }

  /** Hold-style control. `name` is 'guard' | 'heavy' | 'sprint'. */
  setTouchHold(name, down) {
    const code = { guard: 'MouseRight', heavy: 'KeyQ', sprint: 'ShiftLeft' }[name];
    if (!code) return;
    if (down) this.touchHeld.add(code);
    else this.touchHeld.delete(code);
  }

  /** Tap-style action, routed through the same queues as the keyboard. */
  pressTouchAction(action) {
    if (action === 'lockOn') this.lockOnQueued = true;
    else if (action === 'cycle') this.cycleQueued = Math.max(-2, Math.min(2, this.cycleQueued + 1));
    else if (action === 'checkpoint') this.checkpointQueued = true;
    else if (action === 'interact') this.interactQueued = true;
    else if (action === 'mount') this.mountQueued = true;
    else if (action === 'realign') this.realignQueued = true;
    else this._buffer(action);
  }

  consumeBuffered() {
    const now = performance.now();
    // Per-type TTL: attacks/dodges fade fast (a 550 ms-old swing intent is a
    // lie the player never asked to tell), while interact/heal/jump keep a
    // longer grace window.
    while (this._buffered.length && now - this._buffered[0].t > (BUFFER_TTL[this._buffered[0].type] ?? 550)) {
      this._buffered.shift();
    }
    return this._buffered.length ? this._buffered.shift().type : null;
  }

  /** Look at the oldest live buffered action WITHOUT consuming it — lets the
   *  Player decide "my swing is still cooling down; hold this attack" instead
   *  of the buffer silently expiring under it. */
  peekBuffered() {
    const now = performance.now();
    while (this._buffered.length && now - this._buffered[0].t > (BUFFER_TTL[this._buffered[0].type] ?? 550)) {
      this._buffered.shift();
    }
    return this._buffered.length ? this._buffered[0].type : null;
  }

  consumeLockOn() {
    const q = this.lockOnQueued;
    this.lockOnQueued = false;
    return q;
  }

  /** Returns lock-on cycle direction (+1 / -1) accumulated this frame, else 0. */
  consumeCycle() {
    const q = this.cycleQueued;
    this.cycleQueued = 0;
    return q;
  }

  consumeCheckpoint() {
    const q = this.checkpointQueued;
    this.checkpointQueued = false;
    return q;
  }

  consumeInteract() {
    const q = this.interactQueued;
    this.interactQueued = false;
    return q;
  }

  consumeMount() {
    const q = this.mountQueued;
    this.mountQueued = false;
    return q;
  }

  isGuarding() {
    const down = this.mouseButtons.has(2) || this.keys.has('KeyG') || this.touchHeld.has('MouseRight');
    // Edge-detect the press: record WHEN guard went down so the Player can
    // anchor its parry window to the press (not to shield uptime).
    if (down && this._guardSince < 0) this._guardSince = performance.now();
    if (!down && this._guardSince >= 0) this._guardSince = -1;
    return down;
  }

  /** World time (performance.now()) guard was last pressed, else -1. The
   *  Player measures parryWindow from this — a long-held shield cannot parry
   *  "again" without a fresh press. */
  guardSince() {
    return this._guardSince;
  }

  /** Camera-realign request (R key): consume-once, like lock-on. */
  consumeRealign() {
    const q = this.realignQueued;
    this.realignQueued = false;
    return q;
  }

  isDown(code) {
    return this.keys.has(code) || this.touchHeld.has(code);
  }

  getAxes() {
    let x = 0;
    let z = 0;
    if (this.isDown('KeyW') || this.isDown('ArrowUp')) z += 1;
    if (this.isDown('KeyS') || this.isDown('ArrowDown')) z -= 1;
    if (this.isDown('KeyD') || this.isDown('ArrowRight')) x += 1;
    if (this.isDown('KeyA') || this.isDown('ArrowLeft')) x -= 1;
    // A deflected touch stick wins; a neutral one falls through to the keys.
    if (this.touchMove.x !== 0 || this.touchMove.z !== 0) {
      return { x: this.touchMove.x, z: this.touchMove.z };
    }
    return { x, z };
  }

  consumeMouseDelta() {
    const d = { x: this.mouseDX, y: this.mouseDY };
    this.mouseDX = 0;
    this.mouseDY = 0;
    return d;
  }

  clearDeltas() {
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.lastClientX = null;
    this.lastClientY = null;
    this.isDragging = false;
    this.cycleQueued = 0;
    this.realignQueued = false;
    // Mode changes invalidate hold-state arbitration (a Shift held across a
    // pause must not fire a dodge on resume) and re-anchor guard presses.
    this._shiftDownAt = -1;
    this._shiftDodged = false;
    this._guardSince = -1;
    this.touchMove.x = 0;
    this.touchMove.z = 0;
    this.touchHeld.clear();
  }

  requestPointerLock() {
    if (!this.locked && this.canvas?.requestPointerLock) {
      try {
        const p = this.canvas.requestPointerLock();
        if (p && typeof p.catch === 'function') {
          p.catch(() => {});
        }
      } catch (err) {}
    }
  }

  releasePointerLock() {
    if (this.locked && document.exitPointerLock) {
      try {
        document.exitPointerLock();
      } catch (err) {}
    }
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('mousedown', this._onMouseDown);
    window.removeEventListener('mouseup', this._onMouseUp);
    document.removeEventListener('pointerlockchange', this._onLockChange);
    this.canvas.removeEventListener('contextmenu', this._onContextMenu);
    window.removeEventListener('contextmenu', this._onContextMenu);
    window.removeEventListener('wheel', this._onWheel);
    this.releasePointerLock();
  }
}
