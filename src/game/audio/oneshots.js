/* ============================================================
   oneshots.js — the one-shot sound palette for THE LAST COMMIT
   (agent:ashen-audio). Every function takes an explicit
   (ctx, cache, dest, opts), schedules itself on `dest` and
   returns its total duration in seconds (the AudioManager uses
   that for voice-budget accounting).

   VARIATION RULE: every play randomizes pitch, filter centres,
   durations and layer presence inside tuned ranges, and several
   sounds pick between distinct recipes — no two plays should be
   the same sample twice.
   ============================================================ */

import { rnd, pick, jitter, tone, noiseBurst, metalCluster, bellFM, roarVoice } from './synth.js';

/* ===================== COMBAT: SWINGS ===================== */

/**
 * Sword swing — air displacement, layered by weight/velocity.
 * light: bright fast whoosh + faint blade ring
 * heavy: low broad whoosh + sub body + slow edge whistle
 * vel (0..1) stretches duration and brightens the sweep.
 */
export function swing(ctx, cache, dest, { heavy = false, vel = 1 } = {}) {
  const v = Math.max(0.4, Math.min(1.6, vel));
  const variant = pick(['plain', 'curl', 'edge']);
  let dur;
  if (heavy) {
    dur = rnd(0.3, 0.38) * v;
    // broad low-mid whoosh sweeping down (a heavy cut moves slow air)
    noiseBurst(ctx, cache, dest, {
      dur, vol: rnd(0.2, 0.26), f0: jitter(430, 0.15), f1: rnd(150, 200),
      type: 'bandpass', Q: 1.1,
    });
    // sub body: you feel this one in the chest
    tone(ctx, dest, { freq: rnd(120, 140), freqEnd: rnd(52, 62), dur: dur * 0.8, type: 'sine', vol: 0.12 });
    // edge whistle — higher partial riding the blade
    noiseBurst(ctx, cache, dest, {
      dur: dur * 0.7, vol: 0.05, f0: jitter(1600, 0.2), f1: rnd(700, 900),
      type: 'bandpass', Q: 4, delay: 0.03,
    });
  } else {
    dur = rnd(0.16, 0.23) * v;
    noiseBurst(ctx, cache, dest, {
      dur, vol: rnd(0.13, 0.18), f0: jitter(650, 0.18), f1: rnd(2300, 3100),
      type: 'bandpass', Q: 1.4,
    });
    // faint blade ring distinguishes steel from a stick
    tone(ctx, dest, { freq: rnd(850, 1150), freqEnd: rnd(500, 650), dur: dur * 0.6, type: 'triangle', vol: 0.035 });
  }
  if (variant === 'curl') {
    // air curls back at the end of the arc — tiny reverse-ish flick
    noiseBurst(ctx, cache, dest, {
      dur: 0.07, vol: 0.05, f0: rnd(2600, 3600), f1: rnd(1200, 1600),
      type: 'bandpass', Q: 2.5, delay: dur * 0.75,
    });
  } else if (variant === 'edge' && !heavy) {
    // catching light on the edge: short metallic shimmer
    metalCluster(ctx, dest, { base: rnd(2800, 3600), dur: 0.09, vol: 0.03, partials: [1, 1.63, 2.41], delay: dur * 0.4 });
  }
  return dur + 0.35;
}

/* ===================== COMBAT: IMPACTS ===================== */

/** Flesh impact — wet thud + mid slap + micro bone crack. */
export function fleshHit(ctx, cache, dest, { heavy = false, pos } = {}) {
  void pos;
  const v = heavy ? 1 : rnd(0.85, 1.05);
  // body: the mass behind the hit
  tone(ctx, dest, {
    freq: jitter(heavy ? 110 : 165, 0.1), freqEnd: heavy ? rnd(34, 42) : rnd(50, 60),
    dur: heavy ? rnd(0.26, 0.32) : rnd(0.14, 0.19), type: 'sine', vol: (heavy ? 0.4 : 0.28) * v,
  });
  // wet slap — midrange noise is what reads as "flesh" not "wood"
  noiseBurst(ctx, cache, dest, {
    dur: heavy ? 0.16 : 0.1, vol: heavy ? 0.2 : 0.15, f0: jitter(950, 0.2),
    f1: rnd(500, 700), type: 'bandpass', Q: 1.1,
  });
  // bone/leather crack
  noiseBurst(ctx, cache, dest, {
    dur: 0.05, vol: heavy ? 0.16 : 0.1, f0: jitter(2600, 0.25), type: 'highpass', delay: rnd(0, 0.02),
  });
  if (heavy) {
    // dirt spray off the follow-through
    noiseBurst(ctx, cache, dest, { dur: 0.2, vol: 0.07, f0: rnd(1400, 1900), f1: rnd(400, 600), type: 'lowpass', delay: 0.05 });
  }
  return heavy ? 0.7 : 0.45;
}

