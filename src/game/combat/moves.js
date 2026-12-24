/* ============================================================
   Combat move tables — THE LAST COMMIT.

   Every player-combat tunable that is NOT already in config.js
   lives here: locomotion accel/decel curves, guard/parry rules,
   the light combo chain, heavy + charge, running/plunge attacks,
   riposte/backstab criticals and the incoming stagger classes.
   Player.js reads these tables; this module only imports config.js
   (so it stays below entities in the layer map).

   Runtimes copy each entry into a fresh object before use — swing
   defs are mutated during a charge, never the tables themselves.
   ============================================================ */

import { CONFIG } from '../config.js';

/* ============================================================
   Locomotion — accel/decel curves. The old controller moved the
   player at full speed the instant a key changed direction, which
   is the classic "ice skating" feel: velocity had no inertia.
   Now the body APPROACHES a desired velocity at a bounded rate,
   so starts, stops and direction changes carry weight without
   going sluggish.
   ============================================================ */
export const MOVE = {
  accel: 46,           // m/s² toward the desired velocity on the ground
  decel: 60,           // m/s² bleed-off when input stops (snappy, not instant)
  sprintAccel: 30,     // a sprinting body builds up slower than it sheds
  guardAccel: 26,      // shield up: no sprinter accelerations
  airAccel: 20,        // airborne authority (air control) — full m/s² cap
  mountedAccel: 1.3,   // multiplier on accel — the steed changes gait
                       // faster than a footman (46 → ~60 m/s²)
  turnRate: 14,        // facing lerp toward the movement heading (1/s)
  lockTurnRate: 12,    // facing lerp while locked on (soft strafe)
  minSpeed: 0.55,      // below this the locomotion state reads IDLE
  exhaustDelay: 0.45,  // extra regen pause when stamina bottoms out (souls
                       // exhaustion: it stacks on staminaRegenDelay)
  groundClimbRate: 22, // exp follow rate onto rising ground — kills the hop
                       // pop when walking up a slope (flat world: inert)
  comboWindow: 1.2,    // silence that breaks the 3-hit chain (seconds)
  jumpStamina: 14,     // jump cost (was an inline literal in Player)
};

/* ============================================================
   Guard / parry — block is a real decision: a strict frontal arc,
   stamina-priced chips, and a guard break when the shield's poise
   (stamina pool) is overrun. The parry window is keyed off the
   PRESS time in InputManager, so raising the shield through an
   attack recovery never hands out a free window.
   ============================================================ */
export const GUARD = {
  arc: 1.15,             // radians (half-angle) — beyond this the hit flanks
  parryWindow: 0.22,     // seconds after the press a block becomes a parry
  parryWindowMaster: 0.32, // Master Guard perk (CommitQuest)
  absorb: 0.85,          // damage soaked by the shield
  absorbMaster: 0.92,
  poiseMult: 0.65,       // incoming damage → guard stamina cost
  poiseMultHeavy: 0.95,  // big hits (≥ heavyThreshold) eat the shield harder
  heavyThreshold: 26,    // scaled damage treated as a "heavy" blow on block
  parryRefund: 15,       // stamina refunded on a successful parry
  speedMult: 0.55,       // walk speed while the shield is up (was 0.65)
  chipMin: 1,            // blocked hits always take at least 1 HP
  blockKnockback: 0.35,  // blocked hits still shove you, at this share
  breakRecover: 0.95,    // GUARD_BREAK duration (was a hard-coded 0.6)
  breakGrace: 0.4,       // i-frames granted on the break so a follow-up
                         // combo can't delete you inside the stagger
};

/* ============================================================
   Dodge / backstep. Rolling is camera-relative with a burst entry
   and a decelerating tail (distance ≈ 4 m); pressing dodge with NO
   direction is a quick backstep — cheaper, shorter, fewer i-frames,
   and it keeps your facing (locked backsteps never turn your back
   on the target). CONFIG.player.dodge stays the source of truth
   for the roll's numbers; the curves are feel-only.
   ============================================================ */
export const DODGE = {
  roll: {
    ...CONFIG.player.dodge,
    curve: (p) => 1.15 - 0.45 * p * p, // fast entry, eases out
  },
  backstep: {
    stamina: 12,
    duration: 0.34,
    iframes: 0.18,       // intentionally fewer than the roll — it's a poke tool
    speed: 8.4,
    curve: (p) => 0.35 + 1.25 * Math.pow(1 - p, 1.7), // pops back, then sinks
  },
};

/* ============================================================
   Light 3-hit chain — cut → back-slash → lunging thrust.
   `lockout` is the committed tail of the recovery: buffered inputs
   fire the instant it passes, so the chain feels responsive while
   the last frames of a swing still mean something.
   ============================================================ */
