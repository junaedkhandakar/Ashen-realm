/* ============================================================
   graphicsConfig — per-quality graphics tiers.

   CONFIG.render.* stays the single source of truth for the SHARED
   baseline (post knobs, shadow biases, glow intensity …) so tuning
   still happens in one place. This module only adds the things that
   genuinely differ between 'low' / 'medium' / 'high':

      • which expensive passes exist at all (SSAO, volumetric moon
        godrays, glow layer, cascaded shadows),
      • how big/soft the passes that DO run are,
      • how much ambient particle ambience the AtmosphereSystem
        spawns, and whether the camera-relative rim fill is applied.

   The UI currently exposes 'low' and 'high' only; 'medium' is a
   complete profile so a third preset can be switched on without
   touching this file again. 'ultra' is the desktop-only ceiling.

   Everything here is read through getGraphicsProfile(quality) and
   merged OVER CONFIG.render.* — never mutated, so a quality toggle
   rebuilds cleanly from the pristine config each time.
   ============================================================ */

import { CONFIG } from '../config.js';

/* ---- Tier profiles ---------------------------------------------------
   `post` / `shadows` are partial overrides of CONFIG.render.post /
   CONFIG.render.shadows. The rest are standalone blocks. */
const TIERS = {
  /* Low: the whole polish stack drops. Raw scene + FXAA-less flat
     render, no glow, no shadows, no atmosphere particles — the mode
     exists for weak integrated GPUs and must stay cheap. */
  low: {
    post: { enabled: false, glow: false },
    shadows: { enabled: false },
    glow: { enabled: false },
    ssao: null,
    godrays: null,
    atmosphere: { embers: 0, mist: 0 },
    rimLight: false,
    zoneFog: false,
    reflections: false,
    msaa: 1,
    pixelRatioCap: CONFIG.render.pixelRatioCapLow,
    /* Weak iGPU: trilinear is plenty and anisotropic taps are the single
       most expensive thing a wide ground plane does per pixel. */
    anisotropy: 1,
  },

  /* Medium: full ACES grade + bloom + FXAA + vignette/grain, but the
     two most expensive additions (SSAO prepass + godray RTT) and the
     loud edge treatments (chroma / anamorphic) stay off. Shadows drop
     to 3×1024 with the cheapest PCF kernel. */
  medium: {
    post: {
      chroma: false,
      anamorphic: false,
      grainIntensity: 0.1,
      bloomKernel: 48,
      /* Without SSAO the contact darkening has to come from the grade, so
         the medium tier leans a touch harder on contrast and the cold
         shadow tint — it reads close to 'high' at a fraction of the cost. */
      contrast: 1.22,
      shadowsSat: 18,
      highlightsSat: 14,
    },
    /* 3×1024 cascades redrawn every OTHER frame and cut off at 55 m:
       the shadow pass is the second-largest GPU cost after the main pass
       on an iGPU, and a moonlit scene is far too slow to show the lag. */
    shadows: { mapSize: 1024, cascades: 3, filteringQuality: 0, maxDistance: 55, refreshRate: 2 },
    glow: { enabled: true, intensity: 0.45, blurKernelSize: 16 },
    ssao: null,
    godrays: null,
    atmosphere: { embers: 70, mist: 6 },
    rimLight: true,
    zoneFog: true,
    reflections: true,
    msaa: 1,
    pixelRatioCap: CONFIG.render.pixelRatioCap,
    anisotropy: 4,
  },

  /* High: everything. SSAO2 runs at half res (its own prepass + a
     bilateral blur), godrays sample the moon disc through a quarter
     -res occlusion RTT, shadows use 4×2048 with the best PCF kernel
     the hardware reports as affordable. */
  high: {
    post: {},
    shadows: { mapSize: 2048, cascades: 4, filteringQuality: 2, maxDistance: 70, refreshRate: 1 },
    glow: { enabled: true, intensity: CONFIG.render.post.glowIntensity, blurKernelSize: 24 },
    ssao: {
      ssaoRatio: 0.5,       // SSAO pass at half res — the noise hides it
      blurRatio: 0.5,       // bilateral blur follows at half res
      radius: 1.6,          // world units — tight contact darkening only
      totalStrength: 0.85,  // kept under 1 so it darkens, never crushes
      samples: 8,           // Babylon's default; 16 costs 2× for little gain
      epsilon: 0.09,        // self-occlusion forgiveness on flat surfaces
      base: 0.22,           // floor of the final [base .. base+ssao] range
      maxZ: 64,             // ignore geometry past this (sky/stars stay clean)
      bilateralSamples: 12,
    },
    godrays: {
      passRatio: 0.4,       // occlusion RTT at 40% res — rays are low-freq
      samples: 60,          // NUM_SAMPLES define (compile-time)
      exposure: 0.55,       // VLS exposure on top of the RTT brightness
      weight: 0.42,         // per-sample contribution falloff
      decay: 0.965,         // ray attenuation per step
      density: 0.5,         // step length toward the light source
      /* The VLS composite shader ends with `realColor * (1.5 - 0.4)`,
         i.e. it re-adds the scene at 1.1×. Every value here is applied
         BEFORE the DefaultRenderingPipeline's ACES pass, so dividing
         the configured exposure by this factor cancels the boost
         exactly (both are linear multiplies in front of the tone map). */
      sceneGain: 1.1,
    },
    atmosphere: { embers: 150, mist: 14 },
    rimLight: true,
    zoneFog: true,
    reflections: true,
    msaa: 4,
    pixelRatioCap: CONFIG.render.pixelRatioCap,
    anisotropy: 8,
  },

  /* Ultra: high plus the margins a desktop GPU can afford — 2× device
     pixel ratio, 4096 cascades, a wider bloom kernel and a denser
     atmosphere. Not meant for phones; the UI labels it as desktop. */
  ultra: {
    post: { bloomKernel: 96 },
    shadows: { mapSize: 4096, cascades: 4, filteringQuality: 2, maxDistance: 85, refreshRate: 1 },
    glow: { enabled: true, intensity: CONFIG.render.post.glowIntensity, blurKernelSize: 32 },
    ssao: {
      ssaoRatio: 0.75,
      blurRatio: 0.75,
      radius: 1.8,
      totalStrength: 0.9,
      samples: 16,
      epsilon: 0.09,
      base: 0.2,
      maxZ: 64,
      bilateralSamples: 16,
    },
    godrays: {
      passRatio: 0.5,
      samples: 90,
      exposure: 0.55,
      weight: 0.42,
      decay: 0.965,
      density: 0.5,
      sceneGain: 1.1,
    },
    atmosphere: { embers: 220, mist: 20 },
    rimLight: true,
    zoneFog: true,
    reflections: true,
    msaa: 4,
    pixelRatioCap: CONFIG.render.pixelRatioCapUltra,
    anisotropy: 8,
  },
};

