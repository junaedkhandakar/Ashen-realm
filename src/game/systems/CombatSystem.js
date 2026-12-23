/* ============================================================
   CombatSystem — spatial melee hit resolution with individual targeting.
   Fixes multi-hit bug:
     • Sorts candidates by distance from attacker.
     • Light attacks hit only the single closest target in the cone.
     • Heavy attacks / Plunges hit up to 2 closest targets in range.
     • Evaluates true cylindrical hitbox radii per entity.
      • candidatesInCone() exposes the same cone query non-destructively for
        critical-openings (riposte / backstab) spatial checks.
   ============================================================ */

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export class CombatSystem {
  constructor() {
    this.targets = []; // entities exposing position, radius, takeDamage, dead
  }

  addTarget(entity) {
    if (!this.targets.includes(entity)) this.targets.push(entity);
  }

  removeTarget(entity) {
    const i = this.targets.indexOf(entity);
    if (i !== -1) this.targets.splice(i, 1);
  }

  clear() {
    this.targets.length = 0;
  }

  /**
   * Sample melee strike against targets.
   * Light attacks hit max 1 target (closest).
   * Heavy / Plunge attacks hit max 2 targets.
   *
   * @param {Object} attacker - { position, facing, radius }
   * @param {Object} def - { range, arc, damage, knockback, maxTargets }
   */
  sampleMelee(attacker, def) {
    const maxTargets = def.maxTargets || (def.damage >= 35 ? 2 : 1);
    const fx = Math.sin(attacker.facing);
    const fz = Math.cos(attacker.facing);

    // Collect all valid candidates inside the strike cone
    const candidates = [];

    for (const target of this.targets) {
      if (target.dead || target === attacker) continue;

      const dx = target.position.x - attacker.position.x;
      const dz = target.position.z - attacker.position.z;
      const dist = Math.hypot(dx, dz);
      const reach = def.range + (target.radius || 0.6);

      // Outside physical reach
      if (dist > reach) continue;

      // Arc cone check — point-blank body overlap always connects
      const touching = dist <= (attacker.radius || 0.55) + (target.radius || 0.6) + 0.1;
      if (!touching && dist > 1e-4) {
        const cosAngle = clamp((dx * fx + dz * fz) / dist, -1, 1);
        const angle = Math.acos(cosAngle);
        if (angle > def.arc) continue;
      }

      candidates.push({
        target,
        dist,
        dx,
        dz,
      });
    }

    // Sort by distance so the closest adversary in front is hit first!
    candidates.sort((a, b) => a.dist - b.dist);

    const hits = [];
    const hitCount = Math.min(candidates.length, maxTargets);

    for (let i = 0; i < hitCount; i += 1) {
      const c = candidates[i];
      const invDist = c.dist > 1e-4 ? 1 / c.dist : 1;
      hits.push({
        target: c.target,
        dirX: c.dx * invDist,
        dirZ: c.dz * invDist,
        // Distance to the target's center at contact — lets the Player scale
        // crit/finisher damage by reach and re-validate a riposte that the
        // target tried to shuffle out of during the windup.
        dist: c.dist,
      });
    }

    return hits;
  }

  /**
   * Non-destructive cone query: every living target inside the strike cone,
   * sorted closest-first. Used by the critical-openings pass (riposte /
   * backstab) to ask "who is in range and at what angle" WITHOUT resolving a
   * hit or respecting maxTargets — pure spatial information, additive so
   * sampleMelee keeps its single-target light-attack invariant untouched.
   *
   * @param {Object} attacker - { position, facing, radius }
   * @param {Object} def - { range, arc }
   * @returns {Array<{target, dist, dx, dz, dirX, dirZ}>} sorted by dist ascending
   */
  candidatesInCone(attacker, def) {
    const fx = Math.sin(attacker.facing);
    const fz = Math.cos(attacker.facing);
    const out = [];

    for (const target of this.targets) {
      if (target.dead || target === attacker) continue;

      const dx = target.position.x - attacker.position.x;
      const dz = target.position.z - attacker.position.z;
      const dist = Math.hypot(dx, dz);
      const reach = def.range + (target.radius || 0.6);
      if (dist > reach) continue;

      // Same point-blank bypass as sampleMelee: body overlap always counts.
      const touching = dist <= (attacker.radius || 0.55) + (target.radius || 0.6) + 0.1;
      if (!touching && dist > 1e-4) {
        const cosAngle = clamp((dx * fx + dz * fz) / dist, -1, 1);
        if (Math.acos(cosAngle) > def.arc) continue;
      }

      const invDist = dist > 1e-4 ? 1 / dist : 1;
      out.push({
        target,
        dist,
        dx,
        dz,
        dirX: dx * invDist,
        dirZ: dz * invDist,
      });
    }

    out.sort((a, b) => a.dist - b.dist);
    return out;
  }
}
