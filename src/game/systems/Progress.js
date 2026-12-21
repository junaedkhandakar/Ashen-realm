/* ============================================================
   Persistent save (souls-like "your kills stick").
   Guardian bosses you have slain stay DEAD across death, respawn
   and reload — only grunts rise again. Collected Commit orbs stay
   collected. Backed by localStorage, guarded for non-browser
   contexts (falls back to in-memory). Also carries the rune/level
   state used by the level-up system.
   ============================================================ */

const KEY = 'ashen-realm-progress-v1';
const blank = () => ({ defeated: [], orbs: [], runes: 0, level: 1 });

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

  /* ---- Full wipe (New Game) ---- */
  reset() { cache = blank(); save(); },
};