/** Blade-on-armor clang — inharmonic partials + spark transient. */
export function bladeClash(ctx, cache, dest) {
  metalCluster(ctx, dest, {
    base: jitter(1250, 0.14), dur: rnd(0.14, 0.22), vol: rnd(0.16, 0.22),
    partials: [1, 1.57, 2.31, 3.44, 4.9],
  });
  noiseBurst(ctx, cache, dest, {
    dur: 0.05, vol: rnd(0.14, 0.2), f0: jitter(4400, 0.2), type: 'highpass',
  });
  return 0.5;
}

/** Shield guard clang — lower, heavier, with a stamina-crunch body. */
export function guardClang(ctx, cache, dest) {
  metalCluster(ctx, dest, {
    base: jitter(390, 0.12), dur: rnd(0.28, 0.4), vol: rnd(0.26, 0.34),
    partials: [1, 1.73, 2.42, 3.18, 4.62, 6.1],
  });
  // impact transient
  noiseBurst(ctx, cache, dest, {
    dur: 0.09, vol: rnd(0.24, 0.3), f0: jitter(2300, 0.18), f1: rnd(1400, 1800), type: 'bandpass', Q: 1.6,
  });
  // low shield-body thud
  tone(ctx, dest, { freq: jitter(95, 0.12), freqEnd: rnd(55, 70), dur: 0.16, type: 'sine', vol: 0.22 });
  return 0.6;
}

/** Perfect parry — crystal chime: bright, rising, unmistakable. */
export function parryChime(ctx, cache, dest) {
  const base = jitter(1760, 0.03);
  // FM bell strike (metal ring with shimmer)
  bellFM(ctx, dest, { freq: base, dur: rnd(0.5, 0.62), vol: 0.3, ratio: rnd(3.1, 3.7), index: rnd(3, 4.4) });
  // upper sparkle partial
  bellFM(ctx, dest, { freq: base * 1.5, dur: rnd(0.3, 0.4), vol: 0.18, delay: 0.015 });
  // the "perfect" rise — a short upward gliss under the chime
  tone(ctx, dest, { freq: base * 0.7, freqEnd: base * 1.05, dur: 0.14, type: 'triangle', vol: 0.1, attack: 0.02 });
  // glassy noise sparkle
  noiseBurst(ctx, cache, dest, { dur: 0.07, vol: 0.16, f0: jitter(5200, 0.15), type: 'highpass' });
  // weight under the sparkle so it still lands in a fight
  tone(ctx, dest, { freq: 90, freqEnd: 55, dur: 0.18, type: 'sine', vol: 0.16 });
  return 0.8;
}

/** Riposte crunch — the punish after a parry: bone, leather, dark metal. */
export function riposteCrunch(ctx, cache, dest) {
  // sub drop — the hit has weight the chime didn't
  tone(ctx, dest, { freq: rnd(95, 115), freqEnd: rnd(36, 44), dur: 0.3, type: 'sine', vol: 0.4 });
  // crunch: noise swept down through a tight band
  noiseBurst(ctx, cache, dest, { dur: rnd(0.22, 0.3), vol: 0.3, f0: jitter(2400, 0.15), f1: rnd(380, 520), type: 'bandpass', Q: 2.2 });
  // bone ticks — 2 micro transients
  noiseBurst(ctx, cache, dest, { dur: 0.03, vol: 0.18, f0: rnd(3000, 4200), type: 'highpass' });
  noiseBurst(ctx, cache, dest, { dur: 0.03, vol: 0.14, f0: rnd(2400, 3400), type: 'highpass', delay: rnd(0.05, 0.09) });
  // dark metal after-ring
  metalCluster(ctx, dest, { base: rnd(540, 700), dur: 0.4, vol: 0.1, partials: [1, 1.68, 2.5] });
  return 0.8;
}

/**
 * Guard break — the shield/stance getting CRUSHED (stamina gone, guard
 * stagger). Reads as woody/ceramic splintering, not metal: block() is a
 * dull plate scrape and parry() a bright chime, so this one leads with a
 * dry mid crack + ceramic splinter ticks and only a brief rim rattle.
 */
