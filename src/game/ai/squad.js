/* ============================================================
   AI — Squad coordination (attack tokens, pack alerting, angular
   separation). Owned by agent:ashen-ai.

   Engine.js already hands out a global attack-token budget
   (CONFIG.ai.huskAttackTokens) and screams to nearby IDLE husks
   when one engages. This module layers the souls-like *manners*
   on top of that raw budget:

     • Delayed pack wake — a husk that hears a fight turns on a
       distance-scaled delay instead of all snapping to CHASE in
       the same frame (a pack reads as individuals noticing, not
       a hive mind).
     • Commit capacity — even WITH a token, at most N packmates
       may be mid-swing (1 for duos, 2 for squads, 3 for warbands)
       so the player faces readable, turn-based pressure instead
       of four simultaneous hitboxes.
     • Angular separation — a would-be attacker waits if another
       swinger already owns its lane (same angle from the player),
       and circles toward the free slot: packs fan into arcs and
       take the player's back instead of forming a conga line.
     • Punish bypass + deadlock break — the estus sip, point-blank
       self-defence and a 1.2s wait cap override the capacity so
       politeness can never give away a free heal or soft-lock a
       pack into circling forever.

   All functions are pure reads over entity state — Engine keeps
   owning token assignment; we only decide WHEN to spend ours.
   ============================================================ */

import { EnemyState } from '../config.js';

/* ---- Pack registry (Husk constructor/dispose wire this) ---- */

const registry = new Set();

export function registerSquadMember(h) {
  registry.add(h);
}

export function unregisterSquadMember(h) {
  registry.delete(h);
}

/** All live packmates of h within radius (mini-bosses fight alone). */
export function packMates(h, radius = 18) {
  const out = [];
  const r2 = radius * radius;
  for (const m of registry) {
    if (m === h || m.dead) continue;
    if (m.isMiniBoss !== h.isMiniBoss) continue; // guardians never co-ordinate with grunts
    const dx = m.position.x - h.position.x;
    const dz = m.position.z - h.position.z;
    if (dx * dx + dz * dz <= r2) out.push(m);
  }
  return out;
}

/** Mid-swing states: these packmates are "using" the attack lane. */
export function isInFlight(m) {
  return m.state === EnemyState.WINDUP
    || m.state === EnemyState.STRIKE
    || m.state === EnemyState.RECOVER;
}

/**
 * How many packmates may swing at once. Small groups single-file
 * their attacks (DS1 hollows); warbands open up to three lanes.
 * Returns 1 for a lone/duo pack, 2 for 3–4, 3 for 5+.
 */
export function commitCapacity(packSize) {
  const n = packSize + 1; // + self
  if (n >= 5) return 3;
  if (n >= 3) return 2;
  return 1;
}

/** Count of OTHER packmates currently mid-swing. */
export function othersInFlight(h, pack) {
  let n = 0;
  for (const m of pack) if (m !== h && isInFlight(m)) n += 1;
  return n;
}

/**
 * Angular-lane conflict: is another swinger already attacking from
 * roughly OUR angle around the player? Angles are measured from the
 * player outward (0 = player→us direction), so two husks at the same
 * angle swing through the same slice of space.
 */
export function laneConflicts(h, pack, player) {
  const ox = h.position.x - player.position.x;
  const oz = h.position.z - player.position.z;
  const ourAng = Math.atan2(ox, oz);
  const ourD = Math.hypot(ox, oz);
  for (const m of pack) {
    if (m === h || !isInFlight(m)) continue;
    const mx = m.position.x - player.position.x;
    const mz = m.position.z - player.position.z;
    const md = Math.hypot(mx, mz);
    // Same ring (within 1.6m) and same lane (±0.55 rad ≈ 31°)
    if (Math.abs(md - ourD) > 1.6) continue;
    let d = Math.abs(Math.atan2(mx, mz) - ourAng) % (Math.PI * 2);
    if (d > Math.PI) d = Math.PI * 2 - d;
    if (d < 0.55) return true;
  }
  return false;
}

/**
 * Which way should h circle to OPEN its lane? Picks the tangential
 * side that increases the angular gap to the nearest packmate around
 * the player (numeric probe — no trig identities to get backwards in
 * Babylon's left-handed frame). Falls back to the entity's own
 * _strafeSide when the pack is spread already.
 */
