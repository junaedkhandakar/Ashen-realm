/* ============================================================
   MobileControls — on-screen touch controls for phones/tablets.

   Layout (landscape ONLY — portrait shows the RotateDevice blocker):
     • Left thumb  — analog move stick (drag anywhere in the pad)
     • Right thumb — drag the open right side to look; buttons sit
       on top of that area and swallow their own touches
     • Top-right   — pause, plus the small utility row (lock-on,
       interact, mount, heal, weapon art)

   The overlay never synthesises DOM events. It calls InputManager's
   touch API directly, so every press feeds the same buffer/hold
   paths the keyboard uses and gameplay logic stays untouched.

   All surfaces use Pointer Events with per-pointer tracking, so the
   stick, the camera drag and a held guard work simultaneously.
   ============================================================ */

import React, { useCallback, useEffect, useRef, useState } from 'react';

const STICK_RADIUS = 56; // px of travel from centre to full deflection
const LOOK_SENSITIVITY = 1.6; // screen px → camera delta multiplier

/* Hold controls: pressing also buffers the action so a tap fires once. */
const HOLD_BUTTONS = [
  { id: 'guard', label: 'GUARD', hold: 'guard', action: null },
  { id: 'heavy', label: 'HEAVY', hold: 'heavy', action: 'heavy' },
];

/* Tap controls: buffer one action on press. */
const TAP_BUTTONS = [
  { id: 'attack', label: 'ATTACK', action: 'light', primary: true },
  { id: 'dodge', label: 'ROLL', action: 'dodge' },
  { id: 'jump', label: 'JUMP', action: 'jump' },
  { id: 'sprint', label: 'SPRINT', hold: 'sprint' },
  { id: 'heal', label: 'HEAL', action: 'heal' },
  { id: 'art', label: 'ART', action: 'art' },
];

const UTILITY_BUTTONS = [
  { id: 'lock', label: 'LOCK', action: 'lockOn' },
  { id: 'interact', label: 'USE', action: 'interact' },
  { id: 'kindle', label: 'KINDLE', action: 'checkpoint' },
  { id: 'mount', label: 'HORSE', action: 'mount' },
];

export function isTouchDevice() {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(pointer: coarse)')?.matches
    || 'ontouchstart' in window
    || navigator.maxTouchPoints > 0,
  );
}

/* The game is designed for a wide frame: stick on the left, camera drag
   and the action arc on the right. In portrait those zones overlap, so
   the blocker asks for a rotation instead of shipping a second layout. */
export function isPortrait() {
  if (typeof window === 'undefined') return false;
  return window.innerHeight > window.innerWidth;
}

/** Tracks orientation changes and reports the current state. */
export function usePortrait() {
  const [portrait, setPortrait] = useState(isPortrait);
  useEffect(() => {
    const mq = window.matchMedia?.('(orientation: portrait)');
    const sync = () => setPortrait(isPortrait());
    mq?.addEventListener?.('change', sync);
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    return () => {
      mq?.removeEventListener?.('change', sync);
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
    };
  }, []);
  return portrait;
}

/* Full-screen cover shown while a touch device is held upright. It sits
   above everything (game canvas, HUD, touch pad) so no input reaches the
   simulation underneath — rotating is the only way forward. */
export function RotateDevice() {
  return (
    <div className="ash-rotate" role="alertdialog" aria-labelledby="ash-rotate-title" aria-live="polite">
      <div className="ash-rotate-card">
        <div className="ash-rotate-icon" aria-hidden="true">
          <span className="ash-rotate-phone" />
        </div>
        <h2 id="ash-rotate-title" className="ash-rotate-title">ROTATE YOUR DEVICE</h2>
        <p className="ash-rotate-text">
          Ashen Realm is played in landscape. Turn your device sideways to
          continue.
        </p>
      </div>
    </div>
  );
}

function TouchButton({ button, input, className = '' }) {
  const press = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (button.hold) input.setTouchHold(button.hold, true);
    if (button.action) input.pressTouchAction(button.action);
    e.currentTarget.classList.add('ash-touch-active');
  }, [button, input]);

  const release = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    if (button.hold) input.setTouchHold(button.hold, false);
    e.currentTarget.classList.remove('ash-touch-active');
  }, [button, input]);

  return (
    <button
      type="button"
      className={`ash-touch-btn ${button.primary ? 'ash-touch-btn-primary' : ''} ${className}`}
      onPointerDown={press}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onContextMenu={(e) => e.preventDefault()}
      aria-label={button.label}
    >
      {button.label}
    </button>
  );
}

