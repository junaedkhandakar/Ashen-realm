import { describe, it, expect, beforeEach } from 'vitest';
import { InputManager } from '../core/InputManager.js';

/* The touch API is pure state — build an instance without the DOM
   listeners the constructor attaches, so the real methods run in Node. */
function makeInput() {
  const input = Object.create(InputManager.prototype);
  input.keys = new Set();
  input.mouseButtons = new Set();
  input.mouseDX = 0;
  input.mouseDY = 0;
  input.lockOnQueued = false;
  input.cycleQueued = 0;
  input.checkpointQueued = false;
  input.interactQueued = false;
  input.mountQueued = false;
  input.realignQueued = false;
  input.touchMode = false;
  input.touchMove = { x: 0, z: 0 };
  input.touchHeld = new Set();
  input._buffered = [];
  input._guardSince = -1;
  input._shiftDownAt = -1;
  input._shiftDodged = false;
  return input;
}

describe('touch input', () => {
  let input;
  beforeEach(() => { input = makeInput(); });

  it('moves with the analog stick and falls back to the keyboard when neutral', () => {
    input.setTouchMove(0.5, -1);
    expect(input.getAxes()).toEqual({ x: 0.5, z: -1 });

    input.setTouchMove(0, 0);
    input.keys.add('KeyW');
    expect(input.getAxes()).toEqual({ x: 0, z: 1 });
  });

  it('clamps out-of-range stick values and ignores non-finite input', () => {
    input.setTouchMove(9, -9);
    expect(input.getAxes()).toEqual({ x: 1, z: -1 });

    input.setTouchMove(NaN, Infinity);
    expect(input.getAxes()).toEqual({ x: 0, z: 0 });
  });

  it('buffers tap actions through the shared action queue', () => {
    input.pressTouchAction('light');
    input.pressTouchAction('dodge');
    expect(input.consumeBuffered()).toBe('light');
    expect(input.consumeBuffered()).toBe('dodge');
    expect(input.consumeBuffered()).toBeNull();
  });

  it('queues utility actions on their own consume-once flags', () => {
    input.pressTouchAction('lockOn');
    input.pressTouchAction('cycle');
    input.pressTouchAction('checkpoint');
    input.pressTouchAction('interact');
    input.pressTouchAction('mount');

    expect(input.consumeLockOn()).toBe(true);
    expect(input.consumeCycle()).toBe(1);
    expect(input.consumeCheckpoint()).toBe(true);
    expect(input.consumeInteract()).toBe(true);
    expect(input.consumeMount()).toBe(true);

    expect(input.consumeLockOn()).toBe(false);
    expect(input.consumeCycle()).toBe(0);
  });

  it('holds guard and heavy, and releases them again', () => {
    expect(input.isGuarding()).toBe(false);

    input.setTouchHold('guard', true);
    expect(input.isGuarding()).toBe(true);
    expect(input.guardSince()).toBeGreaterThanOrEqual(0);
    expect(input.isDown('KeyQ')).toBe(false);

    input.setTouchHold('heavy', true);
    expect(input.isDown('KeyQ')).toBe(true);

    input.setTouchHold('guard', false);
    input.setTouchHold('heavy', false);
    expect(input.isGuarding()).toBe(false);
    expect(input.guardSince()).toBe(-1);
    expect(input.isDown('KeyQ')).toBe(false);
  });

  it('accumulates camera look deltas and clamps a single jump', () => {
    input.addTouchLook(10, -5);
    expect(input.consumeMouseDelta()).toEqual({ x: 10, y: -5 });

    input.addTouchLook(5000, 0);
    expect(input.consumeMouseDelta().x).toBe(60);

    input.addTouchLook(NaN, 4);
    expect(input.consumeMouseDelta()).toEqual({ x: 0, y: 0 });
  });

  it('drops every held control when the input state is cleared', () => {
    input.setTouchMove(1, 1);
    input.setTouchHold('guard', true);
    input.setTouchHold('sprint', true);

    input.clearDeltas();

    expect(input.getAxes()).toEqual({ x: 0, z: 0 });
    expect(input.isGuarding()).toBe(false);
    expect(input.isDown('ShiftLeft')).toBe(false);
  });
});