export function guardBreak(ctx, cache, dest) {
  // woody/ceramic crack — fast high-mid snap with a hard decay
  noiseBurst(ctx, cache, dest, {
    dur: rnd(0.07, 0.1), vol: rnd(0.3, 0.38), f0: jitter(1900, 0.15), f1: rnd(750, 950),
    type: 'bandpass', Q: 1.3,
  });
  // splinter ticks — the material failing in shards
  const n = 2 + Math.floor(rnd(0, 3));
  for (let i = 0; i < n; i += 1) {
    noiseBurst(ctx, cache, dest, {
      dur: rnd(0.015, 0.03), vol: rnd(0.1, 0.17), f0: rnd(2800, 4600),
      type: 'bandpass', Q: 3, delay: rnd(0.01, 0.12),
    });
  }
  // wooden body of the shield/stave snapping — pitched, unlike a clang
  tone(ctx, dest, { freq: jitter(340, 0.12), freqEnd: rnd(190, 230), dur: 0.12, type: 'triangle', vol: 0.2 });
  // brief metallic rim rattle — short clusters, quickly spent
  for (let i = 0; i < 3; i += 1) {
    metalCluster(ctx, dest, {
      base: rnd(900, 1400), dur: rnd(0.05, 0.09), vol: rnd(0.07, 0.11),
      partials: [1, 1.71, 2.43], delay: rnd(0.05, 0.2),
    });
  }
  // low thud — the guard's weight hitting the floor
  tone(ctx, dest, { freq: jitter(88, 0.1), freqEnd: rnd(46, 56), dur: 0.2, type: 'sine', vol: 0.3 });
  return 0.7;
}

/**
 * Bolt impact — the hexer's violet arcane bolt landing. Deliberately
 * bright and airy against fleshHit()'s low-mid wet slap: no bone crack,
 * no body sub — a high sizzle decaying into a soft concussive pop with
 * a thin magic shimmer so it never reads as a physical hit.
 */
export function boltImpact(ctx, cache, dest) {
  // arcane sizzle — bright noise sweeping down fast (the hex burning out)
  noiseBurst(ctx, cache, dest, {
    dur: rnd(0.18, 0.26), vol: rnd(0.2, 0.26), f0: jitter(6200, 0.12), f1: rnd(2400, 3200),
    type: 'bandpass', Q: 1.1,
  });
  // crackle sparks riding the sizzle
  const n = 3 + Math.floor(rnd(0, 3));
  for (let i = 0; i < n; i += 1) {
    noiseBurst(ctx, cache, dest, {
      dur: rnd(0.01, 0.025), vol: rnd(0.05, 0.1), f0: rnd(5000, 8000),
      type: 'highpass', delay: rnd(0.02, 0.2),
    });
  }
  // soft concussive pop — mid sine, quick and round, no weight
  tone(ctx, dest, { freq: jitter(340, 0.12), freqEnd: rnd(120, 150), dur: rnd(0.1, 0.14), type: 'sine', vol: 0.22 });
  // violet shimmer: thin detuned highs, the "magic" signature
  const f = rnd(1500, 1900);
  tone(ctx, dest, { freq: f, freqEnd: f * 0.82, dur: 0.16, type: 'triangle', vol: 0.07 });
  tone(ctx, dest, { freq: f * 1.5, freqEnd: f * 1.28, dur: 0.13, type: 'sine', vol: 0.05, delay: 0.02 });
  return 0.6;
}

/**
 * Backstab — the vicious critical from behind. Heavier than riposte():
 * a longer, deeper sub drop (30 Hz floor vs riposte's ~40), a brutal
 * piercing transient on the attack, a wetter low-mid crunch (flesh, not
 * leather/bone ticks), and deliberately NO dark-metal after-ring — the
 * riposte keeps its post-parry clang, the backstab stays organic.
 */
export function backstab(ctx, cache, dest) {
  // brutal transient — the blade going in: hard, very short, high
  noiseBurst(ctx, cache, dest, { dur: 0.03, vol: rnd(0.26, 0.34), f0: jitter(3600, 0.15), type: 'highpass' });
  // sub drop — deeper and longer than riposte's
  tone(ctx, dest, { freq: rnd(82, 96), freqEnd: rnd(29, 35), dur: rnd(0.4, 0.5), type: 'sine', vol: 0.5 });
  // wet crunch — lower, longer sweep than riposte (flesh tearing)
  noiseBurst(ctx, cache, dest, {
    dur: rnd(0.28, 0.36), vol: 0.34, f0: jitter(1900, 0.14), f1: rnd(300, 400),
    type: 'bandpass', Q: 2.4,
  });
  // wet body — a low-mid squelch layer riposte doesn't have
  noiseBurst(ctx, cache, dest, {
    dur: rnd(0.16, 0.22), vol: rnd(0.14, 0.19), f0: jitter(620, 0.15), f1: rnd(280, 340),
    type: 'bandpass', Q: 1.6, delay: 0.03,
  });
  // one bone tick, later and duller than riposte's pair
  noiseBurst(ctx, cache, dest, { dur: 0.03, vol: 0.12, f0: rnd(2000, 2800), type: 'bandpass', Q: 2, delay: rnd(0.08, 0.14) });
  return 1.0;
}

/* ===================== MOVEMENT ===================== */

