/* ============================================================
   Collision helpers — deterministic circle resolution
   shared by the player and every enemy entity.
   ============================================================ */

/** Push a position out of static circle colliders and clamp to the arena. */
export function resolveCircleColliders(position, radius, colliders, arenaRadius) {
  for (const c of colliders) {
    const dx = position.x - c.x;
    const dz = position.z - c.z;
    const min = radius + c.r;
    const d2 = dx * dx + dz * dz;
    if (d2 < min * min && d2 > 1e-6) {
      const d = Math.sqrt(d2);
      position.x = c.x + (dx / d) * min;
      position.z = c.z + (dz / d) * min;
    }
  }
  const dist = Math.hypot(position.x, position.z);
  if (dist > arenaRadius) {
    const s = arenaRadius / dist;
    position.x *= s;
    position.z *= s;
  }
}

/**
 * Sub-stepped movement sweep — ADDITIVE helper; resolveCircleColliders
 * above is untouched and keeps its exact contract.
 *
 * The player controller used to translate by a full frame's delta and
 * resolve once at the end. At sprint/dodge speeds (and with clustered
 * curved colliders) a single big step can land deep inside a collider
 * and get shoved out sideways in one pop — the visible "wall hiccup"
 * when hugging geometry, and a theoretical tunnel on any future fast
 * move. Stepping the same delta in ≤0.28 m slices and resolving after
 * each slice makes wall contact a continuous slide instead.
 *
 * Only the player uses this (enemies keep the single-shot resolve in
 * their own update loops), so the cost is one small loop per frame.
 */
export function sweepCircle(position, dx, dz, radius, colliders, arenaRadius) {
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-6) {
    resolveCircleColliders(position, radius, colliders, arenaRadius);
    return;
  }
  const steps = Math.min(8, Math.max(1, Math.ceil(dist / 0.28)));
  const sx = dx / steps;
  const sz = dz / steps;
  for (let i = 0; i < steps; i += 1) {
    position.x += sx;
    position.z += sz;
    resolveCircleColliders(position, radius, colliders, arenaRadius);
  }
}

/** Push two entities apart so bodies never overlap (static, equal split). */
export function separateCircles(posA, radiusA, posB, radiusB) {
  const dx = posB.x - posA.x;
  const dz = posB.z - posA.z;
  const min = radiusA + radiusB;
  const d2 = dx * dx + dz * dz;
  if (d2 >= min * min || d2 < 1e-8) return;
  const d = Math.sqrt(d2);
  const overlap = (min - d) / 2;
  const nx = dx / d;
  const nz = dz / d;
  posA.x -= nx * overlap;
  posA.z -= nz * overlap;
  posB.x += nx * overlap;
  posB.z += nz * overlap;
}
