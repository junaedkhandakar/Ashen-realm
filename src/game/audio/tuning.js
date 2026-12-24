/* ============================================================
   tuning.js — every audio tunable for THE LAST COMMIT.
   Owned by agent:ashen-audio. Lives under src/game/audio/ so
   the SHARED src/game/config.js stays untouched (it is edited
   by every agent in parallel). AudioManager and the sound
   design modules read everything mix/synthesis related from
   here — change balance in this file, never inline.
   ============================================================ */

export const AUDIO = {
  /* ---- Mix: master chain + the four buses ----
     signal flow:  bus.input → bus.vol → bus.duck → (dry → master)
                                              └→ send → convolver → wet → master
     master → limiter (DynamicsCompressor) → soft-clip (tanh) → destination
     The compressor catches peaks, the tanh curve catches whatever slips
     through between samples, so the master can never square off. */
  master: { defaultVolume: 0.7 },
  buses: { music: 0.85, sfx: 1.0, ambience: 0.9, ui: 0.85 },
  limiter: { threshold: -9, knee: 8, ratio: 12, attack: 0.003, release: 0.25 },
  clip: { drive: 1.5, oversample: '2x' },

  /* ---- Ducking: stingers push ambience/sfx down, never music
     (the sting itself lives on the music bus — ducking it would
     swallow the moment we just built). ---- */
  duck: { ambience: 0.7, sfx: 0.3, hold: 0.3, release: 1.0 },

  /* ---- Reverb: procedurally generated impulse responses ----
     One ConvolverNode pair (A/B) crossfades between zone IRs so a
     zone change never clicks. `decay` is the exp() falloff rate in
     the IR (higher = drier), `cutoff` darkens the tail with a one-pole
     lowpass, `wet` scales the zone send. */
  reverb: {
    amount: 0.85,
    sends: { sfx: 0.15, ambience: 0.3, music: 0.1, ui: 0.08 },
    zones: {
      // open ground (roads, fields, the outer belt) — short and airy
      open: { dur: 0.9, decay: 5.5, cutoff: 6500, wet: 0.5, predelay: 0.008 },
      // cut stone (spawn yard, rune plaza, flagstones) — bright mid room
      stone: { dur: 1.6, decay: 3.6, cutoff: 4200, wet: 0.8, predelay: 0.012 },
      // sealed guardian arenas — long dark crypt tail
      crypt: { dur: 2.6, decay: 2.6, cutoff: 2400, wet: 1.0, predelay: 0.02 },
      // the Hollow Sanctum — cathedral scale
      sanctum: { dur: 3.6, decay: 1.9, cutoff: 3200, wet: 1.2, predelay: 0.03 },
    },
  },

  /* ---- Spatialization: PannerNode + AudioListener ----
     One-shots use HRTF (few concurrent, worth the localization);
     the ~55 persistent emitters use equalpower (cheap × count).
     Emitters inside `emitterRadius` of the listener run their beds,
     beyond it they are silent (the panner already rolled them off —
     this is a CPU gate, not an audio decision). */
  spatial: {
    refDistance: 3.5,
    rolloff: 1.15,
    maxDistance: 90,
    oneShotModel: 'HRTF',
    emitterModel: 'equalpower',
    emitterRadius: 24,
    maxActiveEmitters: 6,
  },

  /* ---- Voice budget: concurrent one-shot voices ----
     Each scheduled one-shot holds a slot until its estimated end;
     over the cap, new one-shots are dropped (stingers force through —
     a missed phase-2 sting is worse than a clipped swing). */
  voices: { cap: 32 },

  /* ---- Game feel: combat "heat" → adaptive music intensity ----
     Every combat SFX bumps heat; it decays back to silence so the
     score thins out of combat by itself. `roarLatch` keeps the boss
     layer alive between roars (bosses only roar — husks never do —
     so a roar is a reliable boss signature). */
  heat: {
    swing: 0.06,
    swingHeavy: 0.1,
    hit: 0.14,
    hitHeavy: 0.2,
    clash: 0.05,
    block: 0.08,
    parry: 0.25,
    riposte: 0.3,
    backstab: 0.35,     // the meaner critical — hottest single hit
    guardBreak: 0.2,    // a stagger opening (either side) matters
    boltImpact: 0.1,    // hexer chip damage — like hit, a touch lighter
    hurt: 0.3,
    windup: 0.07,
    shockwave: 0.25,
    roar: 0.3,
    dodge: 0.03,
    death: -0.35,      // killing a foe visibly thins the fight
    decay: 0.11,       // heat units per second with no combat events
    floorDecay: 0.05,  // explicit floor (engaged count) eases off slower
    roarLatch: 12,     // seconds a roar keeps the boss layer engaged
    engagedFloor: 0.3, // intensity floor from "n enemies engaged"
    perEngaged: 0.12,
  },

  /* ---- Footsteps: stride lengths (metres per step) + surfaces ---- */
  footsteps: {
    strideRun: 1.15,
    strideSprint: 1.7,
    strideGallop: 3.6,   // mounted — one clop per bound
    minSpeed: 0.6,       // below this the player is idle/shuffling: no steps
    stepCooldown: 0.11,  // min seconds between steps (sprint can't machine-gun
  },

  /* ---- Adaptive music ----
     16th-note scheduler with lookahead (the standard Web Audio clock
     pattern — setInterval only *schedules*, the context clock plays).
     Chord loop: D minor i–VI–III–VII, a chord every 4 bars. The grid
     never changes speed: combat adds WEIGHT (drums), not tempo, and the
     melody only speaks while things are calm. */
  music: {
    bpm: 66,           // slow — a dirge, not a march
    lookahead: 0.18,   // seconds of events kept scheduled ahead of the clock
    tickMs: 40,        // scheduler interval
    chordEvery: 64,    // steps (16ths) per chord — 4 bars
    // layer gain ramps (setTargetAtTime time constants, seconds)
    rampFast: 0.35,
    rampSlow: 1.4,
    // intensity → layer thresholds (see AdaptiveMusic.setIntensity)
    pulseAt: 0.12,
    drumsAt: 0.45,
    motifChance: 0.55, // probability a chord gets a melody phrase
    lowHpAt: 0.35,     // hp ratio under which the tension layer wakes
    lowHpFull: 0.08,
    /* Shared output lowpass — the "never harsh" guard. It opens a little
       with combat but never past toneHot, so nothing can buzz. */
    toneRest: 2200,
    toneHot: 3600,
  },

  /* ---- Stinger dedupe windows (ms) ----
     Engine.js already plays some sounds directly (deathStinger on
     playerDeath, victoryStinger on boss death) and THEN emits the
     controller event — handleEvent would double-trigger them. Each
     sound remembers when it last fired; within the window, the
     duplicate call is swallowed. */
  dedupe: {
    deathStinger: 600,
    victoryStinger: 800,
    commitPickup: 450,
    gateStinger: 900,
    bonfire: 350,
    checkpointNear: 6000,
    checkpointSet: 1200,
    tutorialNear: 5000,
    bossSlain: 800,
  },

  /* ---- Ambience bed: wind + sub rumble + random gusts ---- */
  ambience: {
    windGain: 0.014,
    rumbleGain: 0.02,
    gustEvery: [8, 18],  // seconds between random wind gusts
    gustGain: 0.02,
  },

  /* ---- Emitter kinds ---- */
  emitters: {
    fireBed: 0.05,     // looped flame roar gain at the source
    crackleEvery: [0.06, 0.65], // seconds between crackle pops
    fogHum: 0.05,
    fogWispEvery: [4, 9],
  },
};

export default AUDIO;
