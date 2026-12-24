import { describe, it, expect, afterEach } from 'vitest';
import { isTouchDevice, isPortrait } from '../ui/MobileControls.jsx';

/* Both helpers read `window`, which does not exist under Vitest's default
   node environment — stub it per case and tear it down afterwards. */
function withWindow(stub, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = stub;
  try {
    fn();
  } finally {
    if (had) globalThis.window = prev;
    else delete globalThis.window;
  }
}

afterEach(() => {
  delete globalThis.window;
  delete globalThis.navigator;
});

describe('mobile device detection', () => {
  it('treats a coarse pointer as a touch device', () => {
    withWindow({ matchMedia: (q) => ({ matches: q === '(pointer: coarse)' }) }, () => {
      expect(isTouchDevice()).toBe(true);
    });
  });

  it('treats a reported touch point as a touch device', () => {
    globalThis.navigator = { maxTouchPoints: 5 };
    withWindow({ matchMedia: () => ({ matches: false }) }, () => {
      expect(isTouchDevice()).toBe(true);
    });
  });

  it('leaves a mouse-only desktop on the desktop layout', () => {
    globalThis.navigator = { maxTouchPoints: 0 };
    withWindow({ matchMedia: () => ({ matches: false }) }, () => {
      expect(isTouchDevice()).toBe(false);
    });
  });

  it('is false without a window at all', () => {
    expect(isTouchDevice()).toBe(false);
  });
});

describe('orientation detection', () => {
  it('reports portrait when the viewport is taller than wide', () => {
    withWindow({ innerWidth: 390, innerHeight: 844 }, () => {
      expect(isPortrait()).toBe(true);
    });
  });

  it('reports landscape when the viewport is wider than tall', () => {
    withWindow({ innerWidth: 844, innerHeight: 390 }, () => {
      expect(isPortrait()).toBe(false);
    });
  });

  it('treats a square viewport as landscape, so the game is never blocked by default', () => {
    withWindow({ innerWidth: 800, innerHeight: 800 }, () => {
      expect(isPortrait()).toBe(false);
    });
  });

  it('is false without a window at all', () => {
    expect(isPortrait()).toBe(false);
  });
});