/** Dodge roll — cloth/leather whoosh + armor jingle. */
export function dodgeWhoosh(ctx, cache, dest) {
  const dur = rnd(0.2, 0.28);
  noiseBurst(ctx, cache, dest, {
    dur, vol: 0.13, f0: jitter(700, 0.15), f1: rnd(2600, 3400), type: 'bandpass', Q: 1.1,
  });
  // leather creak
  noiseBurst(ctx, cache, dest, { dur: dur * 0.6, vol: 0.05, f0: rnd(1500, 2100), f1: rnd(900, 1200), type: 'bandpass', Q: 3, delay: 0.04 });
  armorJingle(ctx, cache, dest, 0.55);
  return dur + 0.4;
}

/** Jump / land effort — cloth snap. */
export function jumpCloth(ctx, cache, dest) {
  noiseBurst(ctx, cache, dest, { dur: 0.16, vol: 0.12, f0: jitter(900, 0.2), f1: rnd(1700, 2300), type: 'bandpass', Q: 1.2 });
  armorJingle(ctx, cache, dest, 0.35);
  return 0.4;
}

/**
 * Footsteps by material — the foley layer. Each surface is a distinct
 * recipe; `vol` scales with movement speed and `pan` alternates L/R
 * with the walk cycle so steps read as a body moving, not a loop.
 */
export function footstep(ctx, cache, dest, material = 'stone', { vol = 1, pan = 0 } = {}) {
  const v = Math.max(0.2, Math.min(1.4, vol));
  switch (material) {
    case 'stone': {
      // sharp scuff + stone knock + occasional grit
      noiseBurst(ctx, cache, dest, { dur: rnd(0.04, 0.06), vol: 0.3 * v, f0: jitter(3400, 0.2), f1: rnd(1900, 2500), type: 'bandpass', Q: 1.2, pan });
      tone(ctx, dest, { freq: jitter(210, 0.15), freqEnd: rnd(140, 170), dur: 0.05, type: 'triangle', vol: 0.2 * v, pan });
      if (Math.random() < 0.4) noiseBurst(ctx, cache, dest, { dur: 0.03, vol: 0.08 * v, f0: rnd(5000, 7000), type: 'highpass', delay: 0.02, pan });
      break;
    }
    case 'dirt': {
      // soft low thud with a dust tail
      noiseBurst(ctx, cache, dest, { dur: rnd(0.06, 0.09), vol: 0.3 * v, f0: jitter(850, 0.2), f1: rnd(450, 620), type: 'lowpass', pan });
      tone(ctx, dest, { freq: jitter(125, 0.12), freqEnd: rnd(75, 95), dur: 0.07, type: 'sine', vol: 0.16 * v });
      break;
    }
    case 'grass': {
      // dry swish over a muted body
      noiseBurst(ctx, cache, dest, { dur: rnd(0.08, 0.11), vol: 0.22 * v, f0: jitter(2300, 0.2), f1: rnd(1300, 1800), type: 'bandpass', Q: 0.9, pan });
      noiseBurst(ctx, cache, dest, { dur: 0.05, vol: 0.14 * v, f0: rnd(700, 900), type: 'lowpass', delay: 0.01 });
      break;
    }
    case 'hoof': {
      // mounted clop: wooden knock + dirt punch
      tone(ctx, dest, { freq: jitter(330, 0.15), freqEnd: rnd(170, 210), dur: 0.07, type: 'triangle', vol: 0.34 * v, pan });
      noiseBurst(ctx, cache, dest, { dur: 0.05, vol: 0.24 * v, f0: jitter(1600, 0.2), f1: rnd(800, 1100), type: 'bandpass', Q: 1.4, pan });
      noiseBurst(ctx, cache, dest, { dur: 0.08, vol: 0.18 * v, f0: rnd(600, 800), type: 'lowpass', delay: 0.015 });
      break;
    }
    case 'wood': {
      tone(ctx, dest, { freq: jitter(280, 0.12), freqEnd: rnd(180, 220), dur: 0.09, type: 'triangle', vol: 0.28 * v, pan });
      noiseBurst(ctx, cache, dest, { dur: 0.04, vol: 0.16 * v, f0: jitter(2000, 0.2), type: 'bandpass', Q: 2, pan });
      break;
    }
    default:
      noiseBurst(ctx, cache, dest, { dur: 0.07, vol: 0.24 * v, f0: jitter(1400, 0.25), type: 'lowpass', pan });
  }
  // plate armor answers every step with a faint jingle
  if (Math.random() < 0.35) armorJingle(ctx, cache, dest, 0.22 * v);
  return 0.35;
}

/**
 * Armor jingle — tiny metallic pings from straps and plates.
 * Also fired on dodge/roll/hurt. `strength` scales count + level.
 */
