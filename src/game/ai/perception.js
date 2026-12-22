/* ============================================================
   AI — Perception (sight / hearing / line-of-sight / memory).
   Owned by agent:ashen-ai. Pure functions over entity state so
   Husk.js (and any future brain) can share one sensory model:

     • Sight   — distance + facing cone (fov) + rear-flank reveal
                 at close range, gated by a segment/collider LOS
                 test so cliffs and ridge rocks actually block eyes.
     • Hearing — player-state noise radii (sprinting footsteps,
                 swing whoosh, dodge roll, estus gulp are LOUD),
                 reduced through walls but never requires LOS.
     • Memory  — last-known position with a decay timer: a husk
                 that loses LOS hunts the spot it last saw you,
                 not your live position (souls-style search).

   Everything is deterministic given (entity, player, dt) — no
   scene queries beyond the static collider list Engine already
   hands every entity.
   ============================================================ */

import { PlayerState } from '../config.js';

/* ---- Static helpers ---- */

/**
 * Does the segment (x1,z1)→(x2,z2) cross a sight-blocking collider?
 * Only big geometry blocks sight (r ≥ minR): crates and braziers are
 * low/porous and pretending a 0.9m brazier hides a 1.6m husk reads
 * as bugs, while ridge rocks (r 2–6.4) genuinely occlude.
 * Segment vs circle: closest point on the segment to the circle
 * centre must land inside the radius.
 */
export function segmentBlocked(x1, z1, x2, z2, colliders, minR = 2.0) {
  if (!colliders || !colliders.length) return false;
  const dx = x2 - x1;
  const dz = z2 - z1;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-8) return false;
  for (const c of colliders) {
    const r = (c.r || 0);
    if (r < minR) continue;
    // Parameter t of the closest point on the segment to c, clamped 0..1
    let t = ((c.x - x1) * dx + (c.z - z1) * dz) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const px = x1 + dx * t;
    const pz = z1 + dz * t;
    const ox = c.x - px;
    const oz = c.z - pz;
    if (ox * ox + oz * oz < r * r) return true;
  }
  return false;
}

/** LOS convenience wrapper (entity-shaped arguments). */
export function hasLineOfSight(h, tx, tz) {
  return !segmentBlocked(
    h.position.x, h.position.z, tx, tz,
    h.colliders, 2.0,
  );
}

/**
 * Can h see the point (tx,tz)?
 *   • within sight metres (ai.sight),
 *   • inside the fov cone centred on h.facing — OR inside the rear
 *     reveal radius (ai.rear): standing on a husk's blind spot at
 *     arm's length must still trigger self-defence, otherwise
 *     backstabs go unopposed forever,
 *   • with line of sight.
 */
export function canSeePoint(h, tx, tz) {
  const dx = tx - h.position.x;
  const dz = tz - h.position.z;
  const dist = Math.hypot(dx, dz);
  const sight = h.ai?.sight ?? 15;
  if (dist > sight) return false;
  // Rear reveal — close enough that touch/sound sells the presence.
  if (dist <= (h.ai?.rear ?? 3.2)) return hasLineOfSight(h, tx, tz);
  if (dist > 1e-4) {
    const ang = Math.atan2(dx, dz);            // direction to target
    let d = Math.abs(ang - h.facing) % (Math.PI * 2);
    if (d > Math.PI) d = Math.PI * 2 - d;
    if (d > (h.ai?.fov ?? 1.95) * 0.5) return false;
  }
  return hasLineOfSight(h, tx, tz);
}

/** Sight test against the live player entity. */
export function canSeePlayer(h, player) {
  return canSeePoint(h, player.position.x, player.position.z);
}

/**
 * Acoustic radius of the player's current action (metres).
 * Souls-style: movement is quiet, committed actions scream. A
 * sprinting player is audible around corners; the estus gulp is
 * audible across an arena (that's what makes heal-punish fair).
 */
export function noiseRadius(player) {
  let r = 5.5; // idle walking breath/footfall floor
  switch (player.state) {
    case PlayerState.MOVING: r = 7; break;
    case PlayerState.ATTACKING: r = 12; break;   // blade whoosh
    case PlayerState.DODGING: r = 9.5; break;   // roll armour clatter
    case PlayerState.JUMPING: r = 11; break;
    case PlayerState.HEALING: r = 17; break;    // estus gulp — never silent
    default: break;                             // idle / dead → floor radius
  }
  if (player._sprinting) r = Math.max(r, 14.5); // sprinting footsteps
  return r;
}

/**
 * Does h hear the player right now? Hearing ignores the cone (ears
 * work backwards) but a wall between halves the effective radius —
 * you can hear a sprint through one thin door, not through a ridge.
 */
export function hearsPlayer(h, player) {
  const dx = player.position.x - h.position.x;
  const dz = player.position.z - h.position.z;
  const dist = Math.hypot(dx, dz);
  let r = noiseRadius(player) * (h.ai?.hearMul ?? 1);
  if (segmentBlocked(h.position.x, h.position.z, player.position.x, player.position.z, h.colliders, 2.0)) {
    r *= 0.55;
  }
  return dist <= r;
}

/**
 * Advance the entity's sensory memory for one frame.
 * Writes h._mem = { x, z, t } (t = seconds since last confirmed
 * sighting; Infinity when nothing was ever seen) and flips
 * h._aware while a sighting or sound is live.
 * Returns true when the entity has a fresh reason to hunt.
 */
export function updatePerception(h, player, dt) {
  if (!h._mem) h._mem = { x: null, z: null, t: Infinity };
  const seen = canSeePlayer(h, player);
  const heard = hearsPlayer(h, player);
  if (seen) {
    h._mem.x = player.position.x;
    h._mem.z = player.position.z;
    h._mem.t = 0;
  } else if (h._mem.x !== null) {
    h._mem.t += dt; // memory decays only while unseen
  }
  // Sound refreshes the SEARCH POINT (not a sighting): you heard them
  // *somewhere* — keep last-known if we have one, else track the noise.
  if (!seen && heard && h._mem.x === null) {
    h._mem.x = player.position.x;
    h._mem.z = player.position.z;
    h._mem.t = 0;
  }
  const memoryLife = h.ai?.memory ?? 6;
  const fresh = h._mem.x !== null && h._mem.t <= memoryLife;
  h._aware = seen || heard || fresh;
  h._seenPlayer = seen;
  return h._aware;
}

/** True while memory is expired — the entity should give up and reset. */
export function memoryExpired(h) {
  return !h._mem || h._mem.x === null || h._mem.t > (h.ai?.memory ?? 6);
}
