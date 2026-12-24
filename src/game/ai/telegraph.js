/* ============================================================
   AI — Ground telegraphs (souls-style windup decals). Owned by
   agent:ashen-ai.

   Every big enemy attack gets a flat, readable danger zone painted
   on the terrain BEFORE the hit lands:

     • wedge  — angular sweep that fills from one edge to the other
                across the windup (boss swing arcs, hexer cones);
                authored flat in XZ pointing +Z and placed with
                rotation.y = facing ONLY, so Babylon's left-handed
                Euler order can never skew the arc sideways.
     • strip  — a length-filling lane for lunges/leaps (where the
                attacker will travel, not just where it swings).
     • circle — a pop-in disc for landings/slags (leaper target,
                quake epicentre, bolt sigil).

   Geometry is rebuilt in place through an updatable VertexData
   (≈30 verts/frame — cheaper than a texture decal and perfectly
   sharp at any zoom). One Telegraph instance per entity owns one
   lazily-created mesh per kind + one shared material; everything
   is disposed from the entity's dispose(). Caller drives progress
   each frame from its windup timer and hides on RECOVER.

   PERFORMANCE (graphics pass): the per-frame rewrite used to build a
   fresh Float32Array (and, for the wedge/circle, a fresh index array)
   every single frame of every windup. Those buffers are now allocated
   once per mesh and rewritten in place, the index arrays are built once
   and shared, and the colour ramp reuses a scratch Color3 instead of
   allocating one per frame. Bounds are refreshed from the rewritten
   vertices so the decal stays frustum-culled correctly instead of
   opting out of culling entirely.
   ============================================================ */

import { Mesh, VertexData, Color3 } from '@babylonjs/core';
import { terrainHeight } from '../systems/terrain.js';
import { unlitMat } from '../core/babylonKit.js';

const WEDGE_SEGS = 22;  // angular fill resolution
const CIRCLE_SEGS = 24; // disc fan resolution
const LIFT = 0.06;      // metres above terrain — beats z-fighting

const AMBER = { r: 0.96, g: 0.62, b: 0.04 }; // windup start
const RED = { r: 0.94, g: 0.27, b: 0.15 };   // about to fire

export class Telegraph {
  constructor(scene, name = 'aiTelegraph') {
    this.scene = scene;
    this.name = name;
    this._meshes = {};    // kind → Mesh (lazy)
    this._buffers = {};   // kind → Float32Array of positions (reused)
    this._mat = null;     // shared material (only one decal visible at a time)
    this._kind = null;
    this._tint = new Color3(1, 1, 1); // scratch for the colour ramp
    this.visible = false;
  }

  /* ---- internals ---- */

  _material() {
    if (!this._mat) {
      this._mat = unlitMat(this.scene, { color: 0xf59e0b, alpha: 0.32 });
      this._mat.disableDepthWrite = true; // decal must not punch holes in actors
      this._mat.backFaceCulling = false;  // flat quads seen from any side
      // NOTE: unlit materials render EMISSIVE ONLY (babylonKit mirrors the
      // base color into emissive at creation), so _paint() writes emissive.
    }
    return this._mat;
  }

  _mesh(kind, vertCount, indices) {
    let m = this._meshes[kind];
    if (!m) {
      m = new Mesh(`${this.name}_${kind}`, this.scene);
      const vd = new VertexData();
      vd.positions = new Float32Array(vertCount * 3);
      vd.normals = new Float32Array(vertCount * 3);
      vd.indices = indices;
      for (let i = 0; i < vertCount; i += 1) mNormalsSet(vd.normals, i);
      vd.applyToMesh(m, true); // updatable — positions rewritten per frame
      m.material = this._material();
      m.isPickable = false;
      m.setEnabled(false);
      this._meshes[kind] = m;
      // The rewrite buffer is allocated once and reused every frame.
      this._buffers[kind] = new Float32Array(vertCount * 3);
    }
    return m;
  }

  /** Hide whichever decal is up (safe to call any frame). */
  hide() {
    if (this._kind && this._meshes[this._kind]) this._meshes[this._kind].setEnabled(false);
    this._kind = null;
    this.visible = false;
  }

  /**
   * Color ramps amber→red with progress and pulses brighter as the
   * strike nears — the decal itself communicates "time left".
   */
  _paint(p, pulse) {
    const mat = this._material();
    const t = Math.min(1, Math.max(0, p));
    const r = AMBER.r + (RED.r - AMBER.r) * t;
    const g = AMBER.g + (RED.g - AMBER.g) * t;
    const b = AMBER.b + (RED.b - AMBER.b) * t;
    // Unlit → emissive IS the visible color; ramp alpha for readability.
    // Scratch Color3 mutated in place — this runs every windup frame.
    mat.emissiveColor = this._tint.set(r, g, b).scaleInPlace(1 + pulse * 0.6);
    mat.alpha = 0.26 + 0.16 * t + pulse * 0.1;
  }

  _activate(kind, mesh, x, z) {
    if (this._kind && this._kind !== kind && this._meshes[this._kind]) {
      this._meshes[this._kind].setEnabled(false);
    }
    mesh.position.set(x, terrainHeight(x, z) + LIFT, z);
    mesh.setEnabled(true);
    this._kind = kind;
    this.visible = true;
  }

