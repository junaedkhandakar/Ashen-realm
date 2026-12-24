/* ============================================================
   babylonKit — small compat layer that keeps entity code
   written in familiar Three.js shapes while running on
   Babylon.js.

   Provides:
      • TransformNode.traverse(fn) / getObjectByName(name)
        (recursive helpers Babylon lacks, patched once at import)
      • canvasTexture()  — DynamicTexture from a painted <canvas>
        (procedural textures only, per project rules)
      • standardMat() / unlitMat() — material factories mirroring
        MeshStandardMaterial / MeshBasicMaterial options
      • hexToColor3 / color3ToHex

   Babylon is LEFT-handed; positions (x,y,z) map 1:1 with the
   old Three world, but rotations about Y invert sign — entity
   facing uses `mesh.rotation.y = -facing` (see Engine notes).
   ============================================================ */

import {
  TransformNode,
  StandardMaterial,
  Material,
  DynamicTexture,
  Texture,
  Color3,
  Color4,
  FresnelParameters,
  Matrix,
  Quaternion,
  Vector3,
  VertexData,
  Ray,
  Engine,
  Mesh,
} from '@babylonjs/core';

/* ---------------- node helpers (patched once) ---------------- */
if (!TransformNode.prototype.traverse) {
  TransformNode.prototype.traverse = function traverse(fn) {
    fn(this);
    // Children may be any Node subtype (e.g. parented Lights are not
    // TransformNodes and lack the patched methods).
    for (const child of this.getChildren()) {
      if (child.traverse) child.traverse(fn);
      else fn(child);
    }
  };
}
if (!TransformNode.prototype.getObjectByName) {
  TransformNode.prototype.getObjectByName = function getObjectByName(name) {
    if (this.name === name) return this;
    for (const child of this.getChildren()) {
      const hit = child.traverse
        ? child.getObjectByName(name)
        : (child.name === name ? child : null);
      if (hit) return hit;
    }
    return null;
  };
}

/** Count meshes under a root (quick sanity checks). */
export function countMeshes(root) {
  let n = 0;
  root.traverse((o) => { if (o instanceof Mesh) n += 1; });
  return n;
}

/* ---------------- colors ---------------- */
export function hexToColor3(hex) {
  return new Color3(
    ((hex >> 16) & 255) / 255,
    ((hex >> 8) & 255) / 255,
    (hex & 255) / 255,
  );
}

export function color3ToHex(c) {
  const r = Math.round(Math.min(1, Math.max(0, c.r)) * 255);
  const g = Math.round(Math.min(1, Math.max(0, c.g)) * 255);
  const b = Math.round(Math.min(1, Math.max(0, c.b)) * 255);
  return (r << 16) | (g << 8) | b;
}

export function color4FromHex(hex, alpha = 1) {
  return new Color4(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255, alpha);
}

/**
 * Three Color3.setHSL(h01, s, l) equivalent as a Color3 (Babylon's FromHSV is
 * HSV-space and has no ToRef variant — this keeps the old tints 1:1).
 */
export function hslColor3(h01, s, l) {
  const k = (n) => (n + h01 * 12) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return new Color3(f(0), f(8), f(4));
}

/**
 * Soft radial dot sprite for particles (embers, sparks, mist).
 * Procedural per project rules — v9 removed ParticleSystem.Create*Texture statics.
 * @param {number} size canvas edge in px
 */
export function glowDotTexture(size = 16) {
  const cached = _dotTextureCache.get(size);
  if (cached) return cached;
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = canvasTexture(c, { alpha: true });
  tex.name = `glowDot${size}`;
  _dotTextureCache.set(size, tex);
  return tex;
}

/* Every particle consumer (VFX bursts, boss embers, bonfire embers,
   atmosphere motes) painted its own copy of the same soft radial dot —
   five-plus identical DynamicTextures, each with its own GPU upload and
   mip chain. One cached texture per size serves them all; consumers must
   therefore dispose their ParticleSystem with dispose(false) so the
   shared texture survives. */
const _dotTextureCache = new Map();

/** Shared soft-dot sprite for a particle system (cached per size). */
export function sharedDotTexture(size = 32) {
  return glowDotTexture(size);
}