export function openLaneSide(h, pack, player) {
  const px = h.position.x - player.position.x;
  const pz = h.position.z - player.position.z;
  const ourAng = Math.atan2(px, pz);
  let closest = null;
  let closestGap = 0.6; // rad — only dodge when someone is genuinely near
  for (const m of pack) {
    if (m.dead) continue;
    const mx = m.position.x - player.position.x;
    const mz = m.position.z - player.position.z;
    if (Math.hypot(mx, mz) > 8) continue;
    let d = Math.atan2(mx, mz) - ourAng;
    d = ((d + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    const gap = Math.abs(d);
    if (gap < closestGap) {
      closestGap = gap;
      closest = d;
    }
  }
  if (closest === null) return h._strafeSide; // nothing to dodge
  // We sit `closest` radians from the mate (sign = which side). Push
  // further that way: probe both tangent speeds for the sign of dθ/dt
  // that increases |gap|.
  const desired = closest >= 0 ? 1 : -1; // further positive / negative
  const dist = Math.hypot(px, pz) || 1;
  const dirX = -px / dist; // husk→player unit (matches Husk's dir convention)
  const dirZ = -pz / dist;
  // θ = atan2(x, z) around the player → θ̇ = (vx·z − vz·x) / r²
  const thetaDot = (vx, vz) => (vx * pz - vz * px) / (dist * dist);
  const sidePlus = thetaDot(-dirZ, dirX);   // tangential with side +1
  const sideMinus = thetaDot(dirZ, -dirX);  // tangential with side -1
  if (Math.sign(sidePlus) === desired && Math.abs(sidePlus) > 1e-5) return 1;
  if (Math.sign(sideMinus) === desired && Math.abs(sideMinus) > 1e-5) return -1;
  return h._strafeSide;
}

/**
 * Gate for starting a WINDUP. `waitedT` is how long h has been
 * blocked this approach (Husk accumulates it). Returns true when h
 * may commit right now.
 *
 * Rules, in order:
 *   1. Capacity — someone else is already swinging in enough lanes.
 *   2. Lane conflict — same angle as an active swinger (wait/circle).
 *   3. Bypasses — point-blank danger, estus punish, or the anti-
 *      deadlock wait cap always win.
 */
export function canCommit(h, pack, dist, waitedT) {
  const cfg = h.cfg;
  const player = h._player || null;
  // Bypasses first — politeness must never cost the player a punish
  // window or freeze the pack (soft-lock: everyone circles, nobody hits).
  const pointBlank = dist < cfg.attackRange * 0.75;
  const estus = player && player.state === 'healing' && dist < cfg.aggroRange;
  if (pointBlank || estus) return true;
  if (waitedT > 1.2) return true; // hold-time relaxation: one gets through
  const cap = commitCapacity(pack.length);
  if (othersInFlight(h, pack) >= cap) return false;
  if (player && laneConflicts(h, pack, player)) return false;
  return true;
}

/**
 * Distance-scaled wake delay: how long until an alerted husk
 * actually commits to the chase. Far packmates notice later (the
 * scream has to travel); near ones almost instantly. Deterministic
 * per call site + a small random so wakes ripple instead of ticking
 * in lockstep.
 */
export function wakeDelay(h) {
  // Distance from the nearest ALREADY-engaged packmate ≈ propagation
  // distance (the screamer is wherever the fight is).
  let nearest = Infinity;
  for (const m of registry) {
    if (m === h || m.dead || m.isMiniBoss !== h.isMiniBoss) continue;
    if (m.state === EnemyState.IDLE || m.state === EnemyState.DEAD) continue;
    const dx = m.position.x - h.position.x;
    const dz = m.position.z - h.position.z;
    const d = Math.hypot(dx, dz);
    if (d < nearest) nearest = d;
  }
  if (!isFinite(nearest)) nearest = 8;
  return Math.min(0.75, 0.1 + nearest * 0.045) + Math.random() * 0.18;
}

/**
 * Are any packmates already winding up a cast/leap? Used to keep
 * big one-shot telegraphs (hexer bolts, stalker leaps) from
 * resolving in the same frame across a pack.
 */
export function packTelegraphing(h, pack, flag) {
  for (const m of pack) {
    if (m === h || m.dead) continue;
    if (m.state === EnemyState.WINDUP && m[flag]) return true;
  }
  return false;
}

/** Any packmate casting right now (hexer ranged budget = 1 at a time). */
export function packCasting(h, pack) {
  for (const m of pack) {
    if (m === h || m.dead) continue;
    if (m._cast && (m.state === EnemyState.WINDUP || m.state === EnemyState.STRIKE)) return true;
  }
  return false;
}
