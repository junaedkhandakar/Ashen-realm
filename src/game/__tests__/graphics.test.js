import { describe, it, expect } from 'vitest';
import { getGraphicsProfile, profileExposure } from '../graphics/graphicsConfig.js';
import {
  AdaptiveQuality,
  QUALITY_ORDER,
  lowerTier,
  graphicsSettingsChanged,
} from '../graphics/adaptiveQuality.js';
import { CONFIG } from '../config.js';

/** Feed `seconds` of frames at a fixed FPS. Returns every decision made. */
function run(gov, fps, seconds, sample = true) {
  const dt = 1 / fps;
  const decisions = [];
  for (let i = 0; i < Math.round(seconds / dt); i += 1) {
    const d = gov.update(dt, sample);
    if (d) decisions.push(d);
  }
  return decisions;
}

describe('graphics profiles', () => {
  it('low drops every expensive pass and caps resolution at 1x', () => {
    const p = getGraphicsProfile('low');
    expect(p.post.enabled).toBe(false);
    expect(p.glow.enabled).toBe(false);
    expect(p.shadows.enabled).toBe(false);
    expect(p.ssao).toBeNull();
    expect(p.godrays).toBeNull();
    expect(p.atmosphere).toEqual({ embers: 0, mist: 0 });
    expect(p.rimLight).toBe(false);
    expect(p.msaa).toBe(1);
    expect(p.pixelRatioCap).toBe(CONFIG.render.pixelRatioCapLow);
  });

  it('medium keeps the grade but skips SSAO and godrays', () => {
    const p = getGraphicsProfile('medium');
    expect(p.post.enabled).toBe(true);
    expect(p.post.chroma).toBe(false);
    expect(p.glow.enabled).toBe(true);
    expect(p.ssao).toBeNull();
    expect(p.godrays).toBeNull();
    expect(p.msaa).toBe(1);
  });

  it('high turns on every pass with MSAA', () => {
    const p = getGraphicsProfile('high');
    expect(p.ssao).not.toBeNull();
    expect(p.godrays).not.toBeNull();
    expect(p.shadows.enabled).toBe(true);
    expect(p.shadows.mapSize).toBe(2048);
    expect(p.msaa).toBe(4);
    expect(p.pixelRatioCap).toBe(CONFIG.render.pixelRatioCap);
  });

  it('ultra raises resolution, shadow detail and atmosphere above high', () => {
    const high = getGraphicsProfile('high');
    const ultra = getGraphicsProfile('ultra');
    expect(ultra.pixelRatioCap).toBe(CONFIG.render.pixelRatioCapUltra);
    expect(ultra.pixelRatioCap).toBeGreaterThan(high.pixelRatioCap);
    expect(ultra.shadows.mapSize).toBeGreaterThan(high.shadows.mapSize);
    expect(ultra.ssao.samples).toBeGreaterThan(high.ssao.samples);
    expect(ultra.atmosphere.embers).toBeGreaterThan(high.atmosphere.embers);
    expect(ultra.post.bloomKernel).toBeGreaterThan(high.post.bloomKernel);
  });

  it('falls back to high for an unknown or missing quality', () => {
    expect(getGraphicsProfile('nonsense')).toEqual(getGraphicsProfile('high'));
    expect(getGraphicsProfile(undefined)).toEqual(getGraphicsProfile('high'));
  });

  it('never mutates CONFIG.render between calls', () => {
    const before = JSON.stringify(CONFIG.render.post);
    getGraphicsProfile('ultra');
    getGraphicsProfile('low');
    expect(JSON.stringify(CONFIG.render.post)).toBe(before);
  });

  it('pre-divides exposure only when godrays composite a scene gain', () => {
    const high = getGraphicsProfile('high');
    expect(profileExposure(high)).toBeCloseTo(high.post.exposure / high.godrays.sceneGain, 6);
    expect(profileExposure(getGraphicsProfile('low'))).toBe(getGraphicsProfile('low').post.exposure);
  });

  it('gives every tier an anisotropy cap and a shadow distance / refresh rate', () => {
    expect(getGraphicsProfile('low').anisotropy).toBe(1);
    expect(getGraphicsProfile('medium').anisotropy).toBe(4);
    expect(getGraphicsProfile('ultra').anisotropy).toBeGreaterThan(getGraphicsProfile('medium').anisotropy);
    const m = getGraphicsProfile('medium');
    expect(m.shadows.refreshRate).toBeGreaterThan(1);   // redrawn every other frame
    expect(m.shadows.maxDistance).toBeLessThan(getGraphicsProfile('high').shadows.maxDistance);
    expect(getGraphicsProfile('low').shadows.enabled).toBe(false);
  });
});

describe('lowerTier', () => {
  it('walks the tiers down and stops at the floor', () => {
    expect(lowerTier('ultra')).toBe('high');
    expect(lowerTier('high')).toBe('medium');
    expect(lowerTier('medium')).toBe('low');
    expect(lowerTier('low')).toBeNull();
  });

  it('reports no lower tier for an unknown quality', () => {
    expect(lowerTier('nonsense')).toBeNull();
    expect(QUALITY_ORDER[QUALITY_ORDER.length - 1]).toBe('low');
  });
});