/**
 * Resolve the effective graphics profile for a quality string.
 * Unknown values fall back to 'high' (the engine's own default).
 * @param {'low'|'medium'|'high'|'ultra'} quality
 */
export function getGraphicsProfile(quality) {
  const tier = TIERS[quality] ?? TIERS.high;
  const post = { ...CONFIG.render.post, ...tier.post };
  const shadows = { ...CONFIG.render.shadows, ...tier.shadows };
  return {
    quality: TIERS[quality] ? quality : 'high',
    post,
    shadows,
    glow: {
      // The CONFIG.render.post.glow master switch still wins — the tier
      // block only scales it down on lower presets.
      enabled: post.glow !== false && tier.glow.enabled !== false,
      intensity: tier.glow.intensity ?? post.glowIntensity,
      blurKernelSize: tier.glow.blurKernelSize ?? post.glowBlurMag,
    },
    ssao: tier.ssao ?? null,
    godrays: tier.godrays ?? null,
    atmosphere: { embers: 0, mist: 0, ...tier.atmosphere },
    rimLight: tier.rimLight !== false,
    zoneFog: tier.zoneFog !== false,
    reflections: tier.reflections !== false,
    msaa: tier.msaa ?? 1,
    pixelRatioCap: tier.pixelRatioCap ?? CONFIG.render.pixelRatioCap,
    anisotropy: tier.anisotropy ?? 4,
  };
}

/** Exposure the scene must be rendered at for a profile (see godrays.sceneGain). */
export function profileExposure(profile) {
  const base = profile.post.exposure ?? 1.45;
  return profile.godrays ? base / profile.godrays.sceneGain : base;
}
