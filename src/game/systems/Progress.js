/* ============================================================
   Persistent save (souls-like "your kills stick").
   Guardian bosses you have slain stay DEAD across death, respawn
   and reload — only grunts rise again. Collected Commit orbs stay
   collected. Backed by localStorage, guarded for non-browser
   contexts (falls back to in-memory). Also carries the rune/level
   state used by the level-up system, plus the BLOODSTAKE (the
   rune-drop a death leaves behind — see CommitQuest) and the
   Estus Flask Shards found off the road.
   ============================================================ */

const KEY = 'ashen-realm-progress-v1';
const blank = () => ({
  defeated: [],
  orbs: [],
  runes: 0,
  level: 1,
  stake: null,   // { x, z, runes } — where you died holding runes (null = none)
  shards: [],    // ids of collected Estus Flask Shards (progression/perks.js)
  relics: [],    // ids of collected Exploration Relics (progression/perks.js)
});

let cache = null;

function load() {
  if (cache) return cache;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    cache = raw ? { ...blank(), ...JSON.parse(raw) } : blank();
  } catch {
    cache = blank();
  }
  return cache;
}

function save() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* private mode / quota — keep the in-memory copy for this session */
  }
}

export const Progress = {
  /* ---- Slain guardians (bosses + mini-boss orb-wardens) ---- */
  isDefeated: (id) => Boolean(id) && load().defeated.includes(id),
  markDefeated(id) {
    if (!id) return;
    const s = load();
    if (!s.defeated.includes(id)) { s.defeated.push(id); save(); }
  },

  /* ---- Collected Commit orbs ---- */
  hasOrb: (id) => Boolean(id) && load().orbs.includes(id),
  collectOrb(id) {
    if (!id) return;
    const s = load();
    if (!s.orbs.includes(id)) { s.orbs.push(id); save(); }
  },

  /* ---- Runes + level (souls currency) ---- */
  get runes() { return load().runes; },
  setRunes(v) { const s = load(); s.runes = Math.max(0, Math.floor(v)); save(); },
  addRunes(v) { const s = load(); s.runes = Math.max(0, s.runes + Math.max(0, Math.floor(v))); save(); },
  get level() { return load().level; },
  addLevel() { const s = load(); s.level += 1; save(); },

  /* ---- Bloodstake (souls rune-drop) ----
     A death banks every held rune at the death spot; walking back
     into it restores them. Dying AGAIN — even with an empty purse —
     erases the old stake, so the recovery run is one attempt only.
     CommitQuest owns the drop, the marker mesh and the pickup. */
  get stake() { return load().stake; },
  setStake(v) {
    const s = load();
    s.stake = v && v.runes > 0
      ? { x: v.x, z: v.z, runes: Math.floor(v.runes) }
      : null;
    save();
  },
  clearStake() { const s = load(); s.stake = null; save(); },

  /* ---- Estus Flask Shards (exploration pickups) ---- */
  hasShard: (id) => Boolean(id) && load().shards.includes(id),
  collectShard(id) {
    if (!id) return;
    const s = load();
    if (!s.shards.includes(id)) { s.shards.push(id); save(); }
  },
  get shardCount() { return load().shards.length; },

  /* ---- Exploration Relics (off-road talismans) ---- */
  hasRelic: (id) => Boolean(id) && load().relics.includes(id),
  collectRelic(id) {
    if (!id) return;
    const s = load();
    if (!s.relics.includes(id)) { s.relics.push(id); save(); }
  },
  get relicIds() { return load().relics; },
  get relicCount() { return load().relics.length; },

  /* ---- Full wipe (New Game) ---- */
  reset() { cache = blank(); save(); },
};
