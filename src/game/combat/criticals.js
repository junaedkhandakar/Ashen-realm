/* ============================================================
   Criticals — riposte & backstab opening detection.

   Souls rule: the reward is POSITIONAL. A riposte needs the foe
   staggered and facing you; a backstab needs its back turned. The
   opening is sampled when the swing STARTS (that picks the move's
   damage, timing and pose), then re-validated when the blade
   LANDS — a foe that recovers, turns or starts a poised attack in
   between only takes the normal hit, so crits stay honest.

   Target states come from the shared EnemyState/BossState enums
   ('hit' | 'windup' | 'strike' | …) and every combat entity
   exposes { position, facing, state, stateT, dead, radius }.
   ============================================================ */

import { CRIT } from './moves.js';

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/** Unit dot of the target's forward axis toward the player (-1 = back to you). */
function facingTowardPlayer(target, player) {
  const tx = Math.sin(target.facing ?? 0);
  const tz = Math.cos(target.facing ?? 0);
  const px = player.position.x - target.position.x;
  const pz = player.position.z - target.position.z;
  const l = Math.hypot(px, pz);
  if (l < 1e-4) return 1; // inside the body: treat as facing you
  return clamp((tx * px + tz * pz) / l, -1, 1);
}

/** True while the foe is visibly staggered (its 'hit' state). */
function isStaggered(target) {
  return target.state === 'hit';
}

/**
 * Scan for a critical opening in front of the attacker.
 * @param {Object} player - { position, facing, radius }
 * @param {Object|null} combat - CombatSystem (exposes .targets)
 * @returns {{target:Object, kind:'riposte'|'backstab', dist:number}|null}
 */
export function findCriticalOpening(player, combat) {
  if (!combat || !Array.isArray(combat.targets)) return null;
  const fx = Math.sin(player.facing);
  const fz = Math.cos(player.facing);
  let best = null;

  for (const t of combat.targets) {
    if (!t || t.dead || t === player || !t.position) continue;
    const dx = t.position.x - player.position.x;
    const dz = t.position.z - player.position.z;
    const d = Math.hypot(dx, dz);
    if (d > CRIT.scanRange + (t.radius || 0.6)) continue;

    // Must be inside the swing cone (point-blank overlap always counts).
    const touching = d <= (player.radius || 0.55) + (t.radius || 0.6) + 0.1;
    if (!touching && d > 1e-4) {
      const angle = Math.acos(clamp((dx * fx + dz * fz) / d, -1, 1));
      if (angle > CRIT.riposte.arc + 0.15) continue;
    }

    const face = facingTowardPlayer(t, player);
    let kind = null;
    if (face <= CRIT.backDot) kind = 'backstab';            // their back is to you
    else if (isStaggered(t) && face >= CRIT.frontDot) kind = 'riposte'; // reeling, open

    if (kind && (!best || d < best.dist)) best = { target: t, kind, dist: d };
  }
  return best;
}

/**
 * Re-test the opening at blade contact.
 * Backstabs need the back to still be turned; ripostes need the
 * stagger to still be legible — 'hit', or the first CRIT.grace
 * seconds of the recovery that follows it, unless the foe has
 * already begun a poised attack (windup/strike never yields).
 */
export function validateCritical(target, kind, player) {
  if (!target || target.dead || !player) return false;
  if (kind === 'backstab') return facingTowardPlayer(target, player) < CRIT.backValidate;
  if (target.state === 'hit') return true;
  if (target.state === 'windup' || target.state === 'strike') return false; // poise
  return (target.stateT ?? 0) < CRIT.grace;
}