/* Anisotropic filtering is per-texture at upload time, but the tier owns
   it (low = 1, medium = 4, high/ultra = 8): a wide ground plane at a
   grazing angle issues one tap per anisotropy level, so on an iGPU this
   single setting is worth more than most post passes. */
let _maxAnisotropy = 8;
/** Cap applied to every procedural texture created from now on. */
export function setMaxAnisotropy(level) {
  _maxAnisotropy = Math.max(1, Math.min(16, level | 0));
}

/* ---------------- procedural canvas textures ---------------- */
/**
 * Wrap a painted <canvas> as a Babylon DynamicTexture.
 * @param {HTMLCanvasElement} canvas
 * @param {object} opts { uRepeat = 1, vRepeat = 1, alpha = false, anisotropic = 4 }
 */
export function canvasTexture(canvas, opts = {}) {
  const { uRepeat = 1, vRepeat = 1, alpha = false, anisotropic = 8 } = opts;
  const tex = new DynamicTexture('proc', canvas, null, true);
  tex.hasAlpha = alpha;
  tex.wrapU = Texture_WRAPREPEAT;
  tex.wrapV = Texture_WRAPREPEAT;
  tex.anisotropicFilteringLevel = Math.min(anisotropic, _maxAnisotropy);
  tex.uScale = uRepeat;
  tex.vScale = vRepeat;
  tex.update(false); // canvas is already painted
  return tex;
}
// local const to avoid importing Texture twice in hot path
import { Texture as BabylonTexture } from '@babylonjs/core';
const Texture_WRAPREPEAT = BabylonTexture.WRAP_ADDRESSMODE;

/* ---------------- materials ---------------- */
/**
 * MeshStandardMaterial-style factory.
 * opts: { color=0xffffff, emissive=0x000000, emissiveI=1, roughness=0.85,
 *         metalness=0.05, alpha=1, unlit=false, doubleSided=false,
 *         specularColor=null, texture=null, emissiveTexture=null,
 *         disableLighting=false }
 */
export function standardMat(scene, opts = {}) {
  const {
    color = 0xffffff, emissive = 0x000000, emissiveI = 1,
    roughness = 0.85, metalness = 0.05, alpha = 1, unlit = false,
    doubleSided = false, backFaceCulling, texture = null, emissiveTexture = null,
    disableLighting = false, alphaTest = null, transparent = false,
    // Three.js-shaped aliases (ported call sites keep their old option names):
    map = null, emissiveMap = null, emissiveIntensity = null, opacity = null,
    bump = null,
    // Three.js depth-offset for stacked coplanar surfaces:
    polygonOffset = false, polygonOffsetFactor = 0, polygonOffsetUnits = 0,
    fog = true,
  } = opts;
  const m = new StandardMaterial(opts.name || 'mat', scene);
  m.diffuseColor = hexToColor3(color);
  const spec = 0.04 + (1 - roughness) * 0.5 + metalness * 0.4;
  m.specularColor = new Color3(spec, spec, spec);
  m.emissiveColor = hexToColor3(emissive).scale(emissiveIntensity ?? emissiveI);
  const a = opacity ?? alpha;
  if (a < 1) { m.alpha = a; m.alphaMode = Engine.ALPHA_COMBINE; }
  if (unlit || disableLighting) {
    m.disableLighting = true;
    // Babylon's StandardMaterial renders EMISSIVE ONLY once lighting is
    // disabled (diffuse is ignored), so mirror the base color into emissive
    // to keep three.js MeshBasicMaterial parity — unless the caller already
    // supplied an emissive color or map.
    if (opts.emissive == null && opts.emissiveMap == null && opts.emissiveTexture == null) {
      m.emissiveColor = m.diffuseColor.clone();
    }
  }
  if (doubleSided || backFaceCulling === false) m.backFaceCulling = false;
  const diffTex = texture || map;
  if (diffTex) m.diffuseTexture = diffTex;
  const emTex = emissiveTexture || emissiveMap;
  if (emTex) m.emissiveTexture = emTex;
  // Tangent-space normal map. Babylon derives the TBN from screen-space UV
  // derivatives, so plain planes/boxes (no tangent attribute) work fine.
  // gammaSpace=false: normal data must not be gamma-decoded on sample.
  if (bump) {
    m.bumpTexture = bump;
    m.bumpTexture.gammaSpace = false;
  }
  if (fog === false) m.fogEnabled = false;
  // Babylon calls three.js's polygonOffset "zOffset/zOffsetUnits"; it feeds
  // gl.polygonOffset(factor, units) directly. These options were dropped on
  // the floor by the port, so the ground stack documented in SceneBuilder
  // (flagstone > spine road > yard/spur roads > grass) was all truly coplanar
  // and z-fought — the start yard shimmered whenever the camera rotated.
  // Positive units push a layer away from the camera, preserving that order.
  if (polygonOffset) {
    m.zOffset = polygonOffsetFactor;
    m.zOffsetUnits = polygonOffsetUnits;
  }
  // Alpha cutout (foliage, tufts): cut-off + hashed/cutout transparency mode.
  if (alphaTest != null) {
    m.alphaCutOff = alphaTest;
    m.transparencyMode = Material.MATERIAL_ALPHATEST;
    if (m.diffuseTexture) {
      m.diffuseTexture.hasAlpha = true;
      m.diffuseTexture.cutOff = alphaTest;
    }
  }
  if (transparent && alpha >= 1) m.alphaMode = Engine.ALPHA_COMBINE;
  return m;
}

