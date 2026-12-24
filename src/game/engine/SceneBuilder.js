/* ============================================================
   SceneBuilder — ruined gothic castle courtyard.
   Procedural flagstone paver tiles, majestic silver moonlight,
   warm glowing braziers, and atmospheric castle architecture.
   ============================================================ */

import {
  Scene, Mesh, TransformNode, Vector3, Color3, Color4, VertexData, Matrix, Quaternion,
  MeshBuilder, HemisphericLight, DirectionalLight, PointLight, Engine,
} from '@babylonjs/core';
import {
  standardMat, unlitMat, canvasTexture, hexToColor3, color3ToHex, setEmissive,
  meshFromArrays, instanceField, instanceMatrixAt, randRange, hslColor3,
  applyEnvReflection, glowDotTexture,
} from '../core/babylonKit.js';
import { createEnvReflectionTexture } from '../graphics/envSky.js';
import { CONFIG } from '../config.js';
import { terrainHeight } from '../systems/terrain.js';

/* ---- Babylon geometry option helpers (radii → diameters, sane defaults).
   The old Three code passed radii positionally; these restore that shape so
   every call site stays a faithful 1:1 port. ---- */
const cyl = (rt, rb, h, seg = 16) => ({ diameterTop: rt * 2, diameterBottom: rb * 2, height: h, tessellation: seg });
const cone = (r, h, seg = 12) => ({ diameterTop: 0, diameterBottom: r * 2, height: h, tessellation: seg });
const box = (w, h, d) => ({ width: w, height: h, depth: d });
const sph = (r, seg = 12) => ({ diameter: r * 2, segments: seg });
const disc = (r, seg = 32) => ({ radius: r, tessellation: seg });
const plane = (w, h) => ({ width: w, height: h });
const ring = (ri, ro, seg = 24) => ({ innerRadius: ri, outerRadius: ro, tessellation: seg });
const dodeca = (r) => ({ type: 2, size: r });   // type 2 = dodecahedron

/**
 * Flat annulus — Three RingGeometry equivalent (Babylon has no CreateRing).
 * Lies in the XY plane with its front face toward -Z at rest, matching
 * CreateDisc/CreatePlane, so `rotation.x = Math.PI / 2` lays it flat facing up.
 */
function ringGeo(name, ri, ro, tess, scene) {
  const N = Math.max(3, tess | 0);
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= N; i += 1) {
    const a = (i / N) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    positions.push(c * ri, s * ri, 0, c * ro, s * ro, 0);
    normals.push(0, 0, -1, 0, 0, -1);
    uvs.push(0.5 + c * 0.5, 0.5 + s * 0.5, 0.5 + c, 0.5 + s);
  }
  for (let i = 0; i < N; i += 1) {
    const b = i * 2;
    indices.push(b, b + 3, b + 1, b, b + 2, b + 3);
  }
  const mesh = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = positions; vd.normals = normals; vd.uvs = uvs; vd.indices = indices;
  vd.applyToMesh(mesh, false);
  return mesh;
}

/* ---- Procedural sky painters (100% canvas, no assets) ---- */

/** Vertical night gradient for the sky dome (top of canvas = zenith), with
    the milky-way dust band baked in at ~17° elevation. Blobs are drawn 3×3
    across the u-seam so the texture wraps without a visible join. */
function createSkyGradientCanvas() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0.0, '#04060c');   // zenith — near-black sapphire
  g.addColorStop(0.45, '#0a1020');
  g.addColorStop(0.72, '#132039');   // horizon haze, echoes arena.fogColor
  g.addColorStop(1.0, '#0d1526');   // nadir blends into the mist
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 512);
  // Milky-way dust — soft pale-blue star clouds along a band just above the
  // horizon (y≈414/512 ≈ 17° elevation, where the old standalone plane sat).
  for (let i = 0; i < 64; i += 1) {
    const x = rand(0, 512);
    const y = 414 + rand(-58, 58);
    const r = rand(16, 58);
    const a = rand(0.04, 0.10);
    for (const ox of [-512, 0, 512]) {
      const grad = ctx.createRadialGradient(x + ox, y, 0, x + ox, y, r);
      grad.addColorStop(0, `rgba(125,148,200,${a})`);
      grad.addColorStop(1, 'rgba(125,148,200,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(x + ox - r, y - r, r * 2, r * 2);
    }
  }
  return c;
}

/** Radial glow sprite for the moon halo discs — soft edge so they read as
    atmosphere, not hard-edged plates against the night sky. */
function createHaloCanvas() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.35)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  return c;
}

const STONE = 0x54627d;
const STONE_DARK = 0x3a455a;
const WOOD = 0x342e26;
const RUNE = 0x6b6fd0;          // muted arcane indigo (was arcade blue)
const FIRE_ORANGE = 0xff6a1a;   // deep ember orange (was pumpkin orange)

function rand(min, max) {
  return min + Math.random() * (max - min);
}

/* ---- Spec-gloss maps (wet-stone sheen, 100% canvas) --------------------
   StandardMaterial has no PBR roughness, but it does read a
   `specularTexture` as:
       specularColor = tex.rgb          (RGB REPLACES the material colour)
       glossiness    = specularPower * tex.a   (when
                       useGlossinessFromSpecularMapAlpha is on)
   so the canvas paints the material's own specular level as RGB and the
   RELATIVE gloss as alpha: 0.34 base = broad damp sheen (power×0.34),
   damp patches/streaks raise alpha → tight wet highlights that slide over
   the flagstones as the camera moves. gammaSpace = false — this is data,
   not colour (never gamma-decode it). */
function makeGlossMap(spec, opts = {}) {
  const {
    baseAlpha = 0.34, patches = 34, streaks = 24, speckle = 1400,
    name = 'gloss', tintR = 0.92, tintG = 0.97, tintB = 1.12,
  } = opts;
  const s = 512;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d');
  // v scales the material's specular level; b runs cool (moonlit stone).
  const tint = (v, a) => `rgba(${Math.min(255, Math.round(spec * 255 * tintR * v))},`
    + `${Math.min(255, Math.round(spec * 255 * tintG * v))},`
    + `${Math.min(255, Math.round(spec * 255 * tintB * v))},${a})`;

  // Dry baseline — one broad, soft highlight over the whole surface.
  ctx.fillStyle = tint(1, baseAlpha);
  ctx.fillRect(0, 0, s, s);

  // Damp patches: water film = brighter specular AND markedly glossier.
  for (let i = 0; i < patches; i += 1) {
    const x = rand(0, s);
    const y = rand(0, s);
    const r = rand(26, 96);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, tint(rand(1.5, 2.2), rand(0.16, 0.4)));
    g.addColorStop(1, tint(1.8, 0));
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Runoff streaks down the faces — the tight glossy lines that read as
  // "it rained here recently".
  for (let i = 0; i < streaks; i += 1) {
    const x = rand(0, s);
    const y = rand(0, s * 0.72);
    const h = rand(40, 170);
    const w = rand(2, 6);
    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, tint(2.4, 0.38));
    g.addColorStop(1, tint(2.4, 0));
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
  }

  // Micro-facet speckle — tiny glints that shimmer as the camera strafes.
  for (let i = 0; i < speckle; i += 1) {
    ctx.fillStyle = tint(rand(1.4, 3), rand(0.05, 0.2));
    ctx.fillRect(rand(0, s), rand(0, s), 1, 1);
  }

  const tex = canvasTexture(c, { alpha: true });
  tex.name = name;
  tex.gammaSpace = false;   // data map — never gamma-decode
  return tex;
}

/** Wire a gloss map + Fresnel sky reflection onto one StandardMaterial.
 *  `spec` mirrors what standardMat() computed from roughness/metalness so
 *  the map's RGB keeps the material's intended specular brightness (the
 *  map REPLACES specularColor, it does not multiply it). */
function wetStone(mat, envTex, spec, opts = {}) {
  const { power = 48, glossOpts = {}, refl = {}, uv = null } = opts;
  const gloss = makeGlossMap(spec, { name: 'gloss', ...glossOpts });
  // The gloss map tiles at ITS OWN scale — match the material's diffuse
  // wrap so wet patches line up with the stone they belong to.
  if (uv) { gloss.uScale = uv[0]; gloss.vScale = uv[1]; }
  mat.specularTexture = gloss;
  mat.useGlossinessFromSpecularMapAlpha = true;
  mat.specularPower = power;
  applyEnvReflection(mat, { texture: envTex, ...refl });
  return mat;
}

/* ---- Low-poly prop geometry helpers (shared parts, no external deps) ---- */

/**
 * Merge positioned parts into ONE geometry so a whole prop family costs a
 * single draw call. parts: [{ geo (a MeshBuilder options object), x, y, z, rx,
 * ry, rz, sx, sy, sz, color: 0xRRGGBB }]. Returns a descriptor that
 * buildPropField materialises via makeMergedMesh(). When any part carries a
 * colour, a per-vertex RGBA colour stream is emitted so one material still
 * shows wood / bone / stone variation (Babylon has no BufferGeometry.merge, so
 * we bake each part's transform into its vertices and concatenate streams).
 */
function mergeParts(parts) {
  return { parts };
}

/** Build one part mesh (builder options → Mesh) with its transform baked. */
function buildPartMesh(p, scene) {
  const g = p.geo;
  let mesh;
  if (g.diameterTop !== undefined) mesh = MeshBuilder.CreateCylinder('p', g, scene);
  else if (g.diameter !== undefined) mesh = MeshBuilder.CreateSphere('p', g, scene);
  else if (g.tessellation !== undefined && g.radius !== undefined) mesh = MeshBuilder.CreateDisc('p', g, scene);
  else mesh = MeshBuilder.CreateBox('p', g, scene);
  mesh.position.set(p.x || 0, p.y || 0, p.z || 0);
  mesh.rotation.set(p.rx || 0, p.ry || 0, p.rz || 0);
  mesh.scaling.set(p.sx ?? 1, p.sy ?? 1, p.sz ?? 1);
  return mesh;
}

/** Materialise a mergeParts() descriptor into a real Babylon Mesh. */
function makeMergedMesh(scene, descriptor, material, name = 'prop') {
  const { parts } = descriptor;
  const built = [];
  let verts = 0;
  for (const p of parts) {
    const m = buildPartMesh(p, scene);
    m.bakeCurrentTransformIntoVertices();
    const n = m.getTotalVertices();
    verts += n;
    built.push({ m, color: p.color, n });
  }
  const pos = new Float32Array(verts * 3);
  const nor = new Float32Array(verts * 3);
  const uvs = new Float32Array(verts * 2);
  const col = new Float32Array(verts * 4);
  let o = 0;
  for (const b of built) {
    const n = b.n;
    const parr = b.m.getVerticesData('position') || [];
    const narr = b.m.getVerticesData('normal') || [];
    const uarr = b.m.getVerticesData('uv') || [];
    pos.set(parr, o * 3);
    nor.set(narr, o * 3);
    if (uarr.length) uvs.set(uarr, o * 2);
    const hex = b.color;
    const c = hex !== undefined
      ? new Color3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255)
      : new Color3(1, 1, 1);
    for (let i = 0; i < n; i += 1) {
      col[(o + i) * 4] = c.r; col[(o + i) * 4 + 1] = c.g;
      col[(o + i) * 4 + 2] = c.b; col[(o + i) * 4 + 3] = 1;
    }
    b.m.dispose();
    o += n;
  }
  const mesh = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = pos; vd.normals = nor; vd.uvs = uvs; vd.colors = col;
  vd.applyToMesh(mesh, false);
  if (material) {
    mesh.useVertexColors = true;   // VERTEXCOLOR define is gated on the MESH flag
    mesh.material = material;
  }
  return mesh;
}

/** Instance a materialised prop mesh over [{x, z}] with yaw/scale jitter. */
function fillInstances(mesh, spots, _dummy, opts = {}) {
  const { y = 0, scale = [1, 1, 1], scaleJitter = 0 } = opts;
  // First spot drives the source mesh; the rest become instances.
  if (!spots.length) { mesh.setEnabled(false); return; }
  mesh.setEnabled(true);
  // NO alwaysSelectAsActiveMesh anywhere here: every InstancedMesh owns a
  // world-space bounding box derived from its source, so Babylon culls the
  // off-screen ones one by one. The flag used to force the whole 660 m
  // scatter into the render list every frame. World matrices are frozen
  // below, so the boxes are computed once and never re-synced.
  for (let i = 0; i < spots.length; i += 1) {
    const inst = i === 0 ? mesh : mesh.createInstance('pi' + i);
    const p = spots[i];
    inst.position.set(p.x, y + terrainHeight(p.x, p.z), p.z);   // seat on the heightfield
    inst.rotation.y = p.yaw ?? rand(0, Math.PI * 2);
    const j = scaleJitter ? rand(1 - scaleJitter, 1 + scaleJitter) : 1;
    inst.scaling.set(scale[0] * j, scale[1] * j, scale[2] * j);
    inst.isPickable = false;
    inst.freezeWorldMatrix();   // scatter never moves — skip per-frame matrix recompute
    inst.doNotSyncBoundingInfo = true;   // and the box can never change either
  }
}

/** Procedural Dark Medieval Flagstone Paver Texture */
function createFlagstoneTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Deep mortar joints
  ctx.fillStyle = '#101520';
  ctx.fillRect(0, 0, 512, 512);

  // Distinct stone pavers (8x8 grid of dark gothic flagstones)
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const shade = 28 + ((x * 7 + y * 13) % 14);
      ctx.fillStyle = `hsl(222, 18%, ${shade}%)`;
      ctx.fillRect(x * 64 + 4, y * 64 + 4, 56, 56);

      // Stone top bevel highlight
      ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
      ctx.fillRect(x * 64 + 4, y * 64 + 4, 56, 3);

      // Subtle surface mottling
      ctx.fillStyle = 'rgba(0, 0, 0, 0.1)';
      ctx.fillRect(x * 64 + 10, y * 64 + 30, 20, 2);
    }
  }

  const tex = canvasTexture(canvas);
  tex.uScale = 4; tex.vScale = 4;   // plaza disc + ruin patches: pavers land at ~1.1m
  return tex;
}

/**
 * Tangent-space normal map derived from a painted albedo canvas (Sobel on
 * luminance). Bright pixels read as high, dark ones as recessed — so mortar
 * joints, ruts and soil clods catch the moonlight instead of lying flat.
 * Keeps the "procedural textures only" budget: no external image assets.
 * @param {HTMLCanvasElement} src painted albedo canvas (not modified)
 * @param {number} strength bump depth (2..4 reads well under raking moonlight)
 */
