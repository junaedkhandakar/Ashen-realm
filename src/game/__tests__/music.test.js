/* ============================================================
   music.test.js — scheduler smoke tests for the adaptive score.

   The score is pure Web Audio, so it is exercised against a minimal
   fake AudioContext: these assert the observable behaviour (it builds
   its layer graph, emits events on the grid, silences on pause/stop,
   survives a suspended context, stings without throwing) rather than
   any particular waveform — nobody can hear a unit test.
   ============================================================ */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AdaptiveMusic } from '../audio/music.js';
import { AUDIO } from '../audio/tuning.js';

/* ---- Minimal Web Audio stub ----
   Records what was scheduled so the tests can assert on it. */
function makeParam(v = 0) {
  return {
    value: v,
    setValueAtTime(x) { this.value = x; return this; },
    linearRampToValueAtTime(x) { this.value = x; return this; },
    exponentialRampToValueAtTime(x) { this.value = x; return this; },
    setTargetAtTime(x) { this.value = x; return this; },
    cancelScheduledValues() { return this; },
  };
}

function makeCtx() {
  let t = 0;
  const log = { oscillators: [], filters: [], sources: [], started: 0 };
  const node = (extra = {}) => ({
    connect() { return this; },
    disconnect() {},
    ...extra,
  });
  return {
    log,
    state: 'running',
    get currentTime() { return t; },
    advance(dt) { t += dt; },
    createGain: () => node({ gain: makeParam(1) }),
    createOscillator: () => {
      const o = node({ type: 'sine', frequency: makeParam(440), detune: makeParam(0) });
      log.oscillators.push(o);
      return Object.assign(o, {
        start() { log.started += 1; },
        stop() {},
      });
    },
    createBiquadFilter: () => {
      const f = node({ type: 'lowpass', frequency: makeParam(1000), Q: makeParam(1) });
      log.filters.push(f);
      return f;
    },
    createBufferSource: () => {
      const s = node({ buffer: null, playbackRate: makeParam(1), loop: false });
      log.sources.push(s);
      return Object.assign(s, { start() {}, stop() {} });
    },
    createBuffer: (ch, len, sr) => ({ getChannelData: () => new Float32Array(len), sampleRate: sr }),
    createStereoPanner: () => node({ pan: makeParam(0) }),
  };
}

const cache = { get: () => ({}) };

describe('AdaptiveMusic', () => {
  let ctx;
  let music;

  beforeEach(() => {
    vi.useFakeTimers();
    ctx = makeCtx();
    music = new AdaptiveMusic(ctx, ctx.createGain(), cache);
  });

  afterEach(() => {
    music.dispose();
    vi.useRealTimers();
  });

  /** Run the scheduler for `seconds` of context time. */
  const run = (seconds) => {
    const stepMs = AUDIO.music.tickMs;
    for (let ms = 0; ms < seconds * 1000; ms += stepMs) {
      vi.advanceTimersByTime(stepMs);
      ctx.advance(stepMs / 1000);
    }
  };

  it('builds its layer graph and starts scheduling on start()', () => {
    music.start();
    run(1);
    // drone oscillators are built eagerly; the first chord lands on step 0
    expect(ctx.log.oscillators.length).toBeGreaterThan(0);
    expect(ctx.log.started).toBeGreaterThan(0);
  });

  it('emits a chord every chordEvery steps, not more often', () => {
    music.start();
    const before = ctx.log.oscillators.length;
    run(1);
    const firstChord = ctx.log.oscillators.length - before;

    // Advance to just before the second chord boundary: nothing new should
    // have been scheduled beyond the first chord's own notes.
    const chordSecs = (AUDIO.music.chordEvery * 60) / AUDIO.music.bpm / 4;
    run(chordSecs - 1.2);
    const midChord = ctx.log.oscillators.length - before;
    expect(midChord).toBe(firstChord);

    // Crossing the boundary schedules the next chord (and its overlap tail).
    run(2);
    expect(ctx.log.oscillators.length - before).toBeGreaterThan(firstChord);
  });

  it('adds drums only once intensity passes the combat thresholds', () => {
    music.start();
    music.setIntensity(0);
    run(4);
    const calm = ctx.log.sources.length; // noise bursts = drums + shaker
    expect(calm).toBe(0);

    music.setIntensity(0.9);
    run(4);
    expect(ctx.log.sources.length).toBeGreaterThan(0);
  });

  it('plays a boss ostinato only while boss mode is on', () => {
    music.start();
    run(2);
    const calm = ctx.log.oscillators.length;

    music.setBoss(true);
    run(2);
    expect(ctx.log.oscillators.length).toBeGreaterThan(calm);
  });

  it('schedules nothing while the context is suspended', () => {
    music.start();
    run(0.5);
    const before = ctx.log.oscillators.length + ctx.log.sources.length;
    ctx.state = 'suspended';
    run(3);
    expect(ctx.log.oscillators.length + ctx.log.sources.length).toBe(before);
  });

  it('fades every layer out while paused and does not tear the graph down', () => {
    music.start();
    run(0.5);
    const layers = music._layers;
    expect(layers).toBeTruthy();

    music.setPaused(true);
    expect(layers.drone.gain.value).toBeCloseTo(0.0001, 4);
    expect(layers.pad.gain.value).toBeCloseTo(0.0001, 4);

    music.setPaused(false);
    expect(layers.drone.gain.value).toBeGreaterThan(0.0001);
    expect(music._layers).toBe(layers); // resumed, not rebuilt
  });

  it('stops scheduling and tears the graph down after stop()', () => {
    music.start();
    run(0.5);
    music.stop();
    const after = ctx.log.oscillators.length;
    run(3);
    expect(ctx.log.oscillators.length).toBe(after); // no new events while stopped

    vi.advanceTimersByTime(2000); // let the fade-out teardown fire
    expect(music._layers).toBeNull();
  });

  it('fires the phase-2 sting without throwing, and no-ops once stopped', () => {
    music.start();
    run(0.5);
    expect(() => music.sting('phase2')).not.toThrow();
    expect(music.sting('phase2')).toBeGreaterThan(0);
    expect(() => music.sting('tension')).not.toThrow();

    music.stop();
    expect(music.sting('phase2')).toBe(0);
  });

  it('is inert after dispose()', () => {
    music.start();
    run(0.5);
    music.dispose();
    expect(() => music.start()).not.toThrow();
    expect(() => music.setIntensity(1)).not.toThrow();
    expect(music.sting('phase2')).toBe(0);
  });
});
