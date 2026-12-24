/* ============================================================
   progression/perks.js — Great Rune perk table, Estus Flask
   Shard sites, and the pristine CONFIG baselines.

   WHY THIS FILE EXISTS (agent:ashen-prog):
   • Engine._applyProgressStats() rewrites player.maxHealth /
     maxStamina / attackBonus from CONFIG + level on every reset
     and level-up, so any permanent stat bonus has to be RE-STATED
     from a single source each frame instead of added once.
     CommitQuest._applyPerks() does exactly that, reading this table.
   • Player reads CONFIG.player.heal.* and staminaRegen LIVE every
     call, so a perk that deepens the flask or quickens the breath
     mutates those config fields (idempotently) and everything —
     HUD included — follows without touching Player/Engine.

   Baselines are captured at IMPORT time, before any runtime
   mutation, so recomputing always starts from the shipped values.
   ============================================================ */

import { CONFIG } from '../config.js';

/* ---- Pristine config baselines (captured once, at import) ---- */
export const BASE = {
  maxHealth: CONFIG.player.maxHealth,        // 100
  maxStamina: CONFIG.player.maxStamina,      // 100
  healAmount: CONFIG.player.heal.amount,     // 45 → becomes 45% of max HP
  healCharges: CONFIG.player.heal.maxCharges,// 3
  staminaRegen: CONFIG.player.staminaRegen,  // 26/s
};

/* Estus now scales with the health pool it has to cover: a flat 45
   heals45% of a 100 HP knight but ~9% of a level-20 one. 0.45 keeps
   the early-game number EXACTLY as shipped (100 × 0.45 = 45) and
   grows the flask with you. Floor guards the degenerate case. */
export const HEAL_PCT = 0.45;

/* ============================================================
   GREAT RUNE perks — one entry per Commit orb (ids match
   CONFIG.guardians[].orb / CommitQuest.commits[].id). Effects:
     hp / stamina  → permanent cap bonus (re-stated every frame)
     flameBlade    → Player.hasFlameBlade (×1.5 swing damage)
     masterGuard   → Player.hasMasterGuard (0.32s parry, 92% absorb)
     estus         → +1 flask charge (added to BASE + shard count)
     regen         → multiplier on BASE.staminaRegen
   Every perk changes how a fight plays, not just a number.
   ============================================================ */
export const ORB_PERKS = {
  genesis:  { hp: 40, label: '+40 Max HP' },
  refactor: { flameBlade: true, label: 'Blade awakened — ×1.5 damage' },
  merge:    { stamina: 40, masterGuard: true, label: '+40 Max Stamina & Master Guard' },
  hotfix:   { hp: 30, stamina: 30, label: '+30 Max HP & Stamina' },
  rebase:   { stamina: 35, estus: 1, label: '+35 Max Stamina & Estus Flask +1' },
  rollback: { hp: 35, regen: 1.15, label: '+35 Max HP & Stamina Regen +15%' },
};

/* ============================================================
   ESTUS FLASK SHARDS — two hidden pickups for riding OFF the
   pilgrim road (each past a far-ridge pass, >150 m from any
   bonfire). Collecting one deepens the flask by +1 charge for
   the rest of the run; Progress.shards persists it. Positions
   were checked against the cliff-line passes (gapAt 0.5) so the
   crystal stands on walkable ground with no rock on top of it.
   ============================================================ */
export const FLASK_SHARDS = [
  {
    id: 'shard_north',
    name: 'Ashen Flask Shard',
    x: 52, z: -270,          // far-N ridge pass (line −96,−236 → 200,−296, gap t=0.5)
    color: 0xffc46a,
    perk: '+1 Estus charge',
  },
  {
    id: 'shard_southeast',
    name: 'Ashen Flask Shard',
    x: 292, z: 140,          // outer side of the far-SE ridge, past the warband camp
    color: 0xffc46a,
    perk: '+1 Estus charge',
  },
];

/** Roll every collected orb into one totals bag for the per-frame pass. */
export function perkTotals(orbIds) {
  const t = {
    hp: 0, stamina: 0, estus: 0,
    regen: 1,
    flameBlade: false,
    masterGuard: false,
  };
  for (const id of orbIds) {
    const p = ORB_PERKS[id];
    if (!p) continue;
    t.hp += p.hp || 0;
    t.stamina += p.stamina || 0;
    t.estus += p.estus || 0;
    t.regen *= p.regen || 1;
    t.flameBlade = t.flameBlade || Boolean(p.flameBlade);
    t.masterGuard = t.masterGuard || Boolean(p.masterGuard);
  }
  return t;
}

/* ============================================================
   EXPLORATION RELICS — 3 off-road talismans rewarding exploration
   beyond the main pilgrim spine. Persisted in Progress.relics.
   ============================================================ */
export const EXPLORATION_RELICS = [
  {
    id: 'relic_poise',
    name: 'Poise Talisman',
    x: -116, z: 72,
    color: 0x6ee7b7,
    stamina: 25,
    regen: 1.2,
    perk: '+25 Max Stamina & +20% Stamina Regen',
  },
  {
    id: 'relic_ashen',
    name: 'Ashen Ring',
    x: 118, z: -76,
    color: 0xfb7185,
    healOnKill: 15,
    perk: '+15 HP on every kill',
  },
  {
    id: 'relic_seeker',
    name: 'Rune-Seeker Charm',
    x: -148, z: -158,
    color: 0x93c5fd,
    runeMult: 1.25,
    perk: '+25% Runes from all foes',
  },
];

/**
 * Roll collected exploration relics into one bonus bag.
 * Ids are de-duplicated FIRST: Progress.collectRelic never stores a
 * duplicate, but a hand-edited or migrated save could — and a relic that
 * counted twice would silently double its multiplier.
 */
export function relicTotals(relicIds = []) {
  const t = { stamina: 0, regen: 1, healOnKill: 0, runeMult: 1 };
  for (const id of new Set(relicIds)) {
    const r = EXPLORATION_RELICS.find((x) => x.id === id);
    if (!r) continue;
    t.stamina += r.stamina || 0;
    t.regen *= r.regen || 1;
    t.healOnKill += r.healOnKill || 0;
    t.runeMult *= r.runeMult || 1;
  }
  return t;
}