/** MeshBasicMaterial-style (unlit) factory. */
export function unlitMat(scene, opts = {}) {
  return standardMat(scene, { ...opts, unlit: true });
}

/**
 * Emissive write helper (replaces Three's m.emissive.setHex() +
 * m.emissiveIntensity = i on procedural materials).
 */
export function setEmissive(mat, hex, intensity = 1) {
  mat._emHex = hex;
  mat._emI = intensity;
  mat.emissiveColor = hexToColor3(hex).scale(intensity);
  return mat;
}

/** Read back the hex written by setEmissive (0 if none). */
export function getEmissiveHex(mat) {
  return mat._emHex ?? color3ToHex(mat.emissiveColor || new Color3(0, 0, 0));
}

/**
 * Attach an equirectangular reflection map to a StandardMaterial with a
 * Fresnel edge falloff — the cheap stand-in for a real IBL probe.
 *
 * The default.fragment shader computes (see Shaders/default.fragment.js):
 *     f   = clamp(pow(bias + |dot(view, normal)|, power))
 *     rgb = texel * (leftColor·(1 - f) + f·rightColor)
 * so f → 1 head-on and f → 0 at grazing angles. In other words:
 *     • head-on   you see `rightColor` (kept DIM — a surface facing the
 *                 camera reflects only a little of the sky),
 *     • grazing   you see `leftColor`  (kept BRIGHT — the classic edge
 *                 sheen that makes wet stone read as wet).
 * `bias` is uploaded as rightColor.a and `power` as leftColor.a
 * (see StandardMaterial.bind → updateColor4("reflection…Color", …)).
 *
 * @param {StandardMaterial} mat
 * @param {object} opts
 *   texture  equirect DynamicTexture (graphics/envSky)
 *   tint     base reflection colour
 *   facing   head-on strength 0..1 (rightColor)
 *   grazing  grazing strength 0..1 (leftColor)
 *   bias     fresnel floor — raises the whole curve
 *   power    fresnel steepness — higher = tighter to the silhouette
 */
export function applyEnvReflection(mat, opts = {}) {
  const {
    texture,
    tint = 0xdce8ff,
    facing = 0.18,
    grazing = 0.9,
    bias = 0.22,
    power = 3.2,
  } = opts;
  if (!mat || !texture) return mat;
  mat.reflectionTexture = texture;
  // Equirectangular uses the true reflect() direction; the FIXED variant
  // samples by raw vertex direction and ignores the normal entirely.
  mat.reflectionTexture.coordinatesMode = Texture.EQUIRECTANGULAR_MODE;
  const c = hexToColor3(tint);
  mat.reflectionFresnelParameters = new FresnelParameters({
    leftColor: c.scale(grazing),
    rightColor: c.scale(facing),
    bias,
    power,
  });
  return mat;
}

const _IM = Matrix.Identity();
/**
 * Place the i-th instance of a base mesh at an explicit transform (Three
 * setMatrixAt equivalent). Reuses the source mesh for i=0, else creates an
 * instance on first touch. rot/scale are {x,y,z} in radians / scalar.
 */
