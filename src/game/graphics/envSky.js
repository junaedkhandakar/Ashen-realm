/* ============================================================
   envSky — procedural equirectangular night-sky reflection map.

   The project budget is "everything procedural or from public/models",
   so instead of an IBL cube probe (which would need a baked HDR file)
   we paint a small 2-D panorama of the same night sky the camera sees
   and let StandardMaterial sample it with
   Texture.EQUIRECTANGULAR_MODE. That mode runs the REAL reflect()
   direction through the equirect lookup (computeEquirectangularCoords
   → atan2(r.z, r.x) / acos(r.y)), so wet flagstones, puddles and the
   polished parts of the masonry pick up a plausible sky — including a
   glint in the moon's direction — for the cost of one shared texture.

   ---- Canvas orientation (this is the part that is easy to get wrong) ----
   babylonKit.canvasTexture() uploads with update(false), i.e. NO
   UNPACK_FLIP_Y, so texture v = 0 is the CANVAS TOP row.

   The default.fragment shader then applies `coords.y = 1.0 - coords.y`
   on top of t = acos(r.y)/π, so the FINAL sample coordinate is

       v = 1 - acos(r.y)/π      v = 1 → zenith, v = 0 → nadir

   which means: ZENITH IS PAINTED AT THE BOTTOM OF THE CANVAS and the
   nadir (ground bounce) at the top, with the horizon exactly at the
   mid-line. u = atan2(z, x)/(2π) + 0.5, so +X is u = 0.5, +Z is
   u = 0.75, -X is u = 0.0/1.0.

   The moon sits at world (-110, 130, -220):
       u = atan2(-220, -110)/2π + 0.5 ≈ 0.176
       elevation = asin(130 / 278.2)  → v = 0.5 + elev/π ≈ 0.655
   so the reflected disc is painted at canvas (0.176·W, 0.655·H).
   ============================================================ */

import { Texture } from '@babylonjs/core';
import { canvasTexture } from '../core/babylonKit.js';

/* Moon direction mirrored from SceneBuilder's `moon` mesh — keep the two
   in sync if the moon ever moves (single constant, both files read it). */
export const MOON_DIRECTION = { x: -110, y: 130, z: -220 };

/** u of a world direction on the equirect map (Babylon's own formula). */
function directionToU(x, z) {
  return Math.atan2(z, x) / (Math.PI * 2) + 0.5;
}

/** v of a world direction (after the shader's `1 - acos(y)/π` flip). */
function directionToV(x, y, z) {
  const len = Math.hypot(x, y, z) || 1;
  return 0.5 + Math.asin(y / len) / Math.PI;
}

/** Paint the panorama. Returns a fresh <canvas>; never touches the DOM tree. */
function paintEnvCanvas(w = 1024, h = 512) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');

  /* Vertical band gradient — BOTTOM of the canvas is the zenith. The
     horizon stop echoes CONFIG.arena.fogColor (0x0e1526) so the reflected
     sky matches the fog the geometry actually fades into. */
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0.00, '#06080f');   // nadir — dark ground bounce
  g.addColorStop(0.30, '#080d18');
  g.addColorStop(0.46, '#131f36');   // just below the horizon line
  g.addColorStop(0.50, '#1d2e4c');   // horizon haze (brightest band)
  g.addColorStop(0.54, '#16233c');
  g.addColorStop(0.72, '#080e1a');
  g.addColorStop(1.00, '#04060c');   // zenith — near-black sapphire
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  /* Uneven warm glow along the horizon: the courtyard is ringed with
     braziers and bonfires, and their light scatters into the mist. A
     plain straight band reads as a gradient test — modulate it. */
  for (let i = 0; i < 7; i += 1) {
    const cx = ((i * 0.148 + 0.06) % 1) * w;
    const r = w * (0.06 + (i % 3) * 0.025);
    const grad = ctx.createRadialGradient(cx, h * 0.5, 0, cx, h * 0.5, r);
    grad.addColorStop(0, 'rgba(255, 146, 66, 0.16)');
    grad.addColorStop(1, 'rgba(255, 146, 66, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(cx - r, h * 0.5 - r, r * 2, r);
  }

  /* Milky-way dust band — mirrors the 17°-elevation band baked into the
     visible sky dome (createSkyGradientCanvas), so reflections show the
     same structure the player can see overhead. */
  for (let i = 0; i < 46; i += 1) {
    const x = Math.random() * w;
    const y = h * 0.5 - h * (17 / 180) + (Math.random() - 0.5) * h * 0.16;
    const r = 14 + Math.random() * 44;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(125,148,200,${0.03 + Math.random() * 0.05})`);
    grad.addColorStop(1, 'rgba(125,148,200,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  /* The moon. Core disc at the geometric radius (16u at 278u ≈ 3.3°)
     plus a soft halo — this is the blob wet ground reflects as a glint.
     Drawn 3× across the u-seam only if it straddles it (u ≈ 0.18 does
     not, so one pass here, but the wrap-safe loop costs nothing). */
  const mu = directionToU(MOON_DIRECTION.x, MOON_DIRECTION.z);
  const mv = directionToV(MOON_DIRECTION.x, MOON_DIRECTION.y, MOON_DIRECTION.z);
  const mx = mu * w;
  const my = mv * h;   // v = y/h because update(false) leaves v0 at canvas top
  for (const ox of [-w, 0, w]) {
    const halo = ctx.createRadialGradient(mx + ox, my, 0, mx + ox, my, 74);
    halo.addColorStop(0, 'rgba(214, 228, 255, 0.55)');
    halo.addColorStop(0.22, 'rgba(176, 200, 245, 0.20)');
    halo.addColorStop(1, 'rgba(150, 180, 235, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(mx + ox - 74, my - 74, 148, 148);

    const disc = ctx.createRadialGradient(mx + ox, my, 0, mx + ox, my, 13);
    disc.addColorStop(0, 'rgba(245, 249, 255, 1)');
    disc.addColorStop(0.62, 'rgba(232, 240, 255, 0.95)');
    disc.addColorStop(1, 'rgba(210, 226, 255, 0)');
    ctx.fillStyle = disc;
    ctx.fillRect(mx + ox - 13, my - 13, 26, 26);
  }

  return c;
}

/**
 * Build (or rebuild) the shared equirect reflection texture.
 * Registered on the scene's texture list by DynamicTexture, so
 * scene.dispose() releases it — no extra owner to track.
 * @param {string} name texture name (helps debugging in the inspector)
 */
export function createEnvReflectionTexture(name = 'envSkyReflection') {
  const tex = canvasTexture(paintEnvCanvas(), { uRepeat: 1, vRepeat: 1, anisotropic: 4 });
  tex.name = name;
  // Equirectangular = proper reflect() direction. FIXED_EQUIRECTANGULAR
  // would sample by the raw VERTEX direction instead, which is wrong for
  // reflections (it ignores the surface normal entirely).
  tex.coordinatesMode = Texture.EQUIRECTANGULAR_MODE;
  // u wraps across the atan2 seam; v must NOT wrap (zenith → nadir).
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  tex.hasAlpha = false;
  return tex;
}