export function armorJingle(ctx, cache, dest, strength = 0.5) {
  const s = Math.max(0.1, Math.min(1.5, strength));
  const count = 1 + Math.floor(rnd(0, 1 + s * 2.4));
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    total = Math.max(total, metalCluster(ctx, dest, {
      base: rnd(3200, 6400), dur: rnd(0.03, 0.07), vol: rnd(0.03, 0.08) * s,
      partials: [1, 1.63, 2.41], delay: rnd(0, 0.1),
    }));
  }
  return total;
}

/* ===================== PLAYER STATES ===================== */

/** Player hurt — gut-punch tone + a flash of white noise. */
export function playerHurt(ctx, cache, dest) {
  tone(ctx, dest, { freq: jitter(230, 0.1), freqEnd: rnd(85, 105), dur: rnd(0.2, 0.26), type: 'sawtooth', vol: 0.16 });
  noiseBurst(ctx, cache, dest, { dur: 0.09, vol: 0.12, f0: jitter(1800, 0.2), f1: rnd(700, 950), type: 'bandpass', Q: 1.2 });
  armorJingle(ctx, cache, dest, 0.8);
  return 0.5;
}

/** Estus gulp — bubbling sip over a warm restorative swell. */
export function estusHeal(ctx, cache, dest) {
  // bubbles: rising sine blips, slightly random timing
  const n = 3 + Math.floor(rnd(0, 2));
  for (let i = 0; i < n; i += 1) {
    tone(ctx, dest, {
      freq: rnd(300, 420), freqEnd: rnd(560, 760), dur: rnd(0.07, 0.11),
      type: 'sine', vol: rnd(0.08, 0.13), delay: i * rnd(0.07, 0.1),
    });
  }
  // warm chord underneath
  [392, 523, 659].forEach((f, i) => {
    tone(ctx, dest, { freq: f, dur: 0.4, type: 'sine', vol: 0.08 - i * 0.015, delay: 0.1 + i * 0.06, attack: 0.08 });
  });
  // glass fizz
  noiseBurst(ctx, cache, dest, { dur: 0.3, vol: 0.04, f0: 5200, type: 'highpass', delay: 0.12 });
  return 1.0;
}

/** Bonfire rest — warm flame chord + a burst of crackle. */
export function bonfireRest(ctx, cache, dest) {
  [392, 523, 622].forEach((f, i) => {
    tone(ctx, dest, { freq: jitter(f, 0.01), dur: rnd(0.5, 0.65), type: 'sine', vol: 0.11 - i * 0.02, delay: i * 0.11, attack: 0.05 });
  });
  // flame crackle burst
  const pops = 4 + Math.floor(rnd(0, 4));
  for (let i = 0; i < pops; i += 1) {
    noiseBurst(ctx, cache, dest, {
      dur: rnd(0.02, 0.05), vol: rnd(0.05, 0.11), f0: rnd(1600, 4200),
      type: 'bandpass', Q: 2.5, delay: rnd(0, 0.5),
    });
  }
  // low ember breath
  tone(ctx, dest, { freq: 65, dur: 0.6, type: 'sine', vol: 0.07, attack: 0.15 });
  return 1.2;
}

/* ===================== ENEMIES ===================== */

/** Enemy death — body drop + the soul leaving. */
export function enemyDie(ctx, cache, dest) {
  tone(ctx, dest, { freq: jitter(310, 0.12), freqEnd: rnd(55, 75), dur: rnd(0.4, 0.55), type: 'sawtooth', vol: 0.14 });
  noiseBurst(ctx, cache, dest, { dur: 0.28, vol: 0.12, f0: jitter(1300, 0.2), f1: rnd(350, 500), type: 'lowpass' });
  // soul absorption: a thin rising whistle
  tone(ctx, dest, { freq: rnd(600, 750), freqEnd: rnd(1500, 1900), dur: 0.34, type: 'sine', vol: 0.05, delay: 0.1, attack: 0.1 });
  return 1.0;
}

/** Husk windup telegraph — rising dissonance + ember flare. */
export function huskWindup(ctx, cache, dest) {
  const dur = rnd(0.5, 0.6);
  const f0 = rnd(135, 150);
  tone(ctx, dest, { freq: f0, freqEnd: f0 * 2.05, dur, type: 'sawtooth', vol: 0.08 });
  tone(ctx, dest, { freq: f0 * 1.05, freqEnd: f0 * 2.16, dur, type: 'sawtooth', vol: 0.06 });
  // ember flare at the start of the windup
  noiseBurst(ctx, cache, dest, { dur: 0.22, vol: 0.06, f0: rnd(950, 1300), f1: rnd(1800, 2400), type: 'bandpass', Q: 1.8, attack: 0.1 });
  return dur + 0.3;
}