  /* ---- public shapes ---- */

  /**
   * Angular danger arc in front of (x,z) at `facing`.
   *  p — 0..1 sweep fill (left edge → right edge across the windup)
   *  pulse — 0..1 extra glow from the caller's telegraph timer
   */
  showWedge(x, z, facing, range, halfArc, p, pulse = 0) {
    const segs = WEDGE_SEGS;
    const vertCount = segs + 2; // centre + arc strip
    const mesh = this._mesh('wedge', vertCount, wedgeIndices());
    const pos = this._buffers.wedge;
    const t = Math.min(1, Math.max(0, p));
    // Sweep from the LEFT edge (facing − halfArc) toward the right; the
    // unfilled remainder collapses onto the leading edge (degenerate
    // triangles = invisible, keeps the vertex count fixed).
    const lead = -halfArc + 2 * halfArc * t;
    pos[0] = 0; pos[1] = 0; pos[2] = 0; // centre (local +Z = facing)
    for (let i = 0; i <= segs; i += 1) {
      const a = -halfArc + (2 * halfArc * i) / segs;
      const use = a <= lead ? a : lead;
      const px = Math.sin(use) * range;
      const pz = Math.cos(use) * range;
      const o = (i + 1) * 3;
      pos[o] = px; pos[o + 1] = 0; pos[o + 2] = pz;
    }
    mesh.updateVerticesData('position', pos);
    mesh.refreshBoundingInfo(); // bounds follow the rewritten shape
    mesh.rotation.set(0, facing, 0); // ONLY yaw — see file header
    this._activate('wedge', mesh, x, z);
    this._paint(t, pulse);
  }

  /**
   * Straight danger lane: width `width`, filling to `range` along
   * facing as p advances (lunge/leap paths, bolt channels).
   */
  showStrip(x, z, facing, range, width, p, pulse = 0) {
    const mesh = this._mesh('strip', 4, STRIP_INDICES);
    const t = Math.min(1, Math.max(0, p));
    const len = range * t;
    const hw = width * 0.5;
    const pos = this._buffers.strip;
    // Quad: two near verts (z=0), two far (z=len) — local +Z = facing
    pos[0] = -hw; pos[1] = 0; pos[2] = 0;
    pos[3] = hw; pos[4] = 0; pos[5] = 0;
    pos[6] = hw; pos[7] = 0; pos[8] = len;
    pos[9] = -hw; pos[10] = 0; pos[11] = len;
    mesh.updateVerticesData('position', pos);
    mesh.refreshBoundingInfo();
    mesh.rotation.set(0, facing, 0);
    this._activate('strip', mesh, x, z);
    this._paint(t, pulse);
  }

  /**
   * Circular zone at (x,z) — radius `r`, filled by p. Used for
   * leaper landing markers, quake epicentres and cast sigils.
   * (No facing: a circle has none, so no Euler ambiguity at all.)
   */
  showCircle(x, z, r, p, pulse = 0) {
    const segs = CIRCLE_SEGS;
    const vertCount = segs + 2;
    const mesh = this._mesh('circle', vertCount, circleIndices());
    const t = Math.min(1, Math.max(0, p));
    const rad = r * (0.35 + 0.65 * t); // pops outward as it fills
    const pos = this._buffers.circle;
    pos[0] = 0; pos[1] = 0; pos[2] = 0;
    for (let i = 0; i <= segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      const o = (i + 1) * 3;
      pos[o] = Math.sin(a) * rad;
      pos[o + 1] = 0;
      pos[o + 2] = Math.cos(a) * rad;
    }
    mesh.updateVerticesData('position', pos);
    mesh.refreshBoundingInfo();
    mesh.rotation.set(0, 0, 0);
    this._activate('circle', mesh, x, z);
    this._paint(t, pulse);
  }

  /** Free GPU buffers (entity dispose must call this). */
  dispose() {
    this.hide();
    for (const kind of Object.keys(this._meshes)) {
      this._meshes[kind].dispose(false, false); // keep shared material for _mat
    }
    this._meshes = {};
    this._buffers = {};
    if (this._mat) {
      this._mat.dispose();
      this._mat = null;
    }
  }
}

/* Index buffers are constant per shape — built once, shared by every
   Telegraph in the process (a Mesh copies them at applyToMesh time). */
const STRIP_INDICES = [0, 1, 2, 0, 2, 3];
let _wedgeIndices = null;
let _circleIndices = null;
function wedgeIndices() {
  if (!_wedgeIndices) {
    _wedgeIndices = [];
    for (let i = 0; i < WEDGE_SEGS; i += 1) _wedgeIndices.push(0, i + 1, i + 2);
  }
  return _wedgeIndices;
}
function circleIndices() {
  if (!_circleIndices) {
    _circleIndices = [];
    for (let i = 0; i < CIRCLE_SEGS; i += 1) _circleIndices.push(0, i + 1, i + 2);
  }
  return _circleIndices;
}

/** Fill a normal triple with +Y (flat decal). */
function mNormalsSet(arr, i) {
  arr[i * 3] = 0;
  arr[i * 3 + 1] = 1;
  arr[i * 3 + 2] = 0;
}