export function instanceMatrixAt(base, i, { position, rotation, scaling }) {
  const inst = i === 0 ? base : (base._instances?.[i - 1] ?? base.createInstance('im' + i));
  if (!base._instances) base._instances = [];
  if (i > 0) base._instances[i - 1] = inst;
  Matrix.ComposeToRef(
    new Vector3(scaling?.x ?? 1, scaling?.y ?? 1, scaling?.z ?? 1),
    Quaternion.RotationYawPitchRoll(rotation?.y ?? 0, rotation?.x ?? 0, rotation?.z ?? 0),
    new Vector3(position?.x ?? 0, position?.y ?? 0, position?.z ?? 0),
    _IM
  );
  inst.position.set(position?.x ?? 0, position?.y ?? 0, position?.z ?? 0);
  inst.rotation.set(rotation?.x ?? 0, rotation?.y ?? 0, rotation?.z ?? 0);
  inst.scaling.set(scaling?.x ?? 1, scaling?.y ?? 1, scaling?.z ?? 1);
  inst.isPickable = false;
  // NO alwaysSelectAsActiveMesh: each instance carries its own bounding
  // info (built from the source mesh at createInstance time), so Babylon
  // frustum-culls them one by one. The flag used to force every scattered
  // prop in the 660 m map into the render list every frame.
  return inst;
}

/* ---------------- procedural vertex-colored geometry ---------------- */
/**
 * Build one mesh from raw interleaved triangle soup (already in world/local
 * space). positions/normals = Float32Array(9·tri), uvs = Float32Array(6·tri),
 * colors (optional RGBA) = Float32Array(12·tri). Replaces the old manual
 * BufferGeometry + mergeParts concatenation.
 */
export function meshFromArrays(scene, { positions, normals, uvs, colors = null, material, name = 'merged' }) {
  const mesh = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = normals;
  if (uvs) vd.uvs = uvs;
  if (colors) vd.colors = colors;
  vd.applyToMesh(mesh, false);
  if (material) mesh.material = material;
  return mesh;
}

/** Pack per-vertex RGB into Babylon's RGBA colour stream (4 floats/vertex). */
export function packVertexColors(triCount, colorPerPart) {
  // colorPerPart: array of {startTri, count, r, g, b} — one colour per part.
  const out = new Float32Array(triCount * 12);
  for (const c of colorPerPart) {
    for (let t = c.startTri; t < c.startTri + c.count; t += 1) {
      for (let v = 0; v < 4; v += 1) {
        const o = t * 12 + v * 4;
        out[o] = c.r; out[o + 1] = c.g; out[o + 2] = c.b; out[o + 3] = 1;
      }
    }
  }
  return out;
}

/**
 * Instance a source mesh over an array of spots without adding them to the
 * picking list (camera-collision raycasts only test `mesh.metadata.blocksCamera`
 * source meshes). Returns the source mesh (first instance lives on it).
 */
export function instanceField(scene, source, spots, opts = {}) {
  const { y = 0, scale = [1, 1, 1], scaleJitter = 0, tints = null, pickable = false } = opts;
  source.setEnabled(true);
  if (!spots.length) { source.setEnabled(false); return source; }
  source.position.set(spots[0].x, y, spots[0].z);
  source.rotation.y = spots[0].yaw ?? 0;
  source.isPickable = pickable;
  for (let i = 0; i < spots.length; i += 1) {
    const inst = i === 0 ? source : source.createInstance('i' + i);
    const p = spots[i];
    inst.position.set(p.x, y, p.z);
    inst.rotation.y = p.yaw ?? randRange(0, Math.PI * 2);
    const j = scaleJitter ? randRange(1 - scaleJitter, 1 + scaleJitter) : 1;
    inst.scaling.set(scale[0] * j, scale[1] * j, scale[2] * j);
    inst.isPickable = pickable;
    if (tints && tints[i] != null) {
      let m = inst.material;
      if (m && !inst._tintCloned) { m = m.clone('tint' + i); inst.material = m; inst._tintCloned = true; }
      if (inst.material) inst.material.diffuseColor = tints[i];
    }
  }
  return source;
}

/** Uniform random helper (module-local to avoid importing Math noise). */
export function randRange(min, max) { return min + Math.random() * (max - min); }

export { Color3, Color4, Engine, VertexData, Mesh, TransformNode, Vector3, Ray };