export function MobileControls({ input, onPause }) {
  const stickRef = useRef(null);
  const knobRef = useRef(null);
  const stickPointer = useRef(null);
  const lookPointer = useRef(null);
  const lookLast = useRef({ x: 0, y: 0 });
  const [stickActive, setStickActive] = useState(false);

  /* While the pad is mounted, synthesised mouse events are ignored so a
     tap can never fire a phantom desktop attack or camera jump. */
  useEffect(() => {
    input.setTouchMode?.(true);
    return () => input.setTouchMode?.(false);
  }, [input]);

  /* Releasing a pointer outside the window must never leave the knight
     running or guarding — reset every hold on blur/visibility change. */
  useEffect(() => {
    const releaseAll = () => {
      input.setTouchMove(0, 0);
      input.setTouchHold('guard', false);
      input.setTouchHold('heavy', false);
      input.setTouchHold('sprint', false);
      stickPointer.current = null;
      lookPointer.current = null;
      setStickActive(false);
    };
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', releaseAll);
    return () => {
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', releaseAll);
      releaseAll();
    };
  }, [input]);

  const moveKnob = useCallback((clientX, clientY) => {
    const rect = stickRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = clientX - cx;
    let dy = clientY - cy;
    const len = Math.hypot(dx, dy);
    if (len > STICK_RADIUS) {
      dx = (dx / len) * STICK_RADIUS;
      dy = (dy / len) * STICK_RADIUS;
    }
    if (knobRef.current) {
      knobRef.current.style.transform = `translate(${dx}px, ${dy}px)`;
    }
    // Screen-up is forward; a small dead zone stops stick drift.
    const nx = dx / STICK_RADIUS;
    const nz = -dy / STICK_RADIUS;
    const dead = Math.hypot(nx, nz) < 0.12;
    input.setTouchMove(dead ? 0 : nx, dead ? 0 : nz);
  }, [input]);

  const onStickDown = useCallback((e) => {
    e.preventDefault();
    stickPointer.current = e.pointerId;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setStickActive(true);
    moveKnob(e.clientX, e.clientY);
  }, [moveKnob]);

  const onStickMove = useCallback((e) => {
    if (stickPointer.current !== e.pointerId) return;
    e.preventDefault();
    moveKnob(e.clientX, e.clientY);
  }, [moveKnob]);

  const onStickUp = useCallback((e) => {
    if (stickPointer.current !== e.pointerId) return;
    stickPointer.current = null;
    setStickActive(false);
    input.setTouchMove(0, 0);
    if (knobRef.current) knobRef.current.style.transform = 'translate(0px, 0px)';
  }, [input]);

  const onLookDown = useCallback((e) => {
    if (lookPointer.current !== null) return;
    e.preventDefault();
    lookPointer.current = e.pointerId;
    lookLast.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }, []);

  const onLookMove = useCallback((e) => {
    if (lookPointer.current !== e.pointerId) return;
    e.preventDefault();
    const dx = (e.clientX - lookLast.current.x) * LOOK_SENSITIVITY;
    const dy = (e.clientY - lookLast.current.y) * LOOK_SENSITIVITY;
    lookLast.current = { x: e.clientX, y: e.clientY };
    input.addTouchLook(dx, dy);
  }, [input]);

  const onLookUp = useCallback((e) => {
    if (lookPointer.current !== e.pointerId) return;
    lookPointer.current = null;
  }, []);

  if (!input) return null;

  return (
    <div className="ash-touch" data-testid="mobile-controls">
      {/* Camera drag surface: everything on the right that is not a button */}
      <div
        className="ash-touch-look"
        onPointerDown={onLookDown}
        onPointerMove={onLookMove}
        onPointerUp={onLookUp}
        onPointerCancel={onLookUp}
        onLostPointerCapture={onLookUp}
        onContextMenu={(e) => e.preventDefault()}
        aria-hidden="true"
      />

      <div
        ref={stickRef}
        className={`ash-touch-stick ${stickActive ? 'ash-touch-stick-active' : ''}`}
        onPointerDown={onStickDown}
        onPointerMove={onStickMove}
        onPointerUp={onStickUp}
        onPointerCancel={onStickUp}
        onLostPointerCapture={onStickUp}
        onContextMenu={(e) => e.preventDefault()}
        aria-label="Move"
      >
        <span ref={knobRef} className="ash-touch-knob" aria-hidden="true" />
      </div>

      <div className="ash-touch-utility">
        {UTILITY_BUTTONS.map((b) => (
          <TouchButton key={b.id} button={b} input={input} className="ash-touch-btn-small" />
        ))}
        <button
          type="button"
          className="ash-touch-btn ash-touch-btn-small"
          onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); onPause?.(); }}
          onContextMenu={(e) => e.preventDefault()}
          aria-label="Pause"
        >
          PAUSE
        </button>
      </div>

      <div className="ash-touch-actions">
        {HOLD_BUTTONS.map((b) => (
          <TouchButton key={b.id} button={b} input={input} className={`ash-touch-btn-${b.id}`} />
        ))}
        {TAP_BUTTONS.map((b) => (
          <TouchButton key={b.id} button={b} input={input} className={`ash-touch-btn-${b.id}`} />
        ))}
      </div>
    </div>
  );
}

export default MobileControls;