function bumpFromCanvas(src, strength = 2.5, opts = {}) {
  // Cache per source canvas — a surface reused at several tiling scales (mud
  // roads, stone pillars) only runs the Sobel pass once.
  if (src._bumpCanvas) return bumpTextureFromBumpCanvas(src._bumpCanvas, opts);

  const w = src.width;
  const h = src.height;
  const data = src.getContext('2d').getImageData(0, 0, w, h).data;
  const height = new Float32Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    const o = i * 4;
    height[i] = (data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114) / 255;
  }
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const octx = out.getContext('2d');
  const img = octx.createImageData(w, h);
  const px = img.data;
  const wx = (v) => (v + w) % w;   // wrapping Sobel — tiles seamlessly
  const wy = (v) => (v + h) % h;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const hl = height[y * w + wx(x - 1)];
      const hr = height[y * w + wx(x + 1)];
      const hu = height[wy(y - 1) * w + x];
      const hd = height[wy(y + 1) * w + x];
      // Surface normal ∝ (-dH/dU, -dH/dV, 1). Textures upload with invertY,
      // so V runs UP the canvas: the V-gradient uses bottom-minus-top rows.
      const nx = (hl - hr) * strength;
      const ny = (hd - hu) * strength;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      const o = (y * w + x) * 4;
      px[o] = (nx * inv * 0.5 + 0.5) * 255;
      px[o + 1] = (ny * inv * 0.5 + 0.5) * 255;
      px[o + 2] = (inv * 0.5 + 0.5) * 255;
      px[o + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  src._bumpCanvas = out;
  return bumpTextureFromBumpCanvas(out, opts);
}

/** Wrap a pre-computed normal-map canvas (repeat variants share one Sobel pass). */
function bumpTextureFromBumpCanvas(bumpCanvas, opts = {}) {
  const tex = canvasTexture(bumpCanvas, opts);
  tex.gammaSpace = false;
  tex._paintCanvas = bumpCanvas;
  return tex;
}

/** Procedural overgrown dead-courtyard ground (ashen moss + dead grass) */
function createGrassTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Dead-grass olive base. The original sat at 17% lightness, where the night
  // rig crushed every painted detail into one black-green wash — lift it into
  // the mid-20s so the blades and worn patches survive the moon pass.
  ctx.fillStyle = 'hsl(96, 20%, 25%)';
  ctx.fillRect(0, 0, 512, 512);

  // Macro tonal structure — broad lit/shadowed regions give the courtyard
  // readable shape at a distance instead of a single flat colour.
  for (let i = 0; i < 16; i += 1) {
    const x = rand(-50, 562);
    const y = rand(-50, 562);
    const r = rand(80, 210);
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    if (i % 2 === 0) {
      grad.addColorStop(0, `hsla(${rand(78, 100)}, ${rand(22, 32)}%, ${rand(32, 42)}%, 0.5)`);
    } else {
      grad.addColorStop(0, `hsla(${rand(96, 122)}, ${rand(12, 20)}%, ${rand(11, 17)}%, 0.55)`);
    }
    grad.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);
  }

  // Broad patch variation — darker mud/worn patches across the courtyard
  for (let i = 0; i < 26; i += 1) {
    const x = rand(0, 512);
    const y = rand(0, 512);
    const r = rand(30, 110);
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `hsla(${rand(70, 112)}, ${rand(10, 18)}%, ${rand(13, 20)}%, 0.55)`);
    grad.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);
  }

  // Churned muddy patches — dead grass gives way to wet earth (sat ≤ 22%)
  for (let i = 0; i < 20; i += 1) {
    const x = rand(0, 512);
    const y = rand(0, 512);
    const r = rand(26, 92);
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `hsla(${rand(24, 40)}, ${rand(10, 22)}%, ${rand(13, 19)}%, 0.62)`);
    grad.addColorStop(0.7, `hsla(${rand(24, 40)}, ${rand(10, 20)}%, ${rand(14, 21)}%, 0.28)`);
    grad.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);
  }

  // Wet mud sheen: a handful of shallow puddle glints
  ctx.fillStyle = 'hsla(210, 14%, 44%, 0.2)';
  for (let i = 0; i < 24; i += 1) {
    ctx.beginPath();
    ctx.ellipse(rand(0, 512), rand(0, 512), rand(4, 16), rand(3, 9), rand(0, Math.PI), 0, Math.PI * 2);
    ctx.fill();
  }

  // Fine noise speckle
  for (let i = 0; i < 5000; i += 1) {
    ctx.fillStyle = `hsla(${rand(70, 120)}, 12%, ${rand(14, 36)}%, ${rand(0.06, 0.2)})`;
    ctx.fillRect(rand(0, 512), rand(0, 512), 1, 1);
  }

  // Blade strokes in dead greens — wider lightness spread (20–42%) so the
  // turf reads as individual blades rather than a smooth tint.
  for (let i = 0; i < 3200; i += 1) {
    const x = rand(0, 512);
    const y = rand(0, 512);
    const len = rand(3, 9);
    const a = rand(-0.7, 0.7) - Math.PI / 2;
    ctx.strokeStyle = `hsla(${rand(78, 122)}, ${rand(14, 30)}%, ${rand(20, 42)}%, ${rand(0.28, 0.65)})`;
    ctx.lineWidth = rand(0.6, 1.6);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    ctx.stroke();
  }

  // Faint dead-leaf specks
  for (let i = 0; i < 220; i += 1) {
    ctx.fillStyle = `hsla(${rand(20, 45)}, ${rand(20, 34)}%, ${rand(24, 38)}%, ${rand(0.3, 0.55)})`;
    ctx.beginPath();
    ctx.ellipse(rand(0, 512), rand(0, 512), rand(1, 2.6), rand(0.8, 1.8), rand(0, Math.PI), 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = canvasTexture(canvas);
  tex.uScale = 40; tex.vScale = 40;
  tex._paintCanvas = canvas;
  return tex;
}

/** Procedural churned-earth road texture (ruts, hoofmarks, shallow puddles) */
function createMudTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Wet dark earth base. Raised from 14% → 21% lightness: below that the
  // moonlit pass flattened the whole road into featureless black.
  ctx.fillStyle = 'hsl(28, 18%, 21%)';
  ctx.fillRect(0, 0, 512, 512);

  // Broad churned-soil variation
  for (let i = 0; i < 34; i += 1) {
    const x = rand(0, 512);
    const y = rand(0, 512);
    const r = rand(28, 104);
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `hsla(${rand(20, 40)}, ${rand(10, 22)}%, ${rand(13, 26)}%, 0.5)`);
    grad.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);
  }

  // Dry clods and crusted ridges — the light half of the tonal range, so the
  // road has highlights as well as ruts (this is what stops it reading flat).
  for (let i = 0; i < 190; i += 1) {
    const x = rand(0, 512);
    const y = rand(0, 512);
    const r = rand(3, 11);
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `hsla(${rand(26, 44)}, ${rand(14, 26)}%, ${rand(30, 42)}%, ${rand(0.3, 0.55)})`);
    grad.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * rand(0.55, 0.9), rand(0, Math.PI), 0, Math.PI * 2);
    ctx.fill();
  }

  // Cart ruts: two wandering darker trenches running down the road
  for (const lane of [128, 340]) {
    ctx.strokeStyle = 'hsla(26, 20%, 8%, 0.72)';
    ctx.lineWidth = 26;
    ctx.beginPath();
    let x = lane;
    ctx.moveTo(x, -10);
    for (let y = 0; y <= 530; y += 32) {
      x += rand(-9, 9);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
    // Wet highlight inside the rut — bright enough to catch the moon
    ctx.strokeStyle = 'hsla(206, 18%, 42%, 0.4)';
    ctx.lineWidth = 6;
    ctx.stroke();
  }

  // Hoof / boot divots scattered across the churn
  for (let i = 0; i < 150; i += 1) {
    ctx.fillStyle = `hsla(${rand(22, 36)}, ${rand(10, 20)}%, ${rand(8, 15)}%, ${rand(0.3, 0.7)})`;
    ctx.beginPath();
    ctx.ellipse(rand(0, 512), rand(0, 512), rand(2, 6), rand(1.6, 4.4), rand(0, Math.PI), 0, Math.PI * 2);
    ctx.fill();
  }

  // Shallow puddles pooling in the low spots
  for (let i = 0; i < 14; i += 1) {
    const x = rand(0, 512);
    const y = rand(0, 512);
    const r = rand(9, 26);
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, 'hsla(208, 16%, 44%, 0.55)');
    grad.addColorStop(0.65, 'hsla(208, 14%, 34%, 0.34)');
    grad.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * rand(0.5, 0.8), rand(0, Math.PI), 0, Math.PI * 2);
    ctx.fill();
  }

  // Dead-grass and grit speckle
  for (let i = 0; i < 3200; i += 1) {
    ctx.fillStyle = `hsla(${rand(30, 96)}, ${rand(8, 22)}%, ${rand(16, 40)}%, ${rand(0.06, 0.24)})`;
    ctx.fillRect(rand(0, 512), rand(0, 512), 1, 1);
  }

  const tex = canvasTexture(canvas);
  tex._paintCanvas = canvas;   // kept for repeat-variant clones (Babylon clone() starts blank)
  return tex;
}

/** Procedural ashlar gothic masonry (walls, pillars, buttresses).
    Lightness is boosted because the material color (0x54627d) multiplies
    the map — the rendered result lands on the original stone palette. */
function createStoneWallTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Deep mortar joints — dark enough to read as a recess once the Sobel bump
  // pass turns this canvas into a normal map.
  ctx.fillStyle = '#39435a';
  ctx.fillRect(0, 0, 512, 512);

  // Staggered ashlar courses (6 rows, 4 blocks per course)
  const rows = 6;
  const rowH = 512 / rows;
  const blockW = 512 / 4;
  for (let y = 0; y < rows; y += 1) {
    const stagger = (y % 2) * blockW * 0.5;
    for (let x = -1; x < 5; x += 1) {
      const bx = x * blockW + stagger + 3;
      const by = y * rowH + 3;
      const bw = blockW - 6;
      const bh = rowH - 6;

      // Wider tonal spread than the old 70–90% chalk: individual blocks now
      // differ enough to separate into courses instead of one pale slab.
      const hue = rand(216, 228);
      const sat = rand(9, 19);
      const light = rand(60, 84);
      ctx.fillStyle = `hsl(${hue}, ${sat}%, ${light}%)`;
      ctx.fillRect(bx, by, bw, bh);

      // Top bevel highlight + bottom seating shadow (3px — feeds the bump pass)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
      ctx.fillRect(bx, by, bw, 3);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
      ctx.fillRect(bx, by + bh - 3, bw, 3);
      // Left/right joint shading so blocks read as separate stones
      ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.fillRect(bx, by, 2, bh);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
      ctx.fillRect(bx + bw - 2, by, 2, bh);

      // Subtle surface mottling
      ctx.fillStyle = 'rgba(0, 0, 0, 0.06)';
      ctx.fillRect(bx + rand(4, bw - 20), by + rand(6, bh - 12), rand(10, 26), 2);

      // Pitted grain across the stone face — high-frequency relief for the bump
      for (let g = 0; g < 90; g += 1) {
        const gx = bx + rand(3, bw - 3);
        const gy = by + rand(3, bh - 3);
        const dark = Math.random() < 0.62;
        ctx.fillStyle = dark
          ? `rgba(0, 0, 0, ${rand(0.05, 0.16)})`
          : `rgba(255, 255, 255, ${rand(0.05, 0.14)})`;
        ctx.fillRect(gx, gy, rand(1, 3), rand(1, 3));
      }

      // Chipped blocks and hairline cracks
      const roll = Math.random();
      if (roll < 0.13) {
        ctx.fillStyle = 'rgba(20, 26, 38, 0.5)';
        ctx.fillRect(bx + rand(0, Math.max(1, bw - 14)), by + rand(0, Math.max(1, bh - 10)), rand(6, 14), rand(4, 9));
      } else if (roll < 0.3) {
        ctx.strokeStyle = 'rgba(20, 26, 38, 0.55)';
        ctx.lineWidth = 1;
        let px = bx + rand(6, bw - 6);
        let py = by;
        ctx.beginPath();
        ctx.moveTo(px, py);
        for (let s = 0; s < 4; s += 1) {
          px += rand(-5, 5);
          py += bh / 4;
          ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
  }

  // Grime gradient at the base of every tile
  const grime = ctx.createLinearGradient(0, 512, 0, 512 - 150);
  grime.addColorStop(0, 'rgba(8, 11, 18, 0.5)');
  grime.addColorStop(1, 'rgba(8, 11, 18, 0)');
  ctx.fillStyle = grime;
  ctx.fillRect(0, 512 - 150, 512, 150);

  // Faint moss creep at the very bottom edge (dark desaturated green)
  for (let i = 0; i < 260; i += 1) {
    const x = rand(0, 512);
    const y = 512 - Math.pow(Math.random(), 2.2) * 40;
    ctx.fillStyle = `hsla(${rand(88, 118)}, ${rand(14, 26)}%, ${rand(12, 22)}%, ${rand(0.16, 0.4)})`;
    ctx.beginPath();
    ctx.arc(x, y, rand(1.5, 6), 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = canvasTexture(canvas);
  tex.uScale = 4; tex.vScale = 2;      // LARGE walls — pillar variant is re-wrapped from this canvas
  tex._paintCanvas = canvas;           // kept for repeat-variant clones (Babylon clone() starts blank)
  return tex;
}

/** Procedural grass-blade sprite for tufts (bottom-anchored, alpha-tested) */
function createGrassBladeTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);

  // A clump of tapered blades rooted at the canvas bottom edge
  for (let i = 0; i < 14; i += 1) {
    const bx = rand(16, 112);
    const h = rand(64, 122);
    const lean = rand(-28, 28);
    const w = rand(4, 9);
    const tipX = bx + lean;
    const grad = ctx.createLinearGradient(0, 128, 0, 128 - h);
    grad.addColorStop(0, `hsl(${rand(85, 108)}, 20%, ${rand(22, 38)}%)`);
    grad.addColorStop(1, `hsl(${rand(88, 112)}, 18%, ${rand(40, 62)}%)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(bx - w / 2, 128);
    ctx.quadraticCurveTo(bx - w * 0.15, 128 - h * 0.6, tipX, 128 - h);
    ctx.quadraticCurveTo(bx + w * 0.15, 128 - h * 0.6, bx + w / 2, 128);
    ctx.closePath();
    ctx.fill();
  }

  const tex = canvasTexture(canvas);
  return tex;
}

/** Crossed-quad tuft geometry (N rotated planes sharing one draw call) */
function createGrassTuftGeometry(scene, blades = 3) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const hw = 0.28;   // half width (unit-scaled per instance)
  const h = 1.0;     // unit height (scaled per instance)

  for (let b = 0; b < blades; b += 1) {
    const a = (b / blades) * Math.PI;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const base = b * 4;
    // Plane quad rotated around Y, bottom edge on the ground plane
    positions.push(
      -hw * cos, 0, hw * sin,
      hw * cos, 0, -hw * sin,
      hw * cos, h, -hw * sin,
      -hw * cos, h, hw * sin
    );
    for (let v = 0; v < 4; v += 1) normals.push(sin, 0, cos);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  // Bake the blade data into a real scene mesh (the caller immediately gives
  // it thin instances + a material, so it never renders as a stray quad).
  const geo = new Mesh('tuft', scene);
  geo.setVerticesData('position', positions);
  geo.setVerticesData('normal', normals);
  geo.setVerticesData('uv', uvs);
  geo.setIndices(indices);
  geo.refreshBoundingInfo();
  return geo;
}

/** Cracked-earth arena floor + glowing vein mask (shared, tinted per guardian) */
function createCrackedEarthTextures() {
  const size = 512;
  const earthCanvas = document.createElement('canvas');
  const veinCanvas = document.createElement('canvas');
  earthCanvas.width = earthCanvas.height = size;
  veinCanvas.width = veinCanvas.height = size;
  const ectx = earthCanvas.getContext('2d');
  const vctx = veinCanvas.getContext('2d');

  // Dry, dark scorched earth base with patchy clay tones
  ectx.fillStyle = 'hsl(28, 12%, 15%)';
  ectx.fillRect(0, 0, size, size);
  for (let i = 0; i < 40; i += 1) {
    const x = rand(0, size);
    const y = rand(0, size);
    const r = rand(24, 90);
    const grad = ectx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `hsla(${rand(18, 42)}, ${rand(8, 18)}%, ${rand(9, 20)}%, 0.5)`);
    grad.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
    ectx.fillStyle = grad;
    ectx.fillRect(0, 0, size, size);
  }

  // Vein mask starts black — white strokes become the emissive glow
  vctx.fillStyle = '#000';
  vctx.fillRect(0, 0, size, size);

  // Crack network: wandering polylines drawn as dark seams AND glowing veins
  const drawCracks = (count, minSteps, maxSteps, earthWidth, veinWidth) => {
    for (let i = 0; i < count; i += 1) {
      let x = rand(0, size);
      let y = rand(0, size);
      let a = rand(0, Math.PI * 2);
      const steps = Math.floor(rand(minSteps, maxSteps));

      ectx.strokeStyle = 'rgba(8, 6, 5, 0.85)';
      ectx.lineWidth = earthWidth;
      ectx.beginPath();
      ectx.moveTo(x, y);
      vctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      vctx.lineWidth = veinWidth;
      vctx.shadowColor = 'rgba(255, 255, 255, 0.7)';
      vctx.shadowBlur = 7;
      vctx.beginPath();
      vctx.moveTo(x, y);

      for (let s = 0; s < steps; s += 1) {
        const seg = rand(14, 46);
        a += rand(-0.7, 0.7);
        x += Math.cos(a) * seg;
        y += Math.sin(a) * seg;
        ectx.lineTo(x, y);
        vctx.lineTo(x, y);
      }
      ectx.stroke();
      vctx.stroke();
    }
  };
  drawCracks(14, 5, 10, 3.2, 1.6);   // deep primary fissures
  drawCracks(24, 2, 5, 1.8, 0.9);    // fine secondary cracks
  vctx.shadowBlur = 0;

  // Sparse glowing embers pooled in the cracks
  for (let i = 0; i < 90; i += 1) {
    vctx.fillStyle = `rgba(255, 255, 255, ${rand(0.3, 0.8)})`;
    vctx.beginPath();
    vctx.arc(rand(0, size), rand(0, size), rand(0.6, 1.8), 0, Math.PI * 2);
    vctx.fill();
  }

  const earth = canvasTexture(earthCanvas);
  const veins = canvasTexture(veinCanvas);
  return { map: earth, emissiveMap: veins };
}

/** Tattered war-standard cloth (torn bottom edge, alpha-tested) */
function createBannerTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');

  // Cloth body
  ctx.fillStyle = 'rgb(196, 192, 184)';
  ctx.fillRect(0, 0, 128, 192);

  // Hanging weave streaks
  for (let i = 0; i < 70; i += 1) {
    ctx.fillStyle = `rgba(0, 0, 0, ${rand(0.04, 0.16)})`;
    ctx.fillRect(rand(0, 128), 0, rand(0.5, 2.5), 192);
  }

  // Torn bottom edge — bite notches out of the lower rim
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 9; i += 1) {
    const x = rand(-6, 122);
    const w = rand(8, 24);
    const depth = rand(16, 62);
    ctx.beginPath();
    ctx.moveTo(x, 192);
    ctx.lineTo(x + w / 2, 192 - depth);
    ctx.lineTo(x + w, 192);
    ctx.closePath();
    ctx.fill();
  }
  // Ragged right (free-hanging) edge
  for (let i = 0; i < 5; i += 1) {
    const y = rand(0, 180);
    const w = rand(4, 12);
    const depth = rand(6, 18);
    ctx.beginPath();
    ctx.moveTo(128, y);
    ctx.lineTo(128 - depth, y + w / 2);
    ctx.lineTo(128, y + w);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';

  const tex = canvasTexture(canvas);
  return tex;
}

export function buildWorld(engine) {
  const scene = new Scene(engine);
  scene.clearColor = hexToColor3(CONFIG.arena.skyColor).toColor4(1);
  scene.fogMode = Scene.FOGMODE_EXP2;
  scene.fogColor = hexToColor3(CONFIG.arena.fogColor);
  scene.fogDensity = CONFIG.arena.fogDensity;

  // Babylon binds only the FIRST 8 lights of `scene.lights` into every
  // shader (8-light vertex-UBO budget) and `mesh.lightSources` follows
  // scene order — creation order alone meant the world-building point
  // lights crowded the hemisphere/moon/fill out of every material and the
  // whole scene rendered black. With sorting on, each light's
  // `renderPriority` decides which slots it claims, and every addLight
  // re-sorts (so runtime lights land in their tier too).
  scene.requireLightSorting = true;

  const obstacles = [];
  const colliders = [];

  /* Materialise a geometry-helper options object into a Mesh with its
     material assigned. (Babylon's Mesh constructor is (name, scene), so the
     old Three `mkMesh(geometry, material)` call shape lives on here.) */
  let meshSeq = 0;
  const mkMesh = (opts, material, name) => {
    let m;
    if (opts.innerRadius !== undefined) {
      m = ringGeo(name || `ring${meshSeq++}`, opts.innerRadius, opts.outerRadius, opts.tessellation, scene);
    } else if (opts.diameterTop !== undefined || opts.diameterBottom !== undefined) {
      m = MeshBuilder.CreateCylinder(name || `cyl${meshSeq++}`, opts, scene);
    } else if (opts.diameter !== undefined) {
      m = MeshBuilder.CreateSphere(name || `sph${meshSeq++}`, opts, scene);
    } else if (opts.type !== undefined) {
      m = MeshBuilder.CreatePolyhedron(name || `poly${meshSeq++}`, opts, scene);
    } else if (opts.radius !== undefined && opts.tessellation !== undefined) {
      m = MeshBuilder.CreateDisc(name || `disc${meshSeq++}`, opts, scene);
    } else if (opts.depth !== undefined) {
      m = MeshBuilder.CreateBox(name || `box${meshSeq++}`, opts, scene);
    } else {
      m = MeshBuilder.CreatePlane(name || `plane${meshSeq++}`, opts, scene);
    }
    if (material) m.material = material;
    staticMeshes.push(m); // re-seated on the terrain heightfield at end of build
    return m;
  };

  const staticMeshes = [];
  const flagstoneTex = createFlagstoneTexture();
  const grassGroundTex = createGrassTexture();
  const mudRoadTex = createMudTexture();
  const stoneTex = createStoneWallTexture();          // LARGE walls, repeat (4, 2)
  const stonePillarTex = canvasTexture(stoneTex._paintCanvas, { uRepeat: 1.5, vRepeat: 2.5 });   // pillars/columns (same painted canvas)

  /* Mud road surfaces get their own texture wraps so each stretch of road
     tiles at the right scale (the painted canvas is shared, not re-drawn). */
  const mudRepeat = (rx, ry) => canvasTexture(mudRoadTex._paintCanvas, { uRepeat: rx, vRepeat: ry });

  /* Tangent-space normals derived (Sobel) from the very canvases painted
     above — mortar joints and block faces now catch the raking
     moonlight instead of lying flat. Still 100% procedural: nothing loaded.
     Each bump repeats exactly like its diffuse, or the relief would swim. Only the masonry keeps one: the huge flat
      ground/road planes must not, see the ground-layer note below. */
  const stoneBump = bumpFromCanvas(stoneTex._paintCanvas, 3.0, { uRepeat: 4, vRepeat: 2 });
  const stonePillarBump = bumpFromCanvas(stoneTex._paintCanvas, 3.0, { uRepeat: 1.5, vRepeat: 2.5 });

  const matFloor = standardMat(scene, {
    map: flagstoneTex,
    color: 0x7d8494,       // muted moonlit stone (was bright arcade blue-grey)
    roughness: 0.78,
    metalness: 0.1,
  });

  /* Ground-layer z ordering: the ground, the mud roads and the cut-stone
     layers are separated TWO ways at once, because either alone was not enough:
       • physical y gaps (ground 0 → yard/spur 1.5mm → road 2.3mm → plaza 3mm)
         — real geometry beats the depth buffer at the camera's own feet,
       • polygonOffsetUnits whole-number depth quanta (plaza/rune unoffset >
         spine road (2) > yard + spur roads (4) > grass ground (6)) — keeps the
         order past ~50m, where 1mm falls under one depth quantum (near = 0.1).
     The spine road and the spawn yard used to share y = 0.0015 EXACTLY —
     one offset unit (2 vs 3) was their only separator and the overlap (i.e.
     the player's own spawn point) z-fought between the two mud tilings and
     flickered. Every overlapping pair now has ≥0.7mm of real gap plus a
     2-unit offset margin. All ground-facing planes here share one
     orientation, so no slope-scaled factor is needed.

     These four surfaces deliberately carry NO bump map. Babylon derives bump
     normals from screen-space derivatives, and these are enormous triangles
     (a 260m/64-segment disc is ~8m per edge) with up to 40x UV tiling, so the
     per-pixel TBN flips across the surface and the ground reads as a fine
     shimmer/sparkle that moves with the camera — worst in the spawn yard,
     right where the player starts. Bumps stay on the small-triangle props
     (walls, pillars, masonry) where they are stable and cheap. */
  const matGround = standardMat(scene, {
    map: grassGroundTex,
    color: 0x8b9280,      // slight dark tint so the overgrowth blends with the fog
    roughness: 0.95,
    polygonOffset: true,
    polygonOffsetFactor: 0,
    polygonOffsetUnits: 6,
  });

  // Churned-earth pilgrim roads (spine + quadrant spurs + spawn yard)
  const matMudRoad = standardMat(scene, {
    map: mudRepeat(2, 30),
    color: 0x9b968c,
    roughness: 0.97,
    polygonOffset: true,
    polygonOffsetFactor: 0,
    polygonOffsetUnits: 2,   // spine is the top mud layer (crosses yard + spurs)
  });
  const matMudSpur = standardMat(scene, {
    map: mudRepeat(2, 12),
    color: 0x9b968c,
    roughness: 0.97,
    polygonOffset: true,
    polygonOffsetFactor: 0,
    polygonOffsetUnits: 4,
  });
  const matMudYard = standardMat(scene, {
    map: mudRepeat(4, 4),
    color: 0x9b968c,
    roughness: 0.97,
    polygonOffset: true,
    polygonOffsetFactor: 0,
    polygonOffsetUnits: 4,
  });

  // Ashlar masonry — two shared densities (broad walls vs. columns) so the
  // per-face 0..1 box UVs read at the right block scale on every prop.
  const matStone = standardMat(scene, {
    map: stoneTex,
    bump: stoneBump,
    color: STONE,
    roughness: 0.82,
    metalness: 0.08,
  });

  const matStonePillar = standardMat(scene, {
    map: stonePillarTex,
    bump: stonePillarBump,
    color: STONE,
    roughness: 0.82,
    metalness: 0.08,
  });

  const matStoneDark = standardMat(scene, {
    map: stoneTex,
    bump: stoneBump,
    color: STONE_DARK,
    roughness: 0.88,
  });

  const matWood = standardMat(scene, { color: WOOD, roughness: 0.88 });
  const matCastle = standardMat(scene, {
    map: stoneTex,
    bump: stoneBump,
    color: 0x161e2a,
    roughness: 0.92,
  });
  const matDebris = standardMat(scene, { color: 0x39404f, roughness: 0.55, metalness: 0.5 });
  const matBone = standardMat(scene, { color: 0x767a80, roughness: 0.9 });

  /* ---- Wet-stone pass: equirect sky reflection + spec-gloss maps ----
     One procedural night-sky panorama (graphics/envSky.js) is shared by
     every reflective material — wet flagstones, masonry, puddles and dark
     monoliths pick up the moonlit sky with a Fresnel edge sheen: the cheap
     stand-in for a real IBL probe (no HDR file in the project budget).
     Each material also gets its OWN gloss canvas tiled at the diffuse's
     UV wrap, and `spec` mirrors standardMat's roughness/metalness math
     because the map's RGB REPLACES specularColor. */
  const envTex = createEnvReflectionTexture('envSkyReflection');
  wetStone(matStone, envTex, 0.162, {
    uv: [4, 2],   // matches stoneTex wrap (large walls)
    refl: { facing: 0.15, grazing: 0.8, tint: 0xbcd0f5, bias: 0.24, power: 3.4 },
  });
  wetStone(matStonePillar, envTex, 0.162, {
    uv: [1.5, 2.5],   // matches stonePillarTex wrap
    refl: { facing: 0.16, grazing: 0.85, tint: 0xbcd0f5 },
  });
  wetStone(matStoneDark, envTex, 0.12, {
    glossOpts: { baseAlpha: 0.3, patches: 24, streaks: 16 },
    // dark monoliths read their shape from the edge sheen alone
    refl: { facing: 0.2, grazing: 0.9, tint: 0xaebfe8 },
  });
  wetStone(matFloor, envTex, 0.19, {
    power: 56,
    uv: [4, 4],   // matches flagstoneTex wrap (plaza + courtyard)
    // the courtyard is the dampest ground in the level — more wet patches
    glossOpts: { baseAlpha: 0.38, patches: 44, streaks: 30 },
    refl: { facing: 0.13, grazing: 0.75, tint: 0xc4d4f7, bias: 0.2, power: 3.6 },
  });
  wetStone(matDebris, envTex, 0.465, {
    power: 84,   // half-metal blades/racks — tight, bright glints
    glossOpts: { baseAlpha: 0.5, patches: 20, streaks: 8, speckle: 2200 },
    refl: { facing: 0.3, grazing: 1.0, tint: 0xd6e2ff },
  });

  /* ---- Vast Ground: real relief terrain (heightfield mesh) ---- */
  const ground = MeshBuilder.CreateGround(
    'ground',
    { width: 720, height: 720, subdivisions: 300 },
    scene,
  );
  ground.material = matGround;
  {
    const pos = ground.getVerticesData('position');
    for (let i = 0; i < pos.length; i += 3) {
      pos[i + 1] = terrainHeight(pos[i], pos[i + 2]);
    }
    ground.updateVerticesData('position', pos);
    ground.createNormals(true);
    ground.refreshBoundingInfo();
  }

  /* ---- Roads (F1): mud spine (0,150) → plaza (0,0) → fog gate (0,-112),
     four quadrant spurs from the plaza to each guardian arena, and the
     churned-earth spawn yard disc. roadSegments drives tuft + prop
     exclusion zones further down. ---- */
  const roadHW = CONFIG.world.roadHalfWidth;
  const spawnAnchor = CONFIG.world.spawn;
  const roadGateZ = CONFIG.boss.sanctumGateZ;
  const roadSegments = [];
  const spurSegments = [];

  const spineLen = spawnAnchor.z - roadGateZ;
  const mainRoad = mkMesh(plane(roadHW * 2, spineLen), matMudRoad, 'road');
  mainRoad.rotation.x = Math.PI / 2;   // Babylon plane faces -Z: +90° lies it flat facing up
  // 2.3mm — NOT 1.5mm like the yard/spur roads below. Road and yard used to
  // share y exactly, and their overlap (the spawn point itself) z-fought.
  // 2.3mm keeps the road under the plaza (0.003) and over the yard (0.0015).
  mainRoad.position.set(0, 0.0023, (spawnAnchor.z + roadGateZ) / 2);
  roadSegments.push({ x1: 0, z1: spawnAnchor.z, x2: 0, z2: roadGateZ });

  CONFIG.guardians.forEach((g) => {
    const len = Math.hypot(g.x, g.z);
    const spur = mkMesh(plane(roadHW * 2, len), matMudSpur, 'spur');
    spur.rotation.x = Math.PI / 2;     // flat; Babylon Euler = Ry*Rx so the yaw spins about world Y
    spur.rotation.y = Math.atan2(g.x, g.z);
    spur.position.set(g.x / 2, 0.0015, g.z / 2);
    roadSegments.push({ x1: 0, z1: 0, x2: g.x, z2: g.z });
    spurSegments.push({ x1: 0, z1: 0, x2: g.x, z2: g.z });
  });

  const spawnYard = mkMesh(disc(CONFIG.world.spawnYardRadius, 40), matMudYard, 'yard');
  spawnYard.rotation.x = Math.PI / 2;
  spawnYard.position.set(spawnAnchor.x, 0.0015, spawnAnchor.z - 1);

  /* ---- Perpendicular distance from a point to a centreline list ---- */
  const distToSegmentList = (list, x, z) => {
    let best = Infinity;
    for (let i = 0; i < list.length; i += 1) {
      const s = list[i];
      const vx = s.x2 - s.x1;
      const vz = s.z2 - s.z1;
      const len2 = vx * vx + vz * vz || 1;
      let t = ((x - s.x1) * vx + (z - s.z1) * vz) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = x - (s.x1 + vx * t);
      const dz = z - (s.z1 + vz * t);
      const d = Math.hypot(dx, dz);
      if (d < best) best = d;
    }
    return best;
  };
  const distToRoads = (x, z) => distToSegmentList(roadSegments, x, z);
  const distToSpurs = (x, z) => distToSegmentList(spurSegments, x, z);

  /* Slope + corridor vertex colours: steep faces darken into rock, and the
     road corridors tint into the ground so the mud quads read as part of
     the terrain instead of a separate floating layer. */
  {
    const pos = ground.getVerticesData('position');
    const nrm = ground.getVerticesData('normal');
    const count = pos.length / 3;
    const col = new Float32Array(count * 4);
    for (let vi = 0; vi < count; vi += 1) {
      const i = vi * 3;
      const x = pos[i];
      const z = pos[i + 2];
      const steep = nrm ? Math.min(1, Math.max(0, (0.93 - nrm[i + 1]) * 5.5)) : 0;
      const mud = Math.min(1, Math.max(0, 1 - distToRoads(x, z) / 15));
      let rr = 1 - steep * 0.6;
      let gg = 1 - steep * 0.56;
      let bb = 1 - steep * 0.5;
      rr = rr * (1 - mud) + 0.55 * mud;
      gg = gg * (1 - mud) + 0.42 * mud;
      bb = bb * (1 - mud) + 0.3 * mud;
      col[vi * 4] = rr;
      col[vi * 4 + 1] = gg;
      col[vi * 4 + 2] = bb;
      col[vi * 4 + 3] = 1;
    }
    ground.setVerticesData('color', col, true, 4);
  }

  /* ---- ZONE 1: Central Rune Plaza (The Final Creation) ---- */
  // Cracked flagstone disc (r ≈ 18) — the only cut stone left in the yard.
  const plazaDisc = mkMesh(disc(18, 56), matFloor, 'plaza');
  plazaDisc.rotation.x = Math.PI / 2;
  plazaDisc.position.set(0, 0.003, 0);

  const runeMat = standardMat(scene, {
    color: 0x101a2e,
    emissive: RUNE,
    emissiveIntensity: 0.55,
    roughness: 0.45,
  });

  const runeRingOuter = mkMesh(ring(11.2, 12.4, 64), runeMat);
  runeRingOuter.rotation.x = Math.PI / 2;
  runeRingOuter.position.y = 0.02;   // matches the glyph boxes — clears the plaza disc at any range

  const runeRingInner = mkMesh(ring(7.2, 7.8, 56), runeMat);
  runeRingInner.rotation.x = Math.PI / 2;
  runeRingInner.position.y = 0.02;

  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2;
    const glyph = mkMesh(box(0.7, 0.06, 1.4), runeMat);
    glyph.position.set(Math.cos(a) * 9.5, 0.02, Math.sin(a) * 9.5);
    glyph.rotation.y = -a;
  }

  const runeLight = new PointLight('rune', new Vector3(0, 2.5, 0), scene);
  runeLight.diffuse = hexToColor3(RUNE);
  runeLight.intensity = 3.4;
  runeLight.range = 32;

  // Four Standing Monoliths
  const monolithPositions = [
    [-15, -15], [15, -15], [-15, 15], [15, 15],
  ];
  monolithPositions.forEach(([x, z]) => {
    const mono = mkMesh(box(1.6, 9.5, 1.4), matStoneDark);
    mono.position.set(x, 4.75, z);
    mono.rotation.y = rand(-0.2, 0.2);
    mono.rotation.z = rand(-0.06, 0.06);
    obstacles.push(mono);
    colliders.push({ x, z, r: 1.5 });

    const strip = mkMesh(box(0.18, 7.0, 0.05), runeMat);
    strip.position.set(x, 4.8, z + (z > 0 ? -0.72 : 0.72));
  });

  /* ---- ZONE 2: The Colonnade Promenade (Southern Approach, z ≈ 70..140) ---- */
  const colonnadeZ = [70, 84, 98, 112, 126];
  colonnadeZ.forEach((z, idx) => {
    [-11, 11].forEach((x) => {
      const broken = idx % 2 === 1;
      const h = broken ? rand(2.4, 4.2) : rand(7.5, 9.2);
      const col = mkMesh(cyl(0.75, 0.9, h, 12), matStonePillar);
      col.position.set(x, h / 2, z);
      col.rotation.z = broken ? (x > 0 ? rand(0.08, 0.18) : rand(-0.18, -0.08)) : 0;
      obstacles.push(col);
      colliders.push({ x, z, r: 1.3 });

      if (broken) {
        const chunk = mkMesh(box(2.0, 0.8, 1.1), matStoneDark);
        chunk.position.set(x + rand(-1.2, 1.2), 0.4, z + rand(-1.4, 1.4));
        chunk.rotation.y = rand(0, Math.PI);
        colliders.push({ x: chunk.position.x, z: chunk.position.z, r: 1.2 });
      }
    });
  });

  /* ---- ZONE 3: The Grand Gothic Gate (z = -112, sanctum fog gate) ---- */
  const gateZ = CONFIG.boss.sanctumGateZ;
  const gatePillarL = mkMesh(box(3.2, 16.0, 3.2), matStonePillar);
  gatePillarL.position.set(-9.5, 8.0, gateZ);
  obstacles.push(gatePillarL);
  colliders.push({ x: -9.5, z: gateZ, r: 2.6 });

  const gatePillarR = mkMesh(box(3.2, 16.0, 3.2), matStonePillar);
  gatePillarR.position.set(9.5, 8.0, gateZ);
  obstacles.push(gatePillarR);
  colliders.push({ x: 9.5, z: gateZ, r: 2.6 });

  const archBeam = mkMesh(box(22.0, 3.0, 3.4), matStone);
  archBeam.position.set(0, 14.5, gateZ);

  for (const dir of [-1, 1]) {
    // 14 fat segments per side reach the perimeter arc (r244 meets z=-112
    // at x≈±212) — the old 8 thin segments left ~60m of flat walkable ground
    // around EACH flank of the gate, so the Sovereign's sanctum could be
    // strolled into from the side terrain without ever touching the fog.
    for (let seg = 0; seg < 14; seg += 1) {
      const wx = dir * (15 + seg * 14.4);
      const h = rand(7.0, 11.0);
      const wall = mkMesh(box(14.6, h, 2.6), matStone);
      wall.position.set(wx, h / 2, gateZ + rand(-0.4, 0.4));
      obstacles.push(wall);
      colliders.push({ x: wx, z: gateZ, r: 7.4 });
    }
  }

  /* ---- ZONE 4: Boss Sanctum (throne of THE HOLLOW SOVEREIGN, north of the
     fog gate — pillars -120..-160, dais -142, throne -146) ---- */
  const sanctumPillars = [
    [-24, -120], [24, -120],
    [-28, -132], [28, -132],
    [-22, -146], [22, -146],
    [-11, -158], [11, -158],
  ];
  sanctumPillars.forEach(([x, z]) => {
    const buttress = mkMesh(box(2.6, 14.0, 2.6), matStonePillar);
    buttress.position.set(x, 7.0, z);
    obstacles.push(buttress);
    colliders.push({ x, z, r: 2.1 });

    const spire = mkMesh(cone(1.8, 5.5, 4), matStoneDark);
    spire.position.set(x, 16.8, z);
  });

  const daisBase = mkMesh(box(16.0, 1.2, 8.0), matStoneDark);
  daisBase.position.set(0, 0.6, -142);
  // Two flanking blockers instead of one big circle: they wall off the dais
  // the same way, but leave the throne alcove (boss spawn 0,-146) outside
  // every collider so THE HOLLOW SOVEREIGN can stand on its vigil without being
  // shoved out — and still path around the dais shoulders to reach the player.
  colliders.push({ x: -4, z: -142, r: 4.1 });
  colliders.push({ x: 4, z: -142, r: 4.1 });

  const daisStep = mkMesh(box(10.0, 1.0, 5.0), matStone);
  daisStep.position.set(0, 1.5, -143);

  const throneBack = mkMesh(box(4.5, 8.0, 1.5), matStoneDark);
  throneBack.position.set(0, 5.0, -146);
  obstacles.push(throneBack);

  /* ---- Boss Arenas (marked fighting grounds, one per guardian) ---- */
  // Shared procedural dressing: cracked-earth disc + emissive vein mask +
  // tattered cloth, reused across all four arenas (tinted per guardian).
  const arenaDressing = createCrackedEarthTextures();
  const arenaBannerTex = createBannerTexture();
  const arenaFires = [];        // brazier flames/lights animated in updateAmbience
  const arenaStandards = [];    // war-standard banners swayed in updateAmbience

  /* Soft radial glow sprite shared by every fire halo / ember disc in the
     world (road braziers + arena braziers). Procedural, uploaded once. */
  const fireGlowTex = glowDotTexture(64);
  fireGlowTex.name = 'fireGlow';

  // Shared arena prop geometry — one upload for all four arenas instead of
  // rebuilding the same cylinders/cones per brazier and per debris chip.
  const arenaPostGeo = cyl(0.34, 0.5, 1.6, 8);
  const arenaBowlGeo = cyl(0.7, 0.42, 0.5, 8);
  const arenaFlameGeo = cone(0.42, 1.0, 7);
  const arenaPoleGeo = cyl(0.07, 0.09, 4.6, 6);
  const arenaFinialGeo = cone(0.16, 0.4, 6);
  const arenaCrossbarGeo = cyl(0.05, 0.05, 1.7, 6);
  const debrisGeos = [
    box(0.12, 0.06, 1.15),           // broken blade
    sph(0.2, 8, 6),               // skull
    cyl(0.035, 0.045, 1.4, 5),  // snapped spear shaft
  ];

  function buildBossArena(cx, cz, hex, arenaIndex) {
    // Tinted cracked-earth disc with glowing veins under the rings.
    // y offsets: flagstone floor 0 → disc 0.009 → accent rings 0.028, so the
    // three coplanar surfaces never fight at distance.
    const floorMat = standardMat(scene, {
      map: arenaDressing.map,
      emissive: hex,
      emissiveMap: arenaDressing.emissiveMap,
      emissiveIntensity: CONFIG.world.arenaFloorEmissive,
      roughness: 0.92,
      metalness: 0.04,
    });
    const floorDisc = mkMesh(disc(10.4, 48), floorMat);
    floorDisc.rotation.x = Math.PI / 2;
    floorDisc.position.set(cx, 0.009, cz);

    // Glowing boundary ring so the arena reads as a distinct fighting ground.
    const accent = standardMat(scene, {
      color: 0x0c1220,
      emissive: hex,
      emissiveIntensity: 0.6,
      roughness: 0.5,
    });
    const arenaRing = mkMesh(ring(10.5, 11.6, 56), accent, 'arenaRing');
    arenaRing.rotation.x = Math.PI / 2;
    arenaRing.position.set(cx, 0.028, cz);

    const innerRing = mkMesh(ring(5.4, 5.9, 48), accent, 'arenaRingInner');
    innerRing.rotation.x = Math.PI / 2;
    innerRing.position.set(cx, 0.034, cz);   // 25mm over the arena disc — no flicker across the map

    // Ring of broken megalith pillars around the perimeter.
    const N = 8;
    for (let i = 0; i < N; i += 1) {
      const a = (i / N) * Math.PI * 2 + Math.PI / N;
      const px = cx + Math.cos(a) * 11.0;
      const pz = cz + Math.sin(a) * 11.0;
      const h = rand(3.5, 6.5);
      const pillar = mkMesh(box(1.7, h, 1.7), matStoneDark);
      pillar.position.set(px, h / 2, pz);
      pillar.rotation.y = rand(-0.2, 0.2);
      obstacles.push(pillar);
      colliders.push({ x: px, z: pz, r: 1.4 });

      // A fallen slab every few pillars for a ruined look.
      if (i % 3 === 0) {
        const slab = mkMesh(box(2.4, 0.5, 1.4), matStone);
        slab.position.set(cx + Math.cos(a) * 7.5, 0.25, cz + Math.sin(a) * 7.5);
        slab.rotation.y = rand(0, Math.PI);
        obstacles.push(slab);
      }
    }

    // Two tall gate pillars marking the arena entrance.
    for (const dir of [-1, 1]) {
      const gx = cx + dir * 4.2;
      const gate = mkMesh(box(1.5, 9.0, 1.5), matStonePillar);
      gate.position.set(gx, 4.5, cz + 11.0);
      obstacles.push(gate);
      colliders.push({ x: gx, z: cz + 11.0, r: 1.3 });
    }

    // Four guardian braziers at the corners — flames and lights carry the
    // guardian hue. Only CONFIG.world.arenaBrazierLights corners spend a real
    // light (every point light is paid for by every shader in the scene), and
    // the lit corner rotates per arena so each fight reads differently.
    const brazierR = CONFIG.world.arenaBrazierRadius;
    const litCorners = CONFIG.world.arenaBrazierLights;
    const arenaBlockers = [];
    const arenaFlameMat = unlitMat(scene, {
      name: 'arenaFlame',
      color: hex,
      emissive: hex, emissiveI: 1.3,   // >1 → blooms + feeds the GlowLayer
      transparent: true, opacity: 0.92,
    });
    // Guardian-tinted additive halo + ember spill (shared per arena).
    const arenaHaloMat = unlitMat(scene, {
      name: 'arenaHalo',
      emissiveTexture: fireGlowTex, emissive: hex, emissiveI: 0.6,
      alpha: 0.55,
    });
    arenaHaloMat.alphaMode = Engine.ALPHA_ADD;
    arenaHaloMat.disableDepthWrite = true;
    arenaHaloMat.fogEnabled = false;   // firelight burns THROUGH the mist
    const arenaEmberMat = unlitMat(scene, {
      name: 'arenaEmber',
      emissiveTexture: fireGlowTex, emissive: hex, emissiveI: 0.45,
      alpha: 0.32,
    });
    arenaEmberMat.alphaMode = Engine.ALPHA_ADD;
    arenaEmberMat.disableDepthWrite = true;
    arenaEmberMat.fogEnabled = false;

    [45, 135, 225, 315].forEach((deg, bi) => {
      const a = (deg * Math.PI) / 180;
      const bx = cx + Math.cos(a) * brazierR;
      const bz = cz + Math.sin(a) * brazierR;
      arenaBlockers.push({ x: bx, z: bz });

      const post = mkMesh(arenaPostGeo, matStoneDark);
      post.position.set(bx, 0.8, bz);
      colliders.push({ x: bx, z: bz, r: CONFIG.world.arenaBrazierCollider });

      const bowl = mkMesh(arenaBowlGeo, matStoneDark);
      bowl.position.set(bx, 1.75, bz);

      const flame = mkMesh(arenaFlameGeo, arenaFlameMat);
      flame.position.set(bx, 2.3, bz);

      // Glow blob (billboarded, scale-flickered in updateAmbience) + a flat
      // ember disc pooling warm light on the flagstones.
      const halo = mkMesh(disc(1.3), arenaHaloMat);
      halo.position.set(bx, 2.45, bz);
      halo.billboardMode = Mesh.BILLBOARDMODE_ALL;
      halo.isPickable = false;

      const ember = mkMesh(disc(1.7), arenaEmberMat);
      ember.position.set(bx, 0.08, bz);
      ember.rotation.x = Math.PI / 2;
      ember.isPickable = false;

      const lit = ((bi - arenaIndex) % 4 + 4) % 4 < litCorners;
      if (lit) {
        const light = new PointLight('brazier', Vector3.Zero(), scene);
    light.diffuse = hexToColor3(hex);
    light.intensity = 1.7;
    light.range = 14;
        light.position.set(bx, 2.7, bz);
        arenaFires.push({ flame, halo, light, baseIntensity: 1.7 });   // matches light.intensity set above
      } else {
        // Flame-only corners still get their halo + ember glow — that is
        // what makes them read as fire instead of a dark prop.
        arenaFires.push({ flame, halo, light: null, baseIntensity: 0 });
      }
    });

    // Tattered war-standard at the back (north side) of the arena.
    const poleX = cx;
    const poleZ = cz - 9.0;
    const pole = mkMesh(arenaPoleGeo, matWood);
    pole.position.set(poleX, 2.3, poleZ);
    colliders.push({ x: poleX, z: poleZ, r: 0.35 });
    arenaBlockers.push({ x: poleX, z: poleZ });

    const finial = mkMesh(arenaFinialGeo, matStoneDark);
    finial.position.set(poleX, 4.75, poleZ);

    // Crossbar the cloth actually hangs from (otherwise the banner floats).
    const crossbar = mkMesh(arenaCrossbarGeo, matWood);
    crossbar.position.set(poleX + 0.8, 4.5, poleZ);
    crossbar.rotation.z = Math.PI / 2;

    const bannerMat = standardMat(scene, {
      map: arenaBannerTex,
      color: color3ToHex(Color3.Lerp(hexToColor3(hex), hexToColor3(0x151821), 0.62)), // dark cloth, guardian-tinted
      roughness: 0.95,
      metalness: 0.0,
      backFaceCulling: false,
      alphaTest: 0.4,
    });
    const banner = mkMesh(plane(1.5, 2.6), bannerMat);
    banner.position.set(poleX + 0.8, 3.2, poleZ);
    banner.rotation.y = Math.PI + rand(-0.2, 0.2);   // Babylon planes face -Z: turn the printed face toward the approach
    banner.rotation.z = rand(-0.06, 0.06);
    arenaStandards.push({
      banner,
      baseYaw: banner.rotation.y,
      baseRotZ: banner.rotation.z,
    });

    // Scattered weapon + bone debris ring (small props, no colliders needed).
    // Rejected whenever a roll would sink a prop into a brazier base or the
    // standard pole — the ring is retried a few times instead.
    const rMin = CONFIG.world.arenaDebrisMinRadius;
    const rMax = CONFIG.world.arenaDebrisMaxRadius;
    let placed = 0;
    for (let tries = 0;
      placed < CONFIG.world.arenaDebrisCount && tries < 60;
      tries += 1) {
      const a = rand(0, Math.PI * 2);
      const r = rand(rMin, rMax);
      const dx = cx + Math.cos(a) * r;
      const dz = cz + Math.sin(a) * r;
      let blocked = false;
      for (const b of arenaBlockers) {
        if (Math.hypot(dx - b.x, dz - b.z) < 1.9) { blocked = true; break; }
      }
      if (blocked) continue;
      placed += 1;

      const kind = placed % 3;
      if (kind === 0) {
        // Broken sword blade half-buried in the dirt
        const blade = mkMesh(debrisGeos[0], matDebris);
        blade.position.set(dx, 0.06, dz);
        blade.scaling.z = rand(0.78, 1.22);
        blade.rotation.set(rand(-0.3, 0.3), rand(0, Math.PI * 2), rand(-0.15, 0.15));
      } else if (kind === 1) {
        // Skull-ish bone
        const s = rand(0.8, 1.2);
        const skull = mkMesh(debrisGeos[1], matBone);
        skull.position.set(dx, 0.16, dz);
        skull.scaling.set(s, s * 0.85, s);
        skull.rotation.set(rand(0, 3), rand(0, 3), rand(0, 3));
      } else {
        // Snapped spear shaft
        const shaft = mkMesh(debrisGeos[2], matWood);
        shaft.position.set(dx, 0.1, dz);
        shaft.scaling.y = rand(0.71, 1.29);
        shaft.rotation.set(Math.PI / 2 + rand(-0.2, 0.2), rand(0, Math.PI * 2), rand(-0.3, 0.3));
      }
    }

    // A soft coloured light to bathe the arena floor.
    const light = new PointLight('debris', Vector3.Zero(), scene);
    light.diffuse = hexToColor3(hex);
    light.intensity = 3.0;
    light.range = 26;
    light.position.set(cx, 3.5, cz);
  }
  // Guardian arenas — one per guardian (see CONFIG.guardians). Each seals
  // the player inside with an arcane barrier until the guardian falls.
  CONFIG.guardians.forEach((g, i) => buildBossArena(g.x, g.z, g.color, i));

  /* ---- Stone Fire Braziers (Warm ember illumination along the roads) ---- */
  // Light budget: every real point light is paid for by every shader in the
  // scene, so the long colonnade stretch runs flame-only — the lit pairs at
  // the spawn yard and the plaza mouth already pool light across the spine.
  const FLAME_ONLY = true;
  const braziers = [];
  const brazierPositions = [
    [-6.5, 136], [6.5, 136],                    // spawn yard mouth
    [-7, 112, FLAME_ONLY], [7, 112, FLAME_ONLY], // colonnade mid — flame-only to
                                                 // pay for the 2 new arena lights
    [-7.5, 84, FLAME_ONLY], [7.5, 84, FLAME_ONLY],   // colonnade north
    [-7.5, 46, FLAME_ONLY], [7.5, 46, FLAME_ONLY],   // open approach
    [-8, 14], [8, 14],                          // rune-plaza south gate
    [-8, -96], [8, -96],                        // sanctum fog-gate approach
  ];

  const brazierMat = standardMat(scene, { color: 0x242a36, roughness: 0.85 });
  // Hotter than the base orange (emissive > 1 blooms through the threshold
  // and feeds the GlowLayer) — the flames were reading as flat props.
  const brazierFireMat = unlitMat(scene, {
    name: 'brazierFire',
    color: FIRE_ORANGE,
    emissive: 0xffa24d, emissiveI: 1.05,
    transparent: true, opacity: 0.95,
  });
  // Additive halo sprite shared by every fire: a soft glow blob that gives
  // the flame-only stretch real luminance without spending a light slot.
  const brazierHaloMat = unlitMat(scene, {
    name: 'brazierHalo',
    emissiveTexture: fireGlowTex, emissive: 0xff9440, emissiveI: 0.55,
    alpha: 0.55,
  });
  brazierHaloMat.alphaMode = Engine.ALPHA_ADD;
  brazierHaloMat.disableDepthWrite = true;
  brazierHaloMat.fogEnabled = false;   // firelight burns THROUGH the mist
  // Warm ember spill on the stone beneath each bowl (static, frozen).
  const brazierEmberMat = unlitMat(scene, {
    name: 'brazierEmber',
    emissiveTexture: fireGlowTex, emissive: 0xff7a26, emissiveI: 0.45,
    alpha: 0.32,
  });
  brazierEmberMat.alphaMode = Engine.ALPHA_ADD;
  brazierEmberMat.disableDepthWrite = true;
  brazierEmberMat.fogEnabled = false;

  brazierPositions.forEach(([x, z, flameOnly]) => {
    const post = mkMesh(cyl(0.44, 0.6, 1.8, 8), brazierMat);
    post.position.set(x, 0.9, z);
    colliders.push({ x, z, r: 0.9 });

    const bowl = mkMesh(cyl(0.9, 0.5, 0.65, 8), brazierMat);
    bowl.position.set(x, 1.9, z);

    const flame = mkMesh(cone(0.55, 1.25, 7), brazierFireMat);
    flame.position.set(x, 2.6, z);

    // Glow blob + ember disc (both billboard/static as noted in SceneBuilder)
    const halo = mkMesh(disc(1.15), brazierHaloMat);
    halo.position.set(x, 2.7, z);
    halo.billboardMode = Mesh.BILLBOARDMODE_ALL;
    halo.isPickable = false;

    const ember = mkMesh(disc(1.6), brazierEmberMat);
    ember.position.set(x, 0.08, z);
    ember.rotation.x = Math.PI / 2;   // flat on the stone
    ember.isPickable = false;

    let light = null;
    if (!flameOnly) {
      light = new PointLight('bonfire', Vector3.Zero(), scene);
    light.diffuse = hexToColor3(FIRE_ORANGE);
    light.intensity = 4.5;
    light.range = 25;
      light.position.set(x, 3.0, z);
    }

    braziers.push({ flame, halo, light, baseIntensity: 4.5 });   // matches light.intensity set above
  });

  /* ---- Ruined Landmark Arches (Phase D sightlines along outer spurs) ---- */
  const archSites = [
    [-54, -18, 0.35],
    [54, -18, -0.35],
    [-92, -138, 0.7],
    [92, -138, -0.7],
  ];
  const archPillarGeo = box(1.5, 7.2, 1.5);
  const archLintelGeo = box(9.4, 1.1, 1.7);
  archSites.forEach(([ax, az, rotY]) => {
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);
    const halfSpan = 3.6;
    const lx = ax - c * halfSpan;
    const lz = az + s * halfSpan;
    const rx = ax + c * halfSpan;
    const rz = az - s * halfSpan;

    const pL = mkMesh(archPillarGeo, matStone);
    pL.position.set(lx, 3.6, lz);
    pL.rotation.y = rotY;
    colliders.push({ x: lx, z: lz, r: 1.15 });

    const pR = mkMesh(archPillarGeo, matStone);
    pR.position.set(rx, 3.6, rz);
    pR.rotation.y = rotY;
    colliders.push({ x: rx, z: rz, r: 1.15 });

    const lintel = mkMesh(archLintelGeo, matStoneDark);
    lintel.position.set(ax, 7.3, az);
    lintel.rotation.y = rotY;
    lintel.rotation.z = 0.05 * (ax < 0 ? 1 : -1); // slight weathered tilt
  });

  /* ---- Outer Perimeter Wall Ring (one south opening) ---- */
  const wallSegments = 96;   // bigger circumference needs more, shorter chunks
  // a = (i / segments) * 2π — so a = +90° (due south, +z, facing the rise
  // yard) is i = segments / 4 = 17 for 68 segments.
  const wallSouthIndex = Math.round(wallSegments / 4) % wallSegments;
  for (let i = 0; i < wallSegments; i += 1) {
    if (i === wallSouthIndex) continue;
    const a = (i / wallSegments) * Math.PI * 2;
    const h = rand(6.5, 12.0);
    const w = rand(21.0, 24.0);   // ≈ chord length at r = 244 / 68 segments
    const wall = mkMesh(box(w, h, rand(2.4, 3.6)), matStone);
    wall.position.set(Math.cos(a) * CONFIG.arena.wallRadius, h / 2, Math.sin(a) * CONFIG.arena.wallRadius);
    wall.rotation.y = -a + Math.PI / 2;
    wall.rotation.z = rand(-0.04, 0.04);
    obstacles.push(wall);
    colliders.push({ x: wall.position.x, z: wall.position.z, r: w * 0.58 });
  }

  /* ---- Terrain structure: cliff lines (ridges/flanks) + outer backdrop.
     Runs BEFORE prop scatter so every fire/prop/tuft avoids the rocks. ---- */
  const T = CONFIG.terrain;
  for (const L of T.cliffLines) {
    const dx = L.x2 - L.x1;
    const dz = L.z2 - L.z1;
    const spacing = L.count > 1 ? Math.hypot(dx, dz) / (L.count - 1) : 99;
    for (let i = 0; i < L.count; i += 1) {
      const t = L.count > 1 ? i / (L.count - 1) : 0.5;
      // Walkable pass: skip the formation at gapAt, leaving one rock-width gap.
      if (L.gapAt != null && L.count > 1 && Math.abs(t - L.gapAt) < 0.5 / (L.count - 1)) continue;
      const x = L.x1 + dx * t + rand(-1.6, 1.6);
      const z = L.z1 + dz * t + rand(-1.6, 1.6);
      const r = rand(T.rock.radius[0], T.rock.radius[1]);
      // The mountain IS the heightfield now — leave a low crest boulder as
      // a silhouette anchor (the static post-pass lifts it onto the slope)
      // and keep the collider band so the crest line stays unclimbable
      // while the slopes below it are walkable.
      const h = rand(T.rock.height[0], T.rock.height[1]) * 0.32;
      const slab = i % 3 === 2;   // every third formation is a tilted slab
      const rock = mkMesh(slab ? box(r * 1.5, h, r * 1.2) : cyl(r * 0.75, r * 0.45, h, 6), matStoneDark);
      rock.position.set(x, h / 2 - 0.9, z);
      rock.rotation.y = rand(0, Math.PI * 2);
      rock.rotation.z = rand(-0.08, 0.08);
      obstacles.push(rock);
      // Collider covers the crest band AND the spacing between neighbours,
      // so solid lines have no walkable seams (jitter can't open one).
      colliders.push({ x, z, r: Math.max(r * 0.95, spacing * 0.62) });
    }
  }
  // (Fake backdrop peak cones removed — the perimeter bowl + ridge relief
  // ARE the horizon now; cardboard-cutout mountains read as a depth layer.)

  /* ---- Prop placement rules (F2) — one predicate for every scatter ---- */
  const P = CONFIG.world.props;
  // CommitQuest pushes this collider AFTER buildWorld runs, so it is checked
  // explicitly: props must never crowd the sealed fog gate.
  const commitGate = { x: 0, z: CONFIG.boss.sanctumGateZ, r: 8.5 };
  const propFootprints = [];   // visual-only props still keep their own spacing

  const clearOfHuskSpawns = (x, z, d) => {
    for (let i = 0; i < CONFIG.husk.spawns.length; i += 1) {
      const s = CONFIG.husk.spawns[i];
      if (Math.hypot(x - s.x, z - s.z) < d) return false;
    }
    return true;
  };

  /** Every F2 rule: >20m spawn, >6m road centrelines, >10m guardian centres
      and checkpoint fires, >0.95m from ALL colliders (incl. the fog gate),
      inside the wall, and never on top of another prop or a husk spawn. */
  const propSpotClear = (x, z, extra = 0) => {
    if (Math.hypot(x - spawnAnchor.x, z - spawnAnchor.z) < P.spawnClear + extra) return false;
    if (distToRoads(x, z) < P.roadClear + extra) return false;
    if (Math.hypot(x, z) > P.scatterRadius - extra) return false;
    if (!clearOfHuskSpawns(x, z, 4 + extra)) return false;
    for (let i = 0; i < CONFIG.guardians.length; i += 1) {
      const g = CONFIG.guardians[i];
      if (Math.hypot(x - g.x, z - g.z) < P.guardianClear + extra) return false;
      if (Math.hypot(x - g.x, z - (g.z + 14)) < P.guardianClear + extra) return false;
    }
    if (Math.hypot(x - commitGate.x, z - commitGate.z) < commitGate.r + P.colliderClear + extra) return false;
    for (let i = 0; i < colliders.length; i += 1) {
      const c = colliders[i];
      if (Math.hypot(x - c.x, z - c.z) < c.r + P.colliderClear + extra) return false;
    }
    for (let i = 0; i < propFootprints.length; i += 1) {
      const f = propFootprints[i];
      if (Math.hypot(x - f.x, z - f.z) < f.r + P.colliderClear + extra) return false;
    }
    return true;
  };

  /** Rejection-sample `count` clear spots inside the wall ring. */
  const scatterSpots = (count, extra = 0, minRadius = 0) => {
    const spots = [];
    for (let tries = 0; spots.length < count && tries < count * 90; tries += 1) {
      const a = rand(0, Math.PI * 2);
      const r = Math.sqrt(Math.random()) * P.scatterRadius;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (r < minRadius) continue;
      if (propSpotClear(x, z, extra)) spots.push({ x, z });
    }
    return spots;
  };

  /** Reserve a spot: visual footprint always, hard collider when asked. */
  const reserveSpot = (spot, r, solid = 0) => {
    propFootprints.push({ x: spot.x, z: spot.z, r });
    if (solid > 0) colliders.push({ x: spot.x, z: spot.z, r: solid });
  };

  /* ---- Scattered Gothic Rubble (ONE instanced draw call) ---- */
  const rubbleCount = P.rubble;
  const rubbleGeo = MeshBuilder.CreatePolyhedron('rubble', { type: 2, size: 1 }, scene);   // dodecahedron
  const rubbleSpots = [];
  const rubbleSizes = [];
  for (let tries = 0; rubbleSpots.length < rubbleCount && tries < rubbleCount * 90; tries += 1) {
    const a = rand(0, Math.PI * 2);
    const r = rand(12, P.scatterRadius);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!propSpotClear(x, z)) continue;
    const size = rand(0.35, 1.1);
    rubbleSpots.push({ x, z, yaw: rand(0, Math.PI * 2) });
    rubbleSizes.push(size);
    // Keep every arena's fighting circle and every checkpoint fire clear —
    // a random rock carrying a collider could otherwise land inside a sealed
    // duel (or bury a bonfire).
    reserveSpot(rubbleSpots[rubbleSpots.length - 1], size * 1.3, size > 0.7 ? size * 1.3 : 0);
  }
  if (rubbleSpots.length > 0) {
    rubbleSpots.forEach((p, i) => {
      const s = rubbleSizes[i];
      const inst = i === 0 ? rubbleGeo : rubbleGeo.createInstance('rubble' + i);
      inst.position.set(p.x, s * 0.55 + terrainHeight(p.x, p.z), p.z);
      inst.rotation.set(rand(0, 3), rand(0, 3), rand(0, 3));
      inst.scaling.set(s, s * rand(0.7, 1.1), s);
      inst.isPickable = false;   // decorative only — instanced raycasts cost
      inst.freezeWorldMatrix();  // rubble never moves — skip per-frame matrix recompute
      inst.doNotSyncBoundingInfo = true;
    });
    rubbleGeo.isPickable = false;
    // Culled per instance (see fillInstances) — no alwaysSelectAsActiveMesh.
    rubbleGeo.material = matStoneDark;
  }

  /* ---- Overgrown Grass Tufts (single instanced draw call) ---- */
  const bladeTex = createGrassBladeTexture();
  const grassTuftMat = standardMat(scene, {
    map: bladeTex,
    alphaTest: 0.5,
    backFaceCulling: false,
    roughness: 1.0,
    metalness: 0.0,
  });
  // One tuft geometry per propChunkSize cell is built further down; there is
  // no map-wide source mesh (it would have been drawn every frame anyway).

  // Keep tufts off the roads, spawn yard, rune plaza, arenas and fires.
  const tuftBanned = (x, z) => {
    // Pilgrim spine corridor: (0,150) → plaza → fog gate (0,-112)
    if (Math.abs(x) < CONFIG.world.tuftRoadHalfWidth
      && z > CONFIG.boss.sanctumGateZ - 4 && z < spawnAnchor.z + 6) return true;
    // Four quadrant spur roads (plaza → each guardian arena)
    if (distToSpurs(x, z) < CONFIG.world.tuftSpurHalfWidth) return true;
    if (Math.hypot(x - spawnAnchor.x, z - spawnAnchor.z) < CONFIG.world.tuftSpawnRadius) return true;
    if (Math.hypot(x, z) < CONFIG.world.tuftPlazaRadius) return true;                    // rune plaza center
    for (const g of CONFIG.guardians) {
      if (Math.hypot(x - g.x, z - g.z) < CONFIG.world.tuftGuardianRadius) return true;   // guardian fighting circle
      if (Math.hypot(x - g.x, z - (g.z + 14)) < CONFIG.world.tuftBonfireRadius) return true; // checkpoint fire
    }
    for (const b of CONFIG.bonfires) {
      if (Math.hypot(x - b.x, z - b.z) < CONFIG.world.tuftBonfireRadius) return true;    // scattered wayfire
    }
    for (const [bx, bz] of brazierPositions) {
      if (Math.hypot(x - bx, z - bz) < CONFIG.world.tuftBrazierRadius) return true;      // road brazier base
    }
    return false;
  };

  // Natural clumping: cluster centers first, then tufts within ~1.5m each.
  const tuftClusters = [];
  for (let tries = 0; tuftClusters.length < CONFIG.world.grassClusterCount && tries < 6000; tries += 1) {
    const a = rand(0, Math.PI * 2);
    const r = Math.sqrt(Math.random()) * CONFIG.world.tuftScatterRadius;
    const cx = Math.cos(a) * r;
    const cz = Math.sin(a) * r;
    if (!tuftBanned(cx, cz)) tuftClusters.push({ x: cx, z: cz });
  }

  const tuftSpots = [];
  for (let tries = 0;
    tuftSpots.length < CONFIG.world.grassTufts && tries < CONFIG.world.grassTufts * 50 && tuftClusters.length > 0;
    tries += 1) {
    const c = tuftClusters[tries % tuftClusters.length];
    const a = rand(0, Math.PI * 2);
    const d = Math.sqrt(Math.random()) * 1.5;
    const x = c.x + Math.cos(a) * d;
    const z = c.z + Math.sin(a) * d;
    if (Math.hypot(x, z) > CONFIG.world.tuftScatterRadius) continue;
    if (tuftBanned(x, z)) continue;
    tuftSpots.push({ x, z });
  }

  if (tuftSpots.length > 0) {
    // Thin instances: per-instance transform AND per-instance colour, all in
    // ONE draw call per cell (Babylon's instanced meshes share a single
    // material, so the ashen tint variation needs the thin-instance colour
    // buffer).
    //
    // The field is split into square cells of CONFIG.render.propChunkSize.
    // One mesh spanning the whole 660 m map would have a bounding box that
    // is always in the frustum, so every blade would be transformed and
    // submitted every frame; per-cell meshes are frustum-culled as whole
    // batches, which is where most of the grass cost disappears. Thin
    // instances have no per-instance bounding boxes, so the cell box is
    // rebuilt from the instance matrices instead.
    const cell = CONFIG.render.propChunkSize;
    const cells = new Map();
    for (const p of tuftSpots) {
      const key = `${Math.floor(p.x / cell)}:${Math.floor(p.z / cell)}`;
      let bucket = cells.get(key);
      if (!bucket) { bucket = []; cells.set(key, bucket); }
      bucket.push(p);
    }

    const m = Matrix.Identity();
    const tint = new Color3();
    for (const spots of cells.values()) {
      const geo = createGrassTuftGeometry(scene, 3);
      geo.material = grassTuftMat;
      const n = spots.length;
      const mats = new Float32Array(n * 16);
      const cols = new Float32Array(n * 4);
      spots.forEach((p, i) => {
        Matrix.ComposeToRef(
          new Vector3(rand(0.4, 0.8), rand(0.35, 0.62), rand(0.4, 0.8)),
          Quaternion.RotationAxis(Vector3.Up(), rand(0, Math.PI * 2)),
          new Vector3(p.x, terrainHeight(p.x, p.z), p.z),
          m
        );
        m.copyToArray(mats, i * 16);
        // Per-instance ashen mossy variation — dead greens through sickly browns
        tint.copyFrom(hslColor3(rand(78, 118) / 360, rand(0.1, 0.28), rand(0.32, 0.62)));
        cols[i * 4] = tint.r; cols[i * 4 + 1] = tint.g; cols[i * 4 + 2] = tint.b; cols[i * 4 + 3] = 1;
      });
      geo.thinInstanceSetBuffer('matrix', mats, 16, true);
      geo.thinInstanceSetBuffer('color', cols, 4, true);   // auto-enables INSTANCESCOLOR on the material
      geo.thinInstanceRefreshBoundingInfo(true);           // box = this cell only
      geo.isPickable = false;                              // decorative only — raycasts cost
      geo.freezeWorldMatrix();
      geo.doNotSyncBoundingInfo = true;
    }
  }

  /* ---- Gnarled Dead Trees (F2: 10 → 26, ONE instanced draw call) ---- */
  const treeParts = [{
    geo: cyl(0.34, 0.8, 8.6, 7),
    y: 4.3, rz: 0.06, color: 0x332a20,          // bent, tapering trunk
  }, {
    geo: cone(1.05, 1.1, 7),
    y: 0.4, color: 0x2b231b,                     // root flare biting into the mud
  }];
  for (let b = 0; b < 6; b += 1) {
    const th = rand(0.55, 1.15);                 // tilt away from vertical
    const ph = (b / 6) * Math.PI * 2 + rand(-0.35, 0.35);
    const len = rand(2.4, 4.4);
    const h = rand(4.4, 7.2);
    treeParts.push({
      geo: cyl(0.05, 0.18, len, 5),
      x: Math.cos(ph) * Math.sin(th) * len * 0.5,
      y: h + Math.cos(th) * len * 0.5,
      z: -Math.sin(ph) * Math.sin(th) * len * 0.5,
      rz: th,
      ry: ph,
      color: 0x2f271e,
    });
  }
  const treeGeo = mergeParts(treeParts);
  const matTree = standardMat(scene, { vertexColors: true, roughness: 0.96 });

  const treeTarget = P.deadTrees;
  const treeSpots = [];
  const addTreeSpot = (x, z) => {
    if (!propSpotClear(x, z, 1.0)) return false;
    treeSpots.push({ x, z });
    reserveSpot({ x, z }, 2.2, 1.2);   // canopy spread (visual) + trunk (solid)
    return true;
  };

  // ~half the grove lines the roads: spawn → plaza → quadrant spurs
  const roadTreeTarget = Math.ceil(treeTarget * 0.55);
  for (let tries = 0; treeSpots.length < roadTreeTarget && tries < 1600; tries += 1) {
    const s = roadSegments[Math.floor(Math.random() * roadSegments.length)];
    const t = rand(0.05, 0.95);
    const px = s.x1 + (s.x2 - s.x1) * t;
    const pz = s.z1 + (s.z2 - s.z1) * t;
    const vx = s.x2 - s.x1;
    const vz = s.z2 - s.z1;
    const len = Math.hypot(vx, vz) || 1;
    const side = Math.random() < 0.5 ? -1 : 1;
    const off = rand(9, 17);
    addTreeSpot(px + (-vz / len) * off * side, pz + (vx / len) * off * side);
  }
  // the rest stand free in the overgrowth
  for (const s of scatterSpots(treeTarget - treeSpots.length, 1.0)) {
    addTreeSpot(s.x, s.z);
    if (treeSpots.length >= treeTarget) break;
  }
  if (treeSpots.length > 0) {
    const trees = makeMergedMesh(scene, treeGeo, matTree, 'trees');
    fillInstances(trees, treeSpots, null, {
      scaleJitter: 0.16,
    });
    trees.metadata = { blocksCamera: true };
    obstacles.push(trees);   // camera still pulls in behind a trunk
  }

  /* ---- Low-poly dark-fantasy props (F2) — shared geoms, instanced ---- */
  const matPropStone = standardMat(scene, { vertexColor: true, roughness: 0.9, metalness: 0.05 });
  const matPropWood = standardMat(scene, { vertexColor: true, roughness: 0.95 });
  const matPropBone = standardMat(scene, { vertexColor: true, roughness: 0.85 });
  const matPuddle = standardMat(scene, { color: 0x171c24, roughness: 0.14, metalness: 0.3 });
  // Standing water = the strongest reflector in the world: near-mirror
  // gloss (power 110 × high alpha) so the moon glints off every puddle.
  wetStone(matPuddle, envTex, 0.59, {
    power: 110,
    glossOpts: { baseAlpha: 0.72, patches: 18, streaks: 6, speckle: 700 },
    refl: { facing: 0.4, grazing: 1.0, tint: 0xd2e2ff, bias: 0.3, power: 2.6 },
  });

  /** Place `count` props under the F2 rules, then build ONE merged+instanced field. */
  const buildPropField = (count, geo, mat, opts = {}) => {
    const { extra = 0, radius = 1.0, solid = 0, minRadius = 0, meshOpts = {}, custom = null, obstacle = false } = opts;
    const spots = scatterSpots(count, extra, minRadius);
    spots.forEach((s) => reserveSpot(s, radius, solid));
    if (spots.length === 0) return null;
    const isMerged = !!(geo && geo.parts);
    const base = isMerged ? makeMergedMesh(scene, geo, mat, 'prop') : geo;
    if (!isMerged && mat) base.material = mat;
    if (custom) custom(base, spots);
    else fillInstances(base, spots, null, meshOpts);
    if (obstacle) { base.metadata = { blocksCamera: true }; obstacles.push(base); }   // camera collision needs a live raycast
    else {
      // decorative only — instanced raycasts cost
      base.isPickable = false;
      const insts = base.instances || [];
      for (let i = 0; i < insts.length; i += 1) insts[i].isPickable = false;
    }
    return base;
  };

  /* Gibbet cages ×4 — rusted frame + hanged remnant (collider r1.0) */
  const cageParts = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      cageParts.push({ geo: box(0.13, 3.4, 0.13), x: sx * 0.7, y: 1.7, z: sz * 0.7, color: 0x2a2520 });
      cageParts.push({ geo: box(0.1, 0.1, 1.54), x: sx * 0.7, y: 3.32, color: 0x2a2520 });
      cageParts.push({ geo: box(1.54, 0.1, 0.1), z: sz * 0.7, y: 3.32, color: 0x2a2520 });
    }
  }
  for (let i = -1; i <= 1; i += 1) {
    cageParts.push({ geo: cyl(0.035, 0.035, 3.1, 4), x: i * 0.35, y: 1.62, z: 0.68, color: 0x3b3a36 });
    cageParts.push({ geo: cyl(0.035, 0.035, 3.1, 4), x: i * 0.35, y: 1.62, z: -0.68, color: 0x3b3a36 });
    cageParts.push({ geo: cyl(0.035, 0.035, 3.1, 4), x: 0.68, y: 1.62, z: i * 0.35, color: 0x3b3a36 });
    cageParts.push({ geo: cyl(0.035, 0.035, 3.1, 4), x: -0.68, y: 1.62, z: i * 0.35, color: 0x3b3a36 });
  }
  cageParts.push({ geo: box(1.8, 0.16, 1.8), y: 3.5, color: 0x241f1a });   // roof slab
  cageParts.push({ geo: box(1.7, 0.14, 1.7), y: 0.07, color: 0x241f1a });   // floor
  cageParts.push({ geo: sph(0.2, 7, 6), y: 2.25, color: 0x9a958a });     // occupant skull
  cageParts.push({ geo: cyl(0.07, 0.1, 0.9, 5), y: 1.65, color: 0x8e897d }); // spine
  buildPropField(P.gibbetCages, mergeParts(cageParts), matPropWood, {
    extra: 0.4, radius: 1.3, solid: 1.0, obstacle: true,
  });

  /* Skull totems ×6 — iron-pinned bone shrine (collider r0.5) */
  const totemParts = [
    { geo: box(0.62, 0.22, 0.62), y: 0.11, color: 0x3f4552 },
    { geo: box(0.4, 1.9, 0.4), y: 1.05, rz: 0.04, color: 0x4a5160 },
    { geo: sph(0.27, 8, 7), y: 2.2, sy: 1.08, color: 0xa8a296 },
    { geo: box(0.2, 0.16, 0.24), y: 2.05, z: 0.16, color: 0x1b1a18 },      // jaw shadow
    { geo: cone(0.07, 0.42, 5), x: 0.24, y: 2.45, rz: -0.55, color: 0x8d8778 },
    { geo: cone(0.07, 0.42, 5), x: -0.24, y: 2.45, rz: 0.55, color: 0x8d8778 },
    { geo: cyl(0.03, 0.03, 1.4, 4), y: 1.4, x: 0.16, color: 0x2e2e33 }, // iron spike
  ];
  buildPropField(P.skullTotems, mergeParts(totemParts), matPropStone, {
    extra: 0.2, radius: 0.8, solid: 0.5,
  });

  /* Crooked gravestones ×40 — one instanced field, no colliders */
  const graveParts = [
    { geo: box(1.0, 0.24, 0.52), y: 0.12, color: 0x474d58 },
    { geo: box(0.68, 1.1, 0.15), y: 0.78, rx: -0.07, color: 0x585f6b },
    { geo: box(0.7, 0.16, 0.17), y: 1.38, rx: -0.07, rz: 0.12, color: 0x525966 },
    { geo: box(0.12, 0.44, 0.05), y: 0.9, z: 0.1, rx: -0.07, color: 0x3f4551 },  // carved cross
    { geo: box(0.3, 0.1, 0.05), y: 1.0, z: 0.1, rx: -0.07, color: 0x3f4551 },
  ];
  buildPropField(P.gravestones, mergeParts(graveParts), matPropStone, {
    extra: 0.2, radius: 0.7,
    custom: (mesh, spots) => {
      spots.forEach((p, i) => {
        const s = rand(0.8, 1.25);
        instanceMatrixAt(mesh, i, {
          position: { x: p.x, y: 0, z: p.z },
          rotation: { x: rand(-0.1, 0.1), y: rand(0, Math.PI * 2), z: rand(-0.16, 0.16) },  // crooked lean
          scaling: { x: s, y: rand(0.75, 1.2), z: s },
        });
      });
    },
  });

  /* Thorn thickets ×25 — barbed bramble clumps, no colliders */
  const thornParts = [];
  for (let i = 0; i < 6; i += 1) {
    thornParts.push({
      geo: cone(rand(0.26, 0.44), rand(0.7, 1.35), 5),
      x: rand(-0.42, 0.42), y: rand(0.32, 0.6), z: rand(-0.42, 0.42),
      rx: rand(-0.35, 0.35), rz: rand(-0.35, 0.35),
      color: i % 2 === 0 ? 0x2e2a1c : 0x3a331f,
    });
  }
  buildPropField(P.thornThickets, mergeParts(thornParts), matPropWood, {
    extra: 0.2, radius: 0.8,
    meshOpts: { scaleJitter: 0.3, tint: { h: [0.07, 0.11], s: 0.18, l: [0.7, 1.0] } },
  });

  /* Standing runestones ×8 — cracked warding monoliths (collider r1.0) */
  const runestoneParts = [
    { geo: box(1.2, 0.3, 0.64), y: 0.15, color: 0x454c58 },
    { geo: box(1.0, 2.5, 0.46), y: 1.4, rz: 0.03, color: 0x525a68 },
    { geo: box(0.46, 1.5, 0.08), y: 1.6, z: 0.24, rz: 0.03, color: 0x272d3c },  // rune channel
    { geo: box(0.12, 1.5, 0.08), y: 1.6, z: 0.25, rz: 0.16, color: 0x272d3c },
    { geo: box(1.0, 0.1, 0.5), y: 2.6, rx: 0.12, color: 0x4a515e },             // broken crown
  ];
  buildPropField(P.runestones, mergeParts(runestoneParts), matPropStone, {
    extra: 0.3, radius: 1.2, solid: 1.0, obstacle: true,
  });

  /* Broken robed statues ×6 — headless penitents (collider r1.0) */
  const statueParts = [
    { geo: box(0.8, 0.26, 0.8), y: 0.13, color: 0x4a515e },
    { geo: cone(0.56, 1.8, 7), y: 1.0, color: 0x5b6270 },          // robe
    { geo: cyl(0.3, 0.46, 0.7, 7), y: 2.1, rz: 0.06, color: 0x626a79 },
    { geo: box(0.9, 0.22, 0.36), y: 2.5, rz: 0.12, color: 0x585f6d },  // shoulders
    { geo: cyl(0.13, 0.15, 0.2, 6), y: 2.66, color: 0x4d5462 },    // snapped neck
    { geo: box(0.15, 0.85, 0.15), x: 0.5, y: 0.5, rz: 0.35, color: 0x5b6270 }, // arm stub
    { geo: sph(0.2, 7, 6), x: 0.55, y: 0.2, z: 0.36, rx: 0.6, color: 0x6a7280 }, // fallen head
  ];
  buildPropField(P.brokenStatues, mergeParts(statueParts), matPropStone, {
    extra: 0.3, radius: 1.2, solid: 1.0, obstacle: true,
  });

  /* Cairns ×10 — waymarker stone stacks, no colliders */
  const cairnParts = [
    { geo: cyl(0.6, 0.72, 0.34, 7), y: 0.17, color: 0x4e545f },
    { geo: cyl(0.46, 0.58, 0.3, 7), y: 0.48, ry: 0.5, color: 0x565d69 },
    { geo: cyl(0.32, 0.44, 0.26, 7), y: 0.75, ry: 1.1, color: 0x4a505b },
    { geo: cyl(0.18, 0.3, 0.22, 7), y: 0.98, ry: 1.8, color: 0x5b6270 },
  ];
  buildPropField(P.cairns, mergeParts(cairnParts), matPropStone, {
    extra: 0.2, radius: 0.8,
    meshOpts: { scaleJitter: 0.25, tint: { h: [0.55, 0.6], s: 0.04, l: [0.75, 1.0] } },
  });

  /* Mud puddles ×20 — standing black water, one instanced disc field */
  const puddleGeo = MeshBuilder.CreateDisc('puddle', disc(1, 12), scene);
  puddleGeo.rotation.x = Math.PI / 2;   // lay flat, normal +Y
  buildPropField(P.puddles, puddleGeo, matPuddle, {
    // Footprint matches the widest jittered scale (2.6) so two exactly
    // coplanar discs can never overlap and z-fight.
    extra: 0.6, radius: 2.7,
    custom: (mesh, spots) => {
      spots.forEach((p, i) => {
        instanceMatrixAt(mesh, i, {
          position: { x: p.x, y: 0.004, z: p.z },
          rotation: { x: Math.PI / 2, y: rand(0, Math.PI * 2), z: 0 },
          scaling: { x: rand(1.1, 2.6), y: 1, z: rand(0.8, 1.8) },
        });
      });
    },
  });

  /* Bone piles ×8 — tithes to the old gods, no colliders */
  const boneParts = [
    { geo: sph(0.21, 7, 6), y: 0.17, rx: 0.3, color: 0x9d988c },
    { geo: cyl(0.05, 0.06, 0.95, 5), y: 0.07, rx: Math.PI / 2, rz: 0.4, color: 0x8f8a7e },
    { geo: cyl(0.05, 0.06, 0.8, 5), x: 0.3, y: 0.07, rx: Math.PI / 2, rz: -0.7, color: 0x867f73 },
    { geo: cyl(0.04, 0.05, 0.7, 5), x: -0.28, y: 0.07, rx: Math.PI / 2, rz: 1.2, color: 0x95907f },
    { geo: sph(0.15, 6, 5), x: 0.44, y: 0.1, z: 0.2, color: 0x8a857a },
  ];
  buildPropField(P.bonePiles, mergeParts(boneParts), matPropBone, {
    extra: 0.2, radius: 0.8,
  });

  /* Broken flagstone patches (F1) — ruined paving out in the overgrowth */
  const patchGeo = MeshBuilder.CreateDisc('patch', disc(1, 7), scene);
  patchGeo.rotation.x = Math.PI / 2;   // lay flat, normal +Y
  {   // scale UVs so the ~1.1m pavers stay believable on a small patch
    const uv = patchGeo.getVerticesData('uv');
    for (let i = 0; i < uv.length; i += 2) { uv[i] *= 0.25; uv[i + 1] *= 0.25; }
    patchGeo.setVerticesData('uv', uv);
  }
  buildPropField(P.flagstonePatches, patchGeo, matFloor, {
    // Footprint matches the widest jittered scale (4.4): patches can't land
    // on each other or on a puddle (both would be coplanar → flicker).
    extra: 0.5, radius: 4.5, minRadius: 22,
    custom: (mesh, spots) => {
      spots.forEach((p, i) => {
        instanceMatrixAt(mesh, i, {
          position: { x: p.x, y: 0.003, z: p.z },
          rotation: { x: Math.PI / 2, y: rand(0, Math.PI * 2), z: 0 },
          scaling: { x: rand(2.4, 4.4), y: 1, z: rand(1.8, 3.4) },
        });
      });
    },
  });

  /* ---- Distant Gothic Castle Keep (beyond the north wall) ---- */
  const castle = new TransformNode('castle', scene);
  const towerPositions = [
    [-30, 0], [-15, 6], [0, 10], [15, 6], [30, 0],
    [-22, -12], [22, -12], [0, -14],
  ];
  towerPositions.forEach(([x, z], i) => {
    const h = i % 2 === 0 ? rand(38, 55) : rand(28, 42);
    const tower = mkMesh(box(rand(10, 14), h, rand(10, 14)), matCastle, 'castleTower');
    tower.position.set(x, h / 2 - 2, z);
    castle.addChild(tower);
    const spire = mkMesh(cone(rand(6, 8), rand(12, 18), 4), matCastle, 'castleSpire');
    spire.position.set(x, h + rand(4, 8), z);
    castle.addChild(spire);

    const windowMat = unlitMat(scene, { color: 0x93c5fd });
    const win = mkMesh(plane(2.0, 5.0), windowMat, 'castleWindow');
    win.position.set(x, h * 0.65, z + 7.2);
    win.rotation.y = Math.PI;   // Babylon planes face -Z: flip so the lit face looks back down the road
    castle.addChild(win);
  });
  const grandKeep = mkMesh(box(26, 44, 16), matCastle, 'castleKeep');
  grandKeep.position.set(0, 20, -18);
  castle.addChild(grandKeep);
  castle.position.set(0, 0, -300);   // outside the enlarged wall ring

  /* ---- Moon + Night Sky ---- */
  const moonMat = unlitMat(scene, { color: 0xdde8ff, fog: false });
  const moon = mkMesh(disc(16, 32), moonMat, 'moon');
  moon.position.set(-110, 130, -220);
  moon.billboardMode = Mesh.BILLBOARDMODE_ALL;   // disc front is -Z: always faces the orbiting camera

  // Halo discs get a radial-gradient alpha sprite: a flat-opacity disc reads
  // as a hard-edged plate against the night sky.
  const haloTex = canvasTexture(createHaloCanvas(), { alpha: true });
  const moonGlow = mkMesh(
    disc(42, 32),
    unlitMat(scene, { map: haloTex, color: 0x8baee8, transparent: true, opacity: 0.14, fog: false }),
    'moonGlow'
  );
  moonGlow.position.copyFrom(moon.position).scaleInPlace(0.98);
  moonGlow.billboardMode = Mesh.BILLBOARDMODE_ALL;

  // Three `Points` → a single thin-instanced micro-sphere mesh (1 draw call,
  // identical silhouette from every camera angle; global twinkle via starMat.alpha).
  const starCount = 650;
  // 1.05-unit spheres at r=470 ≈ 2px points — size scales with the shell so
  // apparent size holds after the map grew (was 0.6 @ r260; the old 1.5-unit
  // spheres blew up into soft white blobs under bloom, well above the 0.55
  // threshold, so this stays far below that angular size).
  const stars = mkMesh(sph(1.05, 5), null, 'stars');
  {
    const matData = new Float32Array(starCount * 16);
    const tmp = new Matrix();
    for (let i = 0; i < starCount; i += 1) {
      const a = rand(0, Math.PI * 2);
      const e = rand(0.1, 1.4);
      const r = 470; // outside the r420 dome, inside maxZ — always surrounds the camera
      Matrix.TranslationToRef(Math.cos(a) * Math.cos(e) * r, Math.sin(e) * r, Math.sin(a) * Math.cos(e) * r, tmp);
      tmp.copyToArray(matData, i * 16);
    }
    stars.thinInstanceSetBuffer('matrix', matData, 16, true);
    stars.isPickable = false;
  }
  const starMat = unlitMat(scene, {
    color: 0xa8c4f0,
    transparent: true,
    opacity: 0.8,
    fog: false,
  });
  stars.material = starMat;

  // Deeper, tinier second starfield — dimmer and further out for depth.
  const faintCount = 420;
  const faintStars = mkMesh(sph(0.75, 4), null, 'faintStars');
  {
    const matData = new Float32Array(faintCount * 16);
    const tmp = new Matrix();
    for (let i = 0; i < faintCount; i += 1) {
      const a = rand(0, Math.PI * 2);
      const e = rand(0.05, 1.5);
      const r = 540; // farthest sky shell — stays under maxZ (1000) from anywhere
      Matrix.TranslationToRef(Math.cos(a) * Math.cos(e) * r, Math.sin(e) * r, Math.sin(a) * Math.cos(e) * r, tmp);
      tmp.copyToArray(matData, i * 16);
    }
    faintStars.thinInstanceSetBuffer('matrix', matData, 16, true);
    faintStars.isPickable = false;
  }
  const faintStarMat = unlitMat(scene, {
    color: 0x8fa6d6,
    transparent: true,
    opacity: 0.4,
    fog: false,
  });
  faintStars.material = faintStarMat;

  /* Milky-way dust: no standalone plane here — the camera far plane
     (maxZ 400) sliced its far corners (~440 from origin) with a hard
     straight edge whenever the player walked to the far side. The band is    baked into the sky-dome texture instead (createSkyGradientCanvas), so it
     can never clip and costs zero extra draws. */

  // Wide outer moon halo — soft atmospheric bloom around the disc.
  const moonHalo2 = mkMesh(
    disc(110, 40),
    unlitMat(scene, { map: haloTex, color: 0x6f92d8, transparent: true, opacity: 0.06, fog: false }),
    'moonHalo2'
  );
  moonHalo2.position.copyFrom(moon.position).scaleInPlace(0.96);
  moonHalo2.billboardMode = Mesh.BILLBOARDMODE_ALL;

  /* Sky dome — a vertical night gradient (zenith near-black → horizon mist
     matching arena.fogColor), so the sky reads deep instead of one flat
     clear colour. Backfaces only. Two fixes over the first attempt:
     - SIZE: radius 420 (map expansion — was 190). The camera wanders up to
       ~345 units from the origin (clamp r340 + camera rig ~4.4), so a
       smaller dome let you walk OUTSIDE it — its circular edge then hung
       in the sky as a visible seam once past r190. 420 clears the r344
       wall with margin, and the shell's far side sits at 345 + 420 = 765
       < maxZ 1000, so the far plane never slices it either.
       Stars/moon/nebula sit OUTSIDE the shell; it never depth-writes, so
       they simply draw over it as before.
     - SHADE: Babylon ignores diffuse textures on unlit (lighting-disabled)
       materials — only the emissive channel renders (see standardMat in
       babylonKit). The gradient therefore feeds emissiveTexture too; with
       white emissive, whichever path the material takes shows the gradient
       instead of a flat white dome. */
  const skyTex = canvasTexture(createSkyGradientCanvas(), {});
  const skyDome = mkMesh(
    { diameter: 840, segments: 32, sideOrientation: Mesh.BACKSIDE },
    unlitMat(scene, {
      map: skyTex,
      emissiveTexture: skyTex,
      emissive: 0xffffff,
      color: 0xffffff,
      fog: false,
    }),
    'skyDome'
  );
  skyDome.material.disableDepthWrite = true;
  skyDome.isPickable = false;

  /* ---- Distant ruined skyline (silhouettes beyond the perimeter) ----
     A ring of black towers/spires at r 368–412 stands in for the fallen
     kingdom this courtyard once belonged to, so the horizon never reads
     as an empty gradient. fog: OFF on purpose — at ~380m the exp2 fog
     would erase them entirely (fog factor ≈ 0.996) and a near-black
     silhouette against the brighter horizon haze is exactly the read we
     want. No colliders, not pickable, one shared unlit material: ~34
     static meshes for a skyline in every direction. */
  const skylineMat = unlitMat(scene, { color: 0x0a0e17, fog: false, name: 'skyline' });
  const SKYLINE_COUNT = 34;
  for (let i = 0; i < SKYLINE_COUNT; i += 1) {
    const a = (i / SKYLINE_COUNT) * Math.PI * 2 + rand(-0.06, 0.06);
    const r = rand(368, 412);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const h = rand(16, 54);
    const w = rand(5, 14);
    const kind = i % 3;
    let m;
    if (kind === 0) m = mkMesh(box(w, h, w * rand(0.6, 1.2)), skylineMat);   // keep tower
    else if (kind === 1) m = mkMesh(cone(w * 0.5, h, 5), skylineMat);        // spire
    else m = mkMesh(cyl(w * 0.38, w * 0.5, h, 7), skylineMat);               // broken column
    m.position.set(x, h / 2, z);
    m.rotation.y = rand(0, Math.PI * 2);
    m.rotation.z = rand(-0.03, 0.03);   // slight lean — ruins, not toys
    m.isPickable = false;
  }

  /* ---- MOODY DARK FANTASY SOULS LIGHTING (Crisp contrast, zero cringe) ----
     Slot budget: 8 lights per shader. Tier 100 = global fill (always first),
     tier 60 = gameplay pools (spawn bonfire + 3 checkpoints + player lantern
     = exactly 5), everything else stays at 0 and only binds if a slot frees
     up — their flames keep glowing via emissive + GlowLayer either way. */
  const hemi = new HemisphericLight('hemi', new Vector3(0, 1, 0), scene);
  hemi.diffuse = hexToColor3(0x5a729e);
  hemi.groundColor = hexToColor3(0x1b2433);
  hemi.intensity = 0.85;   // ambient readability (0.55 crushed the ground to black)
  hemi.renderPriority = 100;

  const moonLight = new DirectionalLight('moon', new Vector3(-40, -85, -30), scene);
  moonLight.diffuse = hexToColor3(0xa0c0f0);
  moonLight.intensity = 2.7;
  moonLight.position.set(40, 85, 30);
  moonLight.renderPriority = 100;

  const fill = new DirectionalLight('fill', new Vector3(30, -40, 20), scene);
  fill.diffuse = hexToColor3(0x2c3850);
  fill.intensity = 1.05;
  fill.renderPriority = 100;

  /* ---- Ambient Animations ----
     `playerPos` drives the per-zone fog-density lerp (null = keep the
     base density, which is what the 'low' tier passes — graphicsConfig
     turns zone fog off there). */
  let elapsed = 0;
  const updateAmbience = (dt, playerPos) => {
    elapsed += dt;
    starMat.alpha = 0.62 + Math.sin(elapsed * 0.7) * 0.12;
    faintStarMat.alpha = 0.32 + Math.sin(elapsed * 1.05 + 2.1) * 0.08;
    setEmissive(runeMat, RUNE, 0.55 + Math.sin(elapsed * 1.5) * 0.18);
    runeLight.intensity = 3.4 + Math.sin(elapsed * 1.5) * 0.8;   // Babylon scale (Three had 16)

    /* ---- Distance gating (graphics performance pass) ----
       A fire past fireActiveDistance is a sub-pixel smudge behind fog:
       skip its flame/halo transform writes and scale its light to zero
       (intensity only — see the `fires` note). Fires re-enter at a
       slightly larger radius so a player standing on the boundary never
       sees them toggle. */
    const gate = CONFIG.render.fireActiveDistance;
    const gateOn2 = (gate * 1.12) * (gate * 1.12);
    const gateOff2 = gate * gate;
    for (let i = 0; i < fires.length; i += 1) {
      const f = fires[i];
      if (playerPos) {
        const dx = f.x - playerPos.x;
        const dz = f.z - playerPos.z;
        const d2 = dx * dx + dz * dz;
        if (f.active === undefined) f.active = d2 < gateOn2;
        else if (f.active && d2 > gateOff2) f.active = false;
        else if (!f.active && d2 < gateOn2) f.active = true;
      } else if (f.active === undefined) {
        f.active = true;
      }
      f.fade = f.active ? Math.min(1, (f.fade ?? 1) + dt * 2) : Math.max(0, (f.fade ?? 1) - dt * 2);
    }

    // Indexed loops, not forEach: this runs every frame and must not
    // allocate a closure per iteration.
    for (let i = 0; i < braziers.length; i += 1) {
      const b = braziers[i];
      const g = fires[i].fade;
      if (g <= 0) continue;                       // out of range — no transform writes
      const flicker = Math.sin(elapsed * 12 + i * 2) * 0.18 + Math.sin(elapsed * 27 + i) * 0.08;
      b.flame.scaling.set(1 + flicker * 0.5, 1 + flicker, 1 + flicker * 0.5);
      if (b.halo) {
        const hs = (1 + flicker * 0.3) * g;
        b.halo.scaling.set(hs, hs, hs);   // glow breathes with the flame
      }
      if (b.light) b.light.intensity = b.baseIntensity * (1 + flicker * 0.35) * g;
    }

    // Guardian-arena braziers flicker in the same rhythm (flame-only corners
    // carry no light to animate — their halo is what sells the fire).
    for (let i = 0; i < arenaFires.length; i += 1) {
      const b = arenaFires[i];
      const g = fires[braziers.length + i].fade;
      if (g <= 0) continue;
      const flicker = Math.sin(elapsed * 11 + i * 1.7) * 0.2 + Math.sin(elapsed * 23 + i) * 0.08;
      b.flame.scaling.set(1 + flicker * 0.5, 1 + flicker, 1 + flicker * 0.5);
      if (b.halo) {
        const hs = (1 + flicker * 0.3) * g;
        b.halo.scaling.set(hs, hs, hs);
      }
      if (b.light) b.light.intensity = b.baseIntensity * (1 + flicker * 0.4) * g;
    }

    // War standards ripple faintly in the midnight air.
    for (let i = 0; i < arenaStandards.length; i += 1) {
      const s = arenaStandards[i];
      s.banner.rotation.y = s.baseYaw + Math.sin(elapsed * 1.3 + i) * 0.06;
      s.banner.rotation.z = s.baseRotZ + Math.sin(elapsed * 0.9 + i * 2) * 0.03;
    }

    /* ---- Per-zone exp2 fog density (own tunables, gfx-owned) ----
       The dread builds toward the northern sanctum (thick grave-mist on
       the fog-gate approach) and the outer hunting belt carries a deeper
       distance haze; the plaza stays at the clear CONFIG baseline. The
       lerp (not a snap) means crossing a zone edge never pops. */
    let mult = 1;
    if (playerPos) {
      if (playerPos.z < -70) {
        mult *= 1 + 1.1 * Math.min(1, (-70 - playerPos.z) / 90);   // → ×2.1 at z ≈ -160
      }
      const rr = Math.hypot(playerPos.x, playerPos.z);
      if (rr > 190) {
        mult *= 1 + 0.5 * Math.min(1, (rr - 190) / 70);            // → ×1.5 at r ≈ 260
      }
    }
    const target = CONFIG.arena.fogDensity * Math.min(mult, 2.6);
    scene.fogDensity += (target - scene.fogDensity) * Math.min(1, dt * 1.6);
  };

  /* Seat every static on the terrain, then freeze world matrices. Hundreds
     of walls/props/pillars/rocks never move, but Babylon recomputes every
     mesh's world matrix (and its bounds) each frame — freezing skips that
     per-frame CPU cost. Only transform-animated meshes are excluded:
     brazier + arena flames scale-flicker and war standards ripple, so
     freezing those would freeze the motion too. Material-only animation
     (runes, star alpha) is safe to freeze. */
  const animatedMeshes = new Set();
  // Materials whose COLOUR or ALPHA is animated per frame (stars twinkle,
  // runes pulse). A frozen material stops re-uploading its uniforms, so
  // these must never be frozen — everything else is handed to Engine.
  const animatedMaterials = new Set([starMat, faintStarMat, runeMat]);
  for (let i = 0; i < braziers.length; i += 1) {
    animatedMeshes.add(braziers[i].flame);
    if (braziers[i].halo) animatedMeshes.add(braziers[i].halo);   // billboard must not freeze
  }
  for (let i = 0; i < arenaFires.length; i += 1) {
    animatedMeshes.add(arenaFires[i].flame);
    if (arenaFires[i].halo) animatedMeshes.add(arenaFires[i].halo);
  }
  for (let i = 0; i < arenaStandards.length; i += 1) animatedMeshes.add(arenaStandards[i].banner);
  for (const m of staticMeshes) {
    m.position.y += terrainHeight(m.position.x, m.position.z);
    if (!animatedMeshes.has(m)) {
      m.freezeWorldMatrix();
      // The transform can no longer change, so its bounding box cannot
      // either — skip the per-frame bounds re-sync. freezeWorldMatrix()
      // computed the world matrix first, so the box is current.
      m.doNotSyncBoundingInfo = true;
    }
  }
  // The flat ground plane is static too — freeze it (saves its bounds recompute).
  const groundMesh = scene.getMeshByName('ground');
  if (groundMesh) {
    groundMesh.freezeWorldMatrix();
    groundMesh.doNotSyncBoundingInfo = true;
  }

  /* ---- Static material list (graphics performance pass) ----
     Every material in the scene that is never edited per frame, handed to
     Engine so it can freeze() them AFTER the light/shadow set is final
     (and thaw them for a few frames whenever a light toggles). Animated
     ones are excluded above; entity materials are never listed because
     hit-flash and death-fade rewrite their colours. */
  const staticMaterials = [];
  for (const mat of scene.materials) {
    if (animatedMaterials.has(mat)) continue;
    if (mat.name === 'starMat' || mat.name === 'faintStarMat') continue;
    staticMaterials.push(mat);
  }

  /* ---- Distance-gated fire set ----
     Every flame/halo/light pair in the world, so Engine can skip the
     animation and dim the light of fires the player cannot see. Lights are
     gated by INTENSITY, never setEnabled(): toggling a light re-sorts the
     mesh light lists and marks every shader's defines dirty. */
  const fires = [];
  for (let i = 0; i < braziers.length; i += 1) {
    const b = braziers[i];
    fires.push({ x: b.flame.position.x, z: b.flame.position.z, flame: b.flame, halo: b.halo, light: b.light });
  }
  for (let i = 0; i < arenaFires.length; i += 1) {
    const b = arenaFires[i];
    fires.push({ x: b.flame.position.x, z: b.flame.position.z, flame: b.flame, halo: b.halo, light: b.light });
  }

  /* ---- Audio emitter anchors (docs/INTEGRATION.md hand-off) ----
     The world OWNS these coordinates (the AudioManager's default table
     duplicates them); Engine re-registers this list with addEmitter() so
     the duplicate ROAD/arena/foggate arrays can be deleted upstream.
     ids match AudioManager's default keys exactly. */
  const audioEmitters = [];
  brazierPositions.forEach(([x, z], i) => {
    audioEmitters.push({ id: `br_${i}`, x, z, kind: 'fire', gain: 0.5 });
  });
  {
    const R = CONFIG.world.arenaBrazierRadius;
    CONFIG.guardians.forEach((g) => {
      [45, 135, 225, 315].forEach((deg, k) => {
        const a = (deg * Math.PI) / 180;
        audioEmitters.push({
          id: `ab_${g.id}_${k}`,
          x: g.x + Math.cos(a) * R,
          z: g.z + Math.sin(a) * R,
          kind: 'fire',
          gain: 0.55,
        });
      });
    });
  }
  audioEmitters.push({
    id: 'foggate', x: 0, y: 2.6, z: CONFIG.boss.sanctumGateZ, kind: 'fog', gain: 1,
  });

  return { scene, obstacles, colliders, updateAmbience, audioEmitters, staticMaterials, fires };
}