/**
 * Boss roar — formant voice (throat vowel bands + growl AM + grit).
 * deep 0..1 drops the pitch for bigger bodies; phase 2 runs the
 * variant vowel for a subtly different character per phase.
 */
export function bossRoar(ctx, cache, dest, { deep = 0.35, phase = 1, big = false } = {}) {
  const f0 = big ? rnd(52, 64) : rnd(70, 92);
  const dur = big ? rnd(1.3, 1.6) : rnd(0.9, 1.25);
  roarVoice(ctx, dest, cache, {
    f0, dur, vol: 0.3, deep,
    variant: phase >= 2 ? 1 : undefined,
    growl: true,
  });
  // sub impact under the roar — the ground answer
  tone(ctx, dest, { freq: f0 * 0.6, freqEnd: f0 * 0.4, dur: dur * 0.7, type: 'sine', vol: 0.14, attack: 0.05 });
  // breath tail
  noiseBurst(ctx, cache, dest, { dur: dur * 0.5, vol: 0.05, f0: rnd(400, 600), f1: rnd(200, 300), type: 'bandpass', Q: 1.2, delay: dur * 0.5 });
  return dur + 0.5;
}

/** Ground shockwave — sub slam + debris rain. */
export function shockwave(ctx, cache, dest) {
  tone(ctx, dest, { freq: jitter(78, 0.08), freqEnd: rnd(22, 28), dur: rnd(0.5, 0.6), type: 'sine', vol: 0.5 });
  noiseBurst(ctx, cache, dest, { dur: 0.4, vol: 0.2, f0: jitter(340, 0.15), f1: rnd(70, 100), type: 'lowpass' });
  // debris: scattered ticks raining back down
  const n = 8 + Math.floor(rnd(0, 6));
  for (let i = 0; i < n; i += 1) {
    noiseBurst(ctx, cache, dest, {
      dur: rnd(0.02, 0.05), vol: rnd(0.03, 0.08), f0: rnd(900, 3400),
      type: 'bandpass', Q: 3, delay: rnd(0.1, 0.55),
    });
  }
  return 1.2;
}

/* ===================== UI / FEEL ===================== */

/** Gothic UI click — stone-knock with a bronze tick (menus/HUD). */
export function uiClick(ctx, cache, dest) {
  if (Math.random() < 0.5) {
    // recipe A: carved stone tick
    noiseBurst(ctx, cache, dest, { dur: rnd(0.03, 0.045), vol: 0.14, f0: jitter(1700, 0.2), f1: rnd(1100, 1400), type: 'bandpass', Q: 3 });
    tone(ctx, dest, { freq: jitter(250, 0.15), freqEnd: rnd(170, 210), dur: 0.05, type: 'triangle', vol: 0.1 });
  } else {
    // recipe B: bronze latch
    metalCluster(ctx, dest, { base: rnd(1900, 2500), dur: 0.09, vol: 0.09, partials: [1, 1.71, 2.43] });
    noiseBurst(ctx, cache, dest, { dur: 0.025, vol: 0.1, f0: rnd(3000, 4500), type: 'highpass' });
  }
  return 0.3;
}

/** Softer range-slider tick (settings). */
export function uiTick(ctx, cache, dest) {
  noiseBurst(ctx, cache, dest, { dur: 0.02, vol: 0.06, f0: jitter(2600, 0.2), type: 'bandpass', Q: 4 });
  return 0.15;
}

/** Lock-on acquire/release — twin chime vs falling tone. */
export function lockOn(ctx, cache, dest, acquire = true) {
  if (acquire) {
    bellFM(ctx, dest, { freq: 659, dur: 0.24, vol: 0.12, ratio: 3.3 });
    bellFM(ctx, dest, { freq: 880, dur: 0.3, vol: 0.14, delay: 0.06 });
    noiseBurst(ctx, cache, dest, { dur: 0.05, vol: 0.06, f0: 5600, type: 'highpass', delay: 0.06 });
  } else {
    tone(ctx, dest, { freq: 440, freqEnd: 275, dur: 0.13, type: 'sine', vol: 0.1 });
    tone(ctx, dest, { freq: 330, freqEnd: 208, dur: 0.13, type: 'triangle', vol: 0.05, delay: 0.03 });
  }
  return 0.5;
}

/** Great Rune pickup — ascending harmonic bells + sub swell. */
export function commitPickup(ctx, cache, dest) {
  const notes = [523, 659, 784, 1046];
  notes.forEach((f, i) => {
    bellFM(ctx, dest, { freq: jitter(f, 0.005), dur: rnd(0.4, 0.5), vol: 0.15, delay: i * 0.08, ratio: rnd(3.0, 3.6) });
  });
  // pad swell under the bells
  [261, 329].forEach((f, i) => {
    tone(ctx, dest, { freq: f, dur: 0.7, type: 'sine', vol: 0.06 - i * 0.015, attack: 0.2 });
  });
  // sparkle
  noiseBurst(ctx, cache, dest, { dur: 0.4, vol: 0.04, f0: 6200, type: 'highpass', delay: 0.1, attack: 0.15 });
  return 1.4;
}

