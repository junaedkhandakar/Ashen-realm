/* ============================================================
   AI — Archetype brains (grunt behaviour overlays + the hexer
   warden spec). Owned by agent:ashen-ai.

   A spawn's `type` picks an archetype. This module owns THREE
   things config.js deliberately does not:

     1. AI_BASE — sensory/poise defaults that sit UNDER
        CONFIG.ai.huskDefaults so tuning stays in config while
        new keys (sight, fov, poise, leap, ranged) have a home.
     2. Behaviour overlays — the stalker's leap, the hexer's
        cast cycle, per-type poise thresholds. Overlays merge
        AFTER config's enemyTypes[].ai, so config keeps the
        spacing/personality numbers it already ships and this
        file only adds new capability.
     3. The HEXER itself — a full new warden (model, clips,
        stats, AI profile) that exists ONLY here: adding it to
        config.js would mean touching shared spawn/variant data
        for one agent-owned feature. config.js only needs to
        tag five existing spawn points `type: 'hexer'`.

   Merge contract (used by the Husk constructor):
     cfg = CONFIG.husk  ← enemyTypes[variant].stats ← arch.stats
     ai  = AI_BASE      ← CONFIG.ai.huskDefaults  ← enemyTypes[variant].ai ← arch.ai
     look = arch        ← enemyTypes[variant]        (model/clips/tint/height/name)
   ============================================================ */

/* ---- Sensory + combat defaults layered under config ---- */
export const AI_BASE = {
  sight: 15,          // metres of clear-eyed vision (cone-gated beyond rear)
  fov: 1.95,          // radians of sight cone (~112° total)
  rear: 3.2,          // blind-spot reveal radius — backstabs still get seen
  memory: 6,          // seconds a last-known position stays "fresh"
  hearMul: 1,         // per-type hearing multiplier (hexers listen harder)
  poise: 30,          // damage absorbed before a WINDUP is broken
  poiseRegen: 1.3,    // seconds of no-damage until the poise bar drains
  shielded: false,    // blocks frontal light hits; heavy/art/backstab breaks through
  ranged: false,      // hexer: cast bolts instead of closing to melee
  leap: null,         // stalker: committed gap-leap parameters
};

/* ---- Per-archetype overlays ---- */
export const ARCHETYPES = {
  /* The stock Hollow Husk — behaviour comes entirely from config. */
  husk: {
    ai: {},
  },

  /* Cinder Stalker — fast, fragile, and now a real gap-closer: the
     leap is a committed attack (own windup/landing) that closes
     5.5–9.5m in one bound, gated by the same attack-token and
     commit-capacity rules as a swing so packs don't all fly at once. */
  stalker: {
    ai: {
      poise: 16,       // light frame — heavy hits interrupt its windups
      sight: 17,       // ember-sense: slightly sharper than the shambler
      leap: {
        min: 5.5,      // metres — too close, just swipe normally
        max: 9.5,      // metres — too far, keep approaching first
        cd: 4.2,       // seconds between leaps
        windup: 0.52,  // crouch-spring telegraph before the bound
        speed: 15,     // m/s while airborne
        damage: 16,
        arc: 0.95,     // landing swipe cone (radians)
      },
    },
  },

  /* Orc Brute — heavy poise: its windups trade through chip damage,
     only genuinely big hits (or repeated pressure) break them. */
  brute: {
    ai: {
      poise: 80,
      shielded: true,  // frontal guard against light spam — use Q, Shift+Q, or flank
      sight: 13,       // slow to notice, hard to shake off
    },
  },

  /* ASHEN HEXER — the new cautious ranged warden. KayKit
     Skeleton_Rogue (CC0, same rig Valkyr uses): a hooded blade-
     skeleton that never wants to be in melee. Loop:
       approach to castRange → cast (0.95s readable channel with a
       ground sigil at the player's feet) → bolt → reposition laterally
       → recast; if crowded inside minRange it backpedals and only
       swipes in self-defence. Casts obey a pack-wide "one telegraph
     at a time" rule so a trio doesn't machine-gun the player. */
  hexer: {
    name: 'Ashen Hexer',
    model: '/models/skeleton_rogue.glb',
    height: 1.75,
    tint: { hue: 0.72, sat: 0.3, light: 0.34 }, // cold violet-ash bone
    emissive: 0x2a1250,                          // faint sorcerous floor
    clips: {
      idle: ['Idle_Combat', 'Idle'],
      walk: ['Walking_B', 'Walking_A'],
      run: ['Running_B', 'Running_A'],
      attack: ['1H_Melee_Attack_Slice_Horizontal'], // defensive shove
      cast: ['Spellcast_Raise'],
      hit: ['Hit_B', 'Hit_A'],
      death: ['Death_B', 'Death_A'],
    },
    stats: {
      maxHealth: 95, walkSpeed: 2.4, chaseSpeed: 3.4, attackRange: 2.2,
      attackDamage: 15, windup: 0.7, active: 0.12, recover: 0.7,
      cooldown: 1.0, radius: 0.55, knockbackResist: 0.35,
      /* Ranged layer — read by the Husk cast state, ignored by Engine. */
      boltDamage: 17,
      boltSpeed: 24,
      boltColor: 0xb14cff,
      castRange: 15,      // max cast distance
      minRange: 4.2,      // backpedal band: closer than this is uncomfortable
      castWindup: 0.95,   // channel telegraph (ground sigil fills)
      castRecover: 0.7,
      castCooldown: 1.45, // deliberate, spell-by-spell cadence
    },
    ai: {
      aggression: 0.3,
      preferredRange: 7.5,
      feint: 0.15,
      dodge: 0.4,         // sidesteps committed swings far more than grunts
      rollPunish: 0.55,
      whiffPunish: 0.5,
      flanker: false,
      healPunish: 1.0,    // estus in the open = immediate bolt
      ranged: true,
      sight: 18,          // wardens watch their post carefully
      hearMul: 1.25,
      poise: 20,
    },
  },
};

/**
 * Resolve the merged brain for a spawn variant.
 * Unknown types degrade to the stock husk brain while still
 * honouring any config enemyTypes entry (future variants added
 * by other agents keep working untouched).
 */
export function resolveBrain(variant, CONFIG) {
  const vt = CONFIG.enemyTypes?.[variant] || null;
  const arch = ARCHETYPES[variant] || ARCHETYPES.husk;
  const cfg = {
    ...CONFIG.husk,
    ...(vt?.stats || {}),
    ...(arch.stats || {}),
  };
  const ai = {
    ...AI_BASE,
    ...CONFIG.ai.huskDefaults,
    ...(vt?.ai || {}),
    ...(arch.ai || {}),
  };
  // "look" = everything _loadGlb / _buildHpBar read off the old vt:
  // arch first, config variant second (config wins where both define).
  const look = { ...arch, ...(vt || {}) };
  return { cfg, ai, look };
}