describe('graphicsSettingsChanged', () => {
  const current = { quality: 'high', autoGraphics: true, masterVolume: 0.7, sensitivity: 1 };

  it('ignores audio / sensitivity / invertY patches', () => {
    expect(graphicsSettingsChanged(current, { masterVolume: 0.2 })).toBe(false);
    expect(graphicsSettingsChanged(current, { sensitivity: 2 })).toBe(false);
    expect(graphicsSettingsChanged(current, { invertY: true })).toBe(false);
    expect(graphicsSettingsChanged(current, {})).toBe(false);
    expect(graphicsSettingsChanged(current, null)).toBe(false);
  });

  it('fires only when quality or auto graphics actually changed', () => {
    expect(graphicsSettingsChanged(current, { quality: 'medium' })).toBe(true);
    expect(graphicsSettingsChanged(current, { autoGraphics: false })).toBe(true);
    // Same value restated (a settings echo) is not a change.
    expect(graphicsSettingsChanged(current, { quality: 'high', autoGraphics: true })).toBe(false);
  });
});

describe('AdaptiveQuality', () => {
  const cfg = {
    targetFps: 50,
    minRenderScale: 0.7,
    maxRenderScale: 1.0,
    windowSeconds: 2,
    stepDownSeconds: 5,
    warmupSeconds: 8,
  };

  it('holds the scale during warm-up, then lowers it while frames are slow', () => {
    const gov = new AdaptiveQuality({ ...cfg, tier: 'high' });
    expect(run(gov, 30, cfg.warmupSeconds - 1)).toEqual([]);   // shaders still compiling
    const decisions = run(gov, 30, 6);
    expect(decisions.length).toBeGreaterThan(0);
    expect(decisions.every((d) => d.tierChanged === false && d.reason === 'slow')).toBe(true);
    expect(gov.renderScale).toBeLessThan(cfg.maxRenderScale);
    expect(gov.renderScale).toBeGreaterThanOrEqual(cfg.minRenderScale);
  });

  it('steps the tier down once the scale bottoms out and the frame rate is still low', () => {
    const gov = new AdaptiveQuality({ ...cfg, tier: 'high' });
    const decisions = run(gov, 30, 40);
    const tierMoves = decisions.filter((d) => d.tierChanged);
    expect(tierMoves.length).toBeGreaterThan(0);
    // One step at a time, down the ladder — never a jump.
    expect(tierMoves[0].tier).toBe('medium');
    expect(tierMoves.map((d) => d.tier)).toEqual(
      QUALITY_ORDER.slice(QUALITY_ORDER.indexOf('medium'), QUALITY_ORDER.indexOf(gov.tier) + 1)
    );
    // A step-down hands the render scale its headroom back.
    expect(tierMoves.every((d) => d.renderScale === cfg.maxRenderScale)).toBe(true);
    // Each step re-warms, so a sustained 30 fps cannot cascade in one burst:
    // the first move needs warm-up + floor + stepDownSeconds at the very least.
    const first = run(new AdaptiveQuality({ ...cfg, tier: 'high' }), 30, 60);
    expect(first.filter((d) => d.tierChanged).length).toBeLessThanOrEqual(2);
  });

  it('never goes below the lowest tier', () => {
    const gov = new AdaptiveQuality({ ...cfg, tier: 'low' });
    const decisions = run(gov, 20, 90);
    expect(decisions.some((d) => d.tierChanged)).toBe(false);
    expect(gov.tier).toBe('low');
    expect(gov.renderScale).toBeCloseTo(cfg.minRenderScale, 5);
  });

  it('leaves a healthy frame rate alone', () => {
    const gov = new AdaptiveQuality({ ...cfg, tier: 'high' });
    expect(run(gov, 60, 60)).toEqual([]);
    expect(gov.renderScale).toBe(cfg.maxRenderScale);
    expect(gov.tier).toBe('high');
  });

  it('ignores unsampled frames (paused / hit-stop) and single hitches', () => {
    const gov = new AdaptiveQuality({ ...cfg, tier: 'high' });
    // A paused menu over a frozen sim is not a measurement of GPU load.
    expect(run(gov, 5, 60, false)).toEqual([]);
    // One 2-second hitch (tab switch, GC) must not poison the average.
    expect(gov.update(2, true)).toBeNull();
    expect(gov.renderScale).toBe(cfg.maxRenderScale);
  });

  it('stops second-guessing an explicit tier choice', () => {
    const gov = new AdaptiveQuality({ ...cfg, tier: 'high' });
    gov.disable();
    expect(run(gov, 20, 60)).toEqual([]);
    expect(gov.tier).toBe('high');
    expect(gov.renderScale).toBe(cfg.maxRenderScale);
  });

  it('re-warms after reset() so a tier change cannot cascade', () => {
    const gov = new AdaptiveQuality({ ...cfg, tier: 'high' });
    run(gov, 30, 20);
    gov.reset(true);
    expect(run(gov, 30, cfg.warmupSeconds - 1)).toEqual([]);
  });

  it('maps render scale to a hardware scaling level', () => {
    const gov = new AdaptiveQuality({ ...cfg, tier: 'high' });
    expect(gov.hardwareScaling(1.5)).toBeCloseTo(1 / 1.5, 6);
    gov.renderScale = 0.7;
    expect(gov.hardwareScaling(1.5)).toBeCloseTo(1 / (1.5 * 0.7), 6);
  });
});