const LIGHT_STAMINA = CONFIG.player.lightAttack.stamina;
export const LIGHT_COMBO = [
  {
    damage: 18, stamina: LIGHT_STAMINA,
    startup: 0.15, active: 0.13, recovery: 0.30,
    range: 2.6, arc: 1.25, knockback: 3.2, lunge: 5.2, lockout: 0.07,
  },
  {
    damage: 24, stamina: LIGHT_STAMINA,
    startup: 0.13, active: 0.14, recovery: 0.30,
    range: 2.7, arc: 1.3, knockback: 3.6, lunge: 5.4, lockout: 0.07,
  },
  {
    damage: 34, stamina: LIGHT_STAMINA,
    startup: 0.20, active: 0.15, recovery: 0.44,
    range: 3.2, arc: 0.65, knockback: 5.6, lunge: 6.4, lockout: 0.12,
  },
];

/* ============================================================
   Heavy — hold Q / MMB past the normal windup to CHARGE it: the
   swing waits at the top of the windup (up to +0.6 s) and gains up
   to +75% damage. Releasing past base startup commits the blow; a
   dodge buffered while charging feints out of it.
   ============================================================ */
export const HEAVY = {
  ...CONFIG.player.heavyAttack, // damage / stamina / timings stay config-tunable
  lunge: 6.0,
  lockout: 0.16,               // committed tail — no cancels in the last 0.16 s
  charge: { maxHold: 0.6, damageScale: 0.75 },
};

/* ============================================================
   Context attacks — sprinting strike and the airborne plunge.
   ============================================================ */
export const RUNNING = {
  damage: 26, stamina: 16,
  startup: 0.17, active: 0.14, recovery: 0.38,
  range: 3.0, arc: 1.0, knockback: 4.6, lunge: 7.5, lockout: 0.10,
};

export const PLUNGE = {
  damage: 48, stamina: LIGHT_STAMINA,
  startup: 0.12, active: 0.25, recovery: 0.45,
  range: 3.2, arc: Math.PI, knockback: 7.0, lunge: 4.0, lockout: 0.10,
};

/* Weapon Art (Shift + Q): Ash of War "Ashen Lunge" — long-range flame sweep
   that cleaves up to 3 foes and breaks shields. */
export const WEAPON_ART = {
  damage: 58, stamina: 38,
  startup: 0.24, active: 0.22, recovery: 0.42,
  range: 3.8, arc: 1.55, knockback: 7.5, lunge: 11.5, lockout: 0.14,
  maxTargets: 3,
};

/* ============================================================
   Criticals — riposte (target staggered in front of you) and
   backstab (their back turned). The OPENING is read when the swing
   starts; the damage is re-validated when the blade lands, so a foe
   that recovers or turns in time only eats the normal hit.
   `maxTargets: 1` is mandatory: crit damage crosses the 35-point
   cleave threshold in CombatSystem.sampleMelee, and a critical must
   never become a sweep.
   ============================================================ */
export const CRIT = {
  riposte: {
    damage: 36, stamina: 20, mult: 2.0,
    startup: 0.28, active: 0.14, recovery: 0.58,
    range: 3.0, arc: 1.0, knockback: 5.5, lunge: 4.5, lockout: 0.18,
    maxTargets: 1,
  },
  backstab: {
    damage: 43, stamina: 20, mult: 2.4,
    startup: 0.30, active: 0.12, recovery: 0.62,
    range: 2.7, arc: 0.9, knockback: 6.0, lunge: 3.5, lockout: 0.18,
    maxTargets: 1,
  },
  scanRange: 2.9,   // opening search radius (≤ both crit ranges, so a
                    // found opening is always reachable if the foe holds)
  frontDot: 0.1,    // foe must face you this much for a riposte
  backDot: -0.25,   // foe must face AWAY this much for a backstab
  backValidate: -0.1, // looser re-test at blade contact
  grace: 0.15,      // seconds of slack after a stagger visibly ends
};

/* ============================================================
   Incoming stagger classes — how HARD you get hit reads in the
   recovery length, the post-hit grace and the knockback share.
   Class is decided by the knockback weight the attacker passes
   (damage only breaks the tie at the top tier), so level-scaled
   damage can never slide a grunt bite into a knockdown.
   ============================================================ */
export const STAGGER = {
  light: { recover: 0.26, invuln: CONFIG.player.hitInvuln, knockScale: 1.0 },
  heavy: { recover: 0.44, invuln: 0.5, knockScale: 1.25 },
  knockdown: { recover: 0.85, invuln: 0.75, knockScale: 1.5 },
};

/** Classify an incoming hit from (scaled damage, attacker knockback). */
export function staggerClass(amount, knockback) {
  // Knockdown: the heaviest blows only — big shove AND big damage, so a
  // level-scaled grunt (kb 4.5) can never floor you while a boss slam can.
  if (knockback >= 6.45 || (knockback >= 6 && amount >= 30)) return 'knockdown';
  if (knockback >= 4.8) return 'heavy'; // boss swipes, Valkyr, charged blows
  return 'light';                        // grunt shoves and bites
}