/* ===================== STINGERS ===================== */

/** Death sting — descending minor seconds over a sub drop + low gong. */
export function deathStinger(ctx, cache, dest) {
  // impact + long dark tail
  tone(ctx, dest, { freq: 66, freqEnd: 30, dur: 1.5, type: 'sine', vol: 0.34, attack: 0.02 });
  // dissonant falling pair (the "you died" tension)
  tone(ctx, dest, { freq: 220, freqEnd: 108, dur: 1.5, type: 'sine', vol: 0.18, attack: 0.03 });
  tone(ctx, dest, { freq: 233, freqEnd: 116, dur: 1.5, type: 'sine', vol: 0.13, delay: 0.07, attack: 0.03 });
  // low gong toll
  metalCluster(ctx, dest, { base: jitter(98, 0.05), dur: 2.2, vol: 0.16, partials: [1, 1.43, 1.97, 2.71, 3.53] });
  // wind dying out
  noiseBurst(ctx, cache, dest, { dur: 1.6, vol: 0.06, f0: 2400, f1: 300, type: 'bandpass', Q: 0.8, attack: 0.3 });
  return 3.0;
}

/** Victory sting — rising bells + warm choir-like pad. */
export function victoryStinger(ctx, cache, dest) {
  const notes = [261, 329, 392, 523, 659];
  notes.forEach((f, i) => {
    bellFM(ctx, dest, { freq: f, dur: rnd(0.5, 0.6), vol: 0.13, delay: i * 0.13, ratio: rnd(3.1, 3.5) });
  });
  // resolving pad
  [130, 196, 261].forEach((f, i) => {
    tone(ctx, dest, { freq: f, dur: 1.6, type: 'triangle', vol: 0.08 - i * 0.015, attack: 0.5 });
  });
  // opening timpani
  tone(ctx, dest, { freq: 98, freqEnd: 60, dur: 0.5, type: 'sine', vol: 0.24 });
  noiseBurst(ctx, cache, dest, { dur: 0.7, vol: 0.05, f0: 5000, f1: 2400, type: 'bandpass', Q: 1, delay: 0.4, attack: 0.25 });
  return 3.0;
}

/** Fog-gate unsealed — deep horn + choir rise + grinding stone. */
export function gateStinger(ctx, cache, dest) {
  // fog horn: detuned saws through a low filter, slow swell
  [82, 82.7, 123].forEach((f, i) => {
    tone(ctx, dest, { freq: jitter(f, 0.01), dur: 2.4, type: 'sawtooth', vol: 0.12 - i * 0.03, attack: 0.45 });
  });
  // choir rise
  [293.66, 349.23, 440].forEach((f, i) => {
    tone(ctx, dest, { freq: f, dur: 1.6, type: 'sine', vol: 0.07, delay: 0.35 + i * 0.28, attack: 0.4 });
  });
  // stone grind releasing
  noiseBurst(ctx, cache, dest, { dur: 1.4, vol: 0.1, f0: rnd(260, 360), f1: rnd(140, 200), type: 'bandpass', Q: 2.2, attack: 0.2 });
  // sub swell
  tone(ctx, dest, { freq: 41, dur: 2.0, type: 'sine', vol: 0.2, attack: 0.6 });
  return 3.4;
}

/** Arena seals — gong + dark swell + the bars locking home. */
export function arenaSealStinger(ctx, cache, dest) {
  metalCluster(ctx, dest, { base: jitter(147, 0.05), dur: 1.9, vol: 0.2, partials: [1, 1.41, 1.93, 2.67, 3.51] });
  tone(ctx, dest, { freq: 62, freqEnd: 36, dur: 0.7, type: 'sine', vol: 0.34 });
  // dissonant swell (the seal is hostile)
  [147, 156].forEach((f) => {
    tone(ctx, dest, { freq: f, dur: 1.3, type: 'sawtooth', vol: 0.07, attack: 0.3 });
  });
  // bars locking: two metallic clanks
  metalCluster(ctx, dest, { base: rnd(800, 1000), dur: 0.3, vol: 0.14, partials: [1, 1.7, 2.4], delay: 0.5 });
  metalCluster(ctx, dest, { base: rnd(600, 760), dur: 0.4, vol: 0.16, partials: [1, 1.65, 2.3], delay: 0.75 });
  return 2.8;
}

