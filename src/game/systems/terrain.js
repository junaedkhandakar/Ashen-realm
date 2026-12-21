/* ============================================================
   terrainHeight(x, z) — the analytic heightfield of the Ashen
   Realm. Pure, deterministic, CONFIG-tunable:

     • rolling hills (±hillAmp), valleys resting on the base plane, over open ground
     • real mountains along CONFIG.terrain.cliffLines, cut by a
       walkable pass dip at each line's gapAt
     • a perimeter bowl lifting the wall line into a skirt
     • flattened gameplay corridors: spawn yard, plaza, sanctum
       precinct, every guardian arena, and the road network

   The ground mesh is displaced by this same function, and every
   entity samples it each frame — so what you see is what you
   stand on. Returns metres above the base plane (>= 0).
   ============================================================ */

import { CONFIG } from '../config.js';

function segDist(x, z, x1, z1, x2, z2) {
  const vx = x2 - x1;
  const vz = z2 - z1;
  const len2 = vx * vx + vz * vz || 1;
  let t = ((x - x1) * vx + (z - z1) * vz) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = x - (x1 + vx * t);
  const dz = z - (z1 + vz * t);
  return { d: Math.hypot(dx, dz), t };
}

/* Road centrelines (spine + guardian spurs) — mirrors the SceneBuilder
   roadSegments so corridors flatten identically wherever queried. */
let _roads = null;
function roadSegments() {
  if (_roads) return _roads;
  const spawn = CONFIG.world.spawn;
  const gateZ = CONFIG.boss.sanctumGateZ;
  _roads = [{ x1: spawn.x, z1: spawn.z, x2: 0, z2: gateZ }];
  for (const g of CONFIG.guardians) {
    _roads.push({ x1: 0, z1: 0, x2: g.x, z2: g.z });
  }
  return _roads;
}

export function terrainHeight(x, z) {
  const T = CONFIG.terrain;
  const R = T.relief;

  // 1. Rolling hills — a strictly positive swell (each wave ∈ [-1,1],
  //    rescaled to [0,1]) so valleys rest ON the base plane instead of
  //    clipping flat, and crests reach hillAmp. Two broad frequencies
  //    plus a tighter cross-swell so relief reads at walking distance.
  const w1 = Math.sin(x * R.hillFreq + 1.3) * Math.cos(z * R.hillFreq * 0.81 - 0.7);
  const w2 = Math.sin((x + z) * R.hillFreq * 0.45 + 2.1);
  const w3 = Math.sin(x * R.detailFreq + 0.6) * Math.cos(z * R.detailFreq * 1.13 - 2.0);
  let h = (((w1 + 0.55 * w2 + 0.35 * w3) + 1.9) / 3.8) * R.hillAmp;

  // 2. Ridge mountains along the cliffLines, pass dips cut to base level.
  for (const L of T.cliffLines) {
    const { d, t } = segDist(x, z, L.x1, L.z1, L.x2, L.z2);
    if (d > R.ridgeWidth * 4) continue;
    const cut =
      L.gapAt != null
        ? Math.exp(-((t - L.gapAt) * (t - L.gapAt)) / (2 * R.passSigma * R.passSigma))
        : 0;
    h += R.ridgeHeight * (1 - cut) * Math.exp(-(d * d) / (2 * R.ridgeWidth * R.ridgeWidth));
  }

  // 3. Perimeter bowl — wall line rides a mountain skirt, fading back
  //    outside the wall so distant sky props keep their horizon.
  const r = Math.hypot(x, z);
  if (r > R.bowlStart) {
    const up = Math.min(1, (r - R.bowlStart) / (R.bowlEnd - R.bowlStart));
    const down =
      r > R.bowlEnd ? Math.max(0, 1 - (r - R.bowlEnd) / (R.bowlFade - R.bowlEnd)) : 1;
    h += R.bowlHeight * up * up * down;
  }

  // 4. Flatten gameplay corridors (strongest anchor wins). Each anchor is
  //    `{ core, r }`: fully flat out to `core` (the flat quads live there),
  //    quadratic blend back to full relief by `r`.
  let flat = 0;
  const consider = (d, f) => {
    if (d >= f.r) return;
    let k;
    if (d <= f.core) k = 1;
    else {
      const u = (d - f.core) / (f.r - f.core);
      k = 1 - u * u;
    }
    if (k > flat) flat = k;
  };
  const F = R.flatten;
  consider(Math.hypot(x - CONFIG.world.spawn.x, z - CONFIG.world.spawn.z), F.spawn);
  consider(Math.hypot(x, z), F.plaza);
  consider(Math.hypot(x, z + 146), F.sanctum); // throne precinct centre
  for (const g of CONFIG.guardians) {
    consider(Math.hypot(x - g.x, z - g.z), F.arena);
  }
  const roads = roadSegments();
  let roadD = Infinity;
  for (let i = 0; i < roads.length; i += 1) {
    const s = roads[i];
    const { d } = segDist(x, z, s.x1, s.z1, s.x2, s.z2);
    if (d < roadD) roadD = d;
  }
  consider(roadD, F.road);

  h *= 1 - flat;
  return Math.max(0, h);
}
