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