/** Checkpoint chimes — 'near' = soft ember shimmer, 'set' = kindle flourish. */
export function checkpointChime(ctx, cache, dest, kind = 'near') {
  if (kind === 'set') {
    [261.63, 329.63, 392, 523.25].forEach((f, i) => {
      bellFM(ctx, dest, { freq: f, dur: rnd(0.45, 0.6), vol: 0.13, delay: i * 0.12, ratio: rnd(3.1, 3.6) });
    });
    // kindle crackle
    for (let i = 0; i < 5; i += 1) {
      noiseBurst(ctx, cache, dest, { dur: rnd(0.02, 0.05), vol: rnd(0.05, 0.1), f0: rnd(1700, 4000), type: 'bandpass', Q: 2.5, delay: rnd(0, 0.45) });
    }
    tone(ctx, dest, { freq: 73, dur: 0.8, type: 'sine', vol: 0.1, attack: 0.2 });
    return 1.6;
  }
  // approach hint: quiet twin shimmer, never intrusive
  tone(ctx, dest, { freq: 1174, dur: 0.5, type: 'sine', vol: 0.05, attack: 0.06 });
  tone(ctx, dest, { freq: 1568, dur: 0.6, type: 'sine', vol: 0.04, delay: 0.09, attack: 0.08 });
  noiseBurst(ctx, cache, dest, { dur: 0.3, vol: 0.02, f0: 6000, type: 'highpass', delay: 0.05, attack: 0.1 });
  return 1.0;
}

/** Level-up — bright bell stack + choir "ah" + sub lift. */
export function levelUpStinger(ctx, cache, dest) {
  [523.25, 659.26, 783.99, 1046.5, 1318.5].forEach((f, i) => {
    bellFM(ctx, dest, { freq: f, dur: rnd(0.5, 0.7), vol: 0.12, delay: i * 0.07, ratio: rnd(3.2, 3.7) });
  });
  // choir swell (formant pad)
  [196, 247, 294].forEach((f) => {
    tone(ctx, dest, { freq: f, dur: 1.2, type: 'sawtooth', vol: 0.045, attack: 0.35 });
  });
  tone(ctx, dest, { freq: 65, dur: 1.0, type: 'sine', vol: 0.14, attack: 0.25 });
  return 2.2;
}

/** Boss slain — dark triumph: low gong + resolute bells. */
export function bossSlainStinger(ctx, cache, dest) {
  metalCluster(ctx, dest, { base: jitter(110, 0.06), dur: 2.4, vol: 0.18, partials: [1, 1.47, 2.03, 2.79, 3.61] });
  [146.83, 220, 293.66, 440].forEach((f, i) => {
    bellFM(ctx, dest, { freq: f, dur: rnd(0.6, 0.9), vol: 0.11, delay: 0.15 + i * 0.14, ratio: rnd(3.0, 3.5) });
  });
  tone(ctx, dest, { freq: 55, dur: 1.4, type: 'sine', vol: 0.2, attack: 0.3 });
  noiseBurst(ctx, cache, dest, { dur: 1.0, vol: 0.04, f0: 5600, f1: 2800, type: 'bandpass', Q: 1, delay: 0.3, attack: 0.4 });
  return 3.2;
}

/** Boss intro — horn call + drum roll: the fight is starting. */
export function bossIntroStinger(ctx, cache, dest) {
  // war horn
  [55, 55.6, 82.5].forEach((f, i) => {
    tone(ctx, dest, { freq: f, dur: 2.0, type: 'sawtooth', vol: 0.13 - i * 0.03, attack: 0.5 });
  });
  // drum roll into the reveal
  for (let i = 0; i < 6; i += 1) {
    tone(ctx, dest, { freq: rnd(85, 105), freqEnd: rnd(55, 65), dur: 0.16, type: 'sine', vol: 0.1 + i * 0.03, delay: i * rnd(0.09, 0.13) });
  }
  tone(ctx, dest, { freq: 49, dur: 1.6, type: 'sine', vol: 0.24, delay: 0.7, attack: 0.1 });
  return 3.0;
}

/** Lore reading — parchment rustle + a distant rune chime. */
export function loreChime(ctx, cache, dest, kind = 'read') {
  noiseBurst(ctx, cache, dest, { dur: 0.22, vol: kind === 'read' ? 0.07 : 0.04, f0: rnd(2200, 3200), f1: rnd(1400, 1900), type: 'bandpass', Q: 1.4 });
  if (kind === 'read') {
    bellFM(ctx, dest, { freq: 880, dur: 0.7, vol: 0.06, ratio: 3.4 });
    tone(ctx, dest, { freq: 440, dur: 0.5, type: 'sine', vol: 0.035, delay: 0.1, attack: 0.08 });
  } else {
    tone(ctx, dest, { freq: 1174, dur: 0.4, type: 'sine', vol: 0.035, delay: 0.05, attack: 0.06 });
  }
  return 1.2;
}
