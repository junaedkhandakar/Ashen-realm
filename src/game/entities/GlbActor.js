/* ============================================================
   GlbActor — loads an open-source rigged+animated GLB character
   (KayKit / Quaternius / UAL, CC0) and drives it with Babylon
   AnimationGroups. Public API is intentionally identical to the
   Three.js version it replaced so entity callers are unchanged:

      loadGlbActor(url, opts)  → Promise<GlbActor|null>  (null on fail)
      loadGlbProp(url)         → Promise<TransformNode|null>
      actor.root / .object / .materials / .clips / .height
      actor.play(state, {once, fade, timeScale}) / stop / update
      actor.setFlash(on) / setEmissive(hex,i) / setOpacity(o) / dispose()

    Materials are wrapped so callers can still use Three-style
    `m.emissive.setHex()` / `m.emissiveIntensity` / `m.opacity`
    (the boss phase-accent + hit-flash code relies on this).
   ============================================================ */

import {
  SceneLoader,
  TransformNode,
  Vector3,
  Color3,
  Engine,
  Mesh,
} from '@babylonjs/core';
import '@babylonjs/loaders/glTF';
import { color3ToHex } from '../core/babylonKit.js';

/* ---------------- THREE-style material wrapper ---------------- */
class CompatMaterial {
  constructor(bmat) {
    this.b = bmat;
    this.userData = {};
    this._emissiveI = 1;
    this._lastHex = 0;
    this._opacity = bmat.alpha ?? 1;
    // THREE-like Color facade over Babylon emissiveColor.
    const self = this;
    this.emissive = {
      getHex: () => self._emHex(),
      setHex: (h) => self._emSetHex(h),
      clone() {
        const h = self._emHex();
        return { getHex: () => h, setHex: (x) => self._emSetHex(x) };
      },
    };
  }

  _emHex() {
    const c = this.b.emissiveColor;
    if (!c) return 0;
    if (c.r === 0 && c.g === 0 && c.b === 0) return 0;
    // Un-scale by intensity so getHex reflects the authored colour.
    const i = this._emissiveI || 1;
    return color3ToHex(new Color3(c.r / i, c.g / i, c.b / i));
  }

  _emSetHex(h) {
    this._lastHex = h;
    const r = ((h >> 16) & 255) / 255;
    const g = ((h >> 8) & 255) / 255;
    const b = (h & 255) / 255;
    const i = this._emissiveI;
    if (this.b.emissiveColor) this.b.emissiveColor = new Color3(r * i, g * i, b * i);
    else this.b.emissiveColor = new Color3(r * i, g * i, b * i);
  }

  get emissiveIntensity() { return this._emissiveI; }
  set emissiveIntensity(v) {
    this._emissiveI = v;
    if (this._lastHex) this._emSetHex(this._lastHex);
  }

  get opacity() { return this.b.alpha ?? 1; }
  set opacity(v) {
    this._opacity = v;
    this.b.alpha = v;
  }

  get transparent() { return (this.b.alpha ?? 1) < 1 || this._transparent === true; }
  set transparent(v) {
    this._transparent = v;
    if (v) this.b.alphaMode = Engine.ALPHA_COMBINE;
  }

  dispose() { this.b.dispose(); }
}

/* ---------------- loader plumbing ---------------- */
function splitUrl(url) {
  const i = url.lastIndexOf('/');
  return i >= 0
    ? { rootUrl: url.slice(0, i + 1), fileName: url.slice(i + 1) }
    : { rootUrl: '', fileName: url };
}

/* Asset URLs are authored root-relative ("/models/orc.glb"). A deployment
   under a sub-path (GitHub Pages serves this repo at /Ashen-realm/) would
   404 on them, so prefix them with Vite's build-time base. Absolute and
   already-relative URLs are left alone. */
function resolveAssetUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('/')) return url;
  const base = import.meta.env?.BASE_URL || '/';
  return base.endsWith('/') ? base + url.slice(1) : base + url;
}

function importAsync(url, scene) {
  url = resolveAssetUrl(url);
  const { rootUrl, fileName } = splitUrl(url);
  // Pass the scene EXPLICITLY. Without it Babylon falls back to
  // EngineStore.LastCreatedScene, so whenever a second engine/scene exists
  // (React StrictMode double-mount, Vite HMR re-mount), the first engine's
  // in-flight GLB imports land in the second engine's scene — and if that
  // engine died before its callback re-parented them, they stay there as
  // orphaned characters stacked at the world origin / spawn point.
  return SceneLoader.ImportMeshAsync(null, rootUrl, fileName, scene ?? undefined);
}

/* ---- load notifications ----
   Characters arrive ASYNCHRONOUSLY (procedural rig first, GLB swapped in
   when the file lands), so anything that has to know about the final
   meshes — the shadow-caster list, above all — cannot poll for them every
   frame. Listeners fire once per successful actor load instead. */
const _loadListeners = new Set();

/** Subscribe to successful actor loads. Returns an unsubscribe function. */
export function onGlbActorLoaded(listener) {
  _loadListeners.add(listener);
  return () => { _loadListeners.delete(listener); };
}

function notifyActorLoaded(actor) {
  for (const fn of _loadListeners) {
    try { fn(actor); } catch { /* a bad listener must not break loading */ }
  }
}

/** Measure the world-space height of a loaded hierarchy. */
function measureHeight(node) {
  try {
    const { min, max } = node.getHierarchyBoundingVectors(true);
    return { min, max, height: Math.max(1e-4, max.y - min.y) };
  } catch {
    return { min: { y: 0, x: 0, z: 0 }, max: { y: 1, x: 0, z: 0 }, height: 1 };
  }
}

/**
 * Load a GLB and wrap it in a GlbActor. Resolves to null on any
 * failure so callers can fall back to the procedural model.
 *
 * @param {string} url  path to the .glb
 * @param {object} opts
 *   scale, yawOffset, targetHeight, tint, colorMultiply,
 *   emissive, emissiveI, clips { idle, walk, run, attack, ... }
 */
export function loadGlbActor(url, opts = {}) {
  return importAsync(url, opts.scene)
    .then((result) => {
      const actor = new GlbActor(result, opts);
      notifyActorLoaded(actor);
      return actor;
    })
    .catch(() => null);
}

/** Load a static prop GLB (weapon/decor) with NO auto-scaling. */
export function loadGlbProp(url, scene) {
  return importAsync(url, scene)
    .then((result) => {
      const container = result.meshes[0];
      return container || null;
    })
    .catch(() => null);
}

export class GlbActor {
  constructor(result, opts) {
    this.opts = opts;
    // result.meshes[0] is the glTF __root__ container holding all nodes.
    this.object = result.meshes[0] || new TransformNode('empty', result.scenes?.[0]);
    this.animationGroups = result.animationGroups || [];
    // Babylon's glTF loader defaults to animationStartMode=FIRST: it
    // auto-plays animation 0 the instant the import resolves (ZombieBite
    // for zombie.glb). GlbActor never tracks that group, so nothing ever
    // stops it — the stray clip drives bones beside whatever the state
    // machine plays: idle husks twitch in place ("glob dancing") and
    // corpses keep a second clip fighting the crawl. play() is the only
    // thing allowed to start a clip.
    for (const g of this.animationGroups) {
      g.stop();
      g.reset();
      g.setWeightForAllAnimatables(1);
    }
    this.scenes = result.scenes;

    // Normalize scale so the character stands at a known height.
    let { height: naturalHeight } = measureHeight(this.object);
    let scale = opts.scale ?? 1;
    if (opts.targetHeight) scale = opts.targetHeight / naturalHeight;
    this.object.scaling.setAll(scale);

    // Re-measure; center on origin and drop feet to y=0.
    const m2 = measureHeight(this.object);
    this.object.position.x -= (m2.min.x + m2.max.x) / 2;
    this.object.position.z -= (m2.min.z + m2.max.z) / 2;
    this.object.position.y -= m2.min.y;

    // Wrapper node so yaw offset + game rotation compose cleanly.
    const scene = this.object.getScene();
    this.root = new TransformNode('glb_root', scene);
    this.object.rotation.y = opts.yawOffset ?? Math.PI;
    this.object.parent = this.root;

    // Materials (fresh per load → tint/flash stay instance-local).
    this.materials = [];
    const seen = new Set();
    this.object.getChildMeshes().forEach((mesh) => {
      mesh.castShadow = false; // ignored by Babylon; shadow renderList excludes GLBs
      mesh.receiveShadows = false;
      // FRUSTUM CULLING IS ON (it used to be disabled with
      // alwaysSelectAsActiveMesh, which forced every character in the map
      // through the main, shadow, glow and SSAO passes every frame). What
      // made that necessary was the bounding info: it is measured on the
      // bind pose, which under-covers an animated rig. Widening it once
      // (below) keeps culling on without limbs popping out of existence
      // mid-attack; the widened box is in the mesh's local space, so it
      // still follows the character wherever the entity moves it.
      mesh.alwaysSelectAsActiveMesh = false;
      mesh.isPickable = false;   // characters are never raycast against
      widenBoundsForAnimation(mesh);
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((bmat) => {
        if (!bmat || seen.has(bmat)) return;
        seen.add(bmat);
        const cm = new CompatMaterial(bmat);
        cm.userData.baseEmissive = cm._emHex();
        cm.userData.baseEmissiveIntensity = cm._emHex() !== 0 ? 1 : 0;
        cm.userData.baseColor = null;
        cm.userData.baseOpacity = 1;
        if (opts.tint != null && bmat.diffuseColor) {
          bmat.diffuseColor = hexToColor3Local(opts.tint);
        }
        if (opts.colorMultiply != null && bmat.diffuseColor) {
          const c = opts.colorMultiply;
          const d = bmat.diffuseColor;
          bmat.diffuseColor = new Color3(d.r * (c.r ?? 1), d.g * (c.g ?? 1), d.b * (c.b ?? 1));
        }
        if (opts.emissive != null) {
          cm._emSetHex(opts.emissive);
          cm.emissiveIntensity = opts.emissiveI ?? 1;
          cm.userData.baseEmissive = opts.emissive;
          cm.userData.baseEmissiveIntensity = cm._emissiveI;
        }
        this.materials.push(cm);
      });
    });

    // Animation index: keyword list per logical state.
    this.clips = this.animationGroups;
    this._groups = new Map(); // keywords-key → AnimationGroup
    this._current = null;
    this._prev = null;
    this._fadeT = 0;
    this._fadeDur = 0;
    this._once = false;
    this._onceDone = false;
    this._clipMap = opts.clips || {};

    this.height = m2.max.y - m2.min.y;
  }

  /** Resolve an AnimationGroup by keyword candidates (first match wins).
   *  Pass 1 prefers an EXACT bare-name match (case-insensitive) so short
   *  keywords like 'Idle' don't steal '1H_Melee_Idle'; pass 2 is the
   *  original substring scan. */
  _findGroup(keywords) {
    const list = Array.isArray(keywords) ? keywords : [keywords];
    for (const kw of list) {
      const k = kw.toLowerCase();
      for (const g of this.animationGroups) {
        const bare = (g.name || '').toLowerCase().replace(/.*\|/g, '');
        if (bare === k) return g;
      }
    }
    for (const kw of list) {
      const k = kw.toLowerCase();
      for (const g of this.animationGroups) {
        const name = (g.name || '').toLowerCase();
        const bare = name.replace(/.*\|/g, '');
        if (name.includes(k) || bare.includes(k)) return g;
      }
    }
    return null;
  }

  _group(keywords) {
    const g = this._findGroup(keywords);
    if (!g) return null;
    if (!this._groups.has(g)) this._groups.set(g, g);
    return g;
  }

  /**
   * Play a logical state (a key of opts.clips). Cross-fades from the
   * current group. once=true plays one iteration then clamps.
   */
  play(state, { once = false, fade = 0.16, timeScale = 1, retrigger = true } = {}) {
    const keywords = this._clipMap[state];
    if (!keywords) return false;
    const g = this._group(keywords);
    if (!g) return false;
    if (this._current === g) {
      g.speedRatio = timeScale;
      if (!once) return true;
      if (!this._onceDone && g.isPlaying) return true; // let swing finish
      // Finished one-shot (e.g. death crawl) requested again every frame by
      // the dead-branch: without this it would g.reset() and loop forever.
      if (!retrigger) return true;
    }
    const prev = this._current;
    if (prev && prev !== g) {
      // If a cross-fade was still in flight, the group it was fading out is
      // about to be dropped from _prev — stop it first. Otherwise it is
      // orphaned with animatables still running at full weight and keeps
      // writing bone transforms beside the new clip, freezing the pose
      // between two animations (chained attacks / guard-inside-swing).
      if (this._prev && this._prev !== g) this._prev.stop();
      this._prev = prev;
      this._fadeT = 0;
      this._fadeDur = Math.max(1e-4, fade);
    } else if (prev === g) {
      // retrigger a finished one-shot: restart from frame 0
      g.reset();
    }
    g.loop = !once;
    g.stopAtEnd = once;
    g.speedRatio = timeScale;
    g.setWeightForAllAnimatables(1);
    g.play(!once);
    this._current = g;
    this._once = once;
    this._onceDone = false;
    return true;
  }

  /** True once a one-shot clip started by play() has run to completion. */
  isDone() {
    return this._onceDone;
  }

  /** Stop everything and return to rest (used on reset/dispose). */
  stop() {
    if (this._current) { this._current.stop(); this._current = null; }
    if (this._prev) { this._prev.stop(); this._prev = null; }
    for (const g of this.animationGroups) { g.stop(); g.setWeightForAllAnimatables(1); }
  }

  update(dt = 1 / 60) {
    // Cross-fade weights (Babylon advances clip time during render()).
    if (this._prev) {
      this._fadeT += dt;
      const w = Math.min(1, this._fadeT / this._fadeDur);
      this._prev.setWeightForAllAnimatables(1 - w);
      if (this._current) this._current.setWeightForAllAnimatables(w);
      if (w >= 1) {
        this._prev.stop();
        this._prev.setWeightForAllAnimatables(1);
        this._prev = null;
      }
    }
    if (this._once && this._current && !this._onceDone && !this._current.isPlaying) {
      this._onceDone = true;
    }
  }

  /** Hit-flash emissive pulse, or restore base look. */
  setFlash(on) {
    for (const m of this.materials) {
      if (on) { m._emSetHex(0x9a2020); m._emissiveI = 0.9; m._emSetHex(0x9a2020); }
      else {
        m._emissiveI = m.userData.baseEmissiveIntensity || 1;
        m._emSetHex(m.userData.baseEmissive || 0);
      }
    }
  }

  /** Force a base emissive look (boss phase shifts / guardian tint). */
  setEmissive(hex, intensity) {
    for (const m of this.materials) {
      m._emissiveI = intensity;
      m._emSetHex(hex);
      m.userData.baseEmissive = hex;
      m.userData.baseEmissiveIntensity = intensity;
    }
  }

  setOpacity(o) {
    for (const m of this.materials) {
      m.transparent = true;
      m.b.alphaMode = Engine.ALPHA_COMBINE;
      m.b.alpha = o * (m.userData.baseOpacity ?? 1);
    }
  }

  dispose() {
    this.stop();
    this.object.getChildMeshes().forEach((mesh) => {
      mesh.geometry?.dispose();
      mesh.dispose();
    });
    for (const m of this.materials) m.dispose();
    this.materials.length = 0;
    this.root.dispose();
  }
}

// tiny local hex→Color3 (avoids circular import weight)
function hexToColor3Local(hex) {
  return new Color3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);
}

/* Bounding boxes on a rigged character are computed once, in the bind
   pose, from the scaled hierarchy. An attack or death clip swings a limb
   (or the whole body, when the root bone moves) outside that box, and a
   culled-but-visible character is a far worse artifact than a slightly
   generous bound — so pad the box outward and upward by a fraction of its
   own size. Cheap, one-off, and it lets frustum culling stay on.

   The padding is applied to the LOCAL extents of the mesh, which is what
   BoundingInfo.update(worldMatrix) transforms every time the world matrix
   is recomputed — so the generous box follows the character around
   without us touching it again. */
function widenBoundsForAnimation(mesh) {
  try {
    mesh.computeWorldMatrix(true);
    mesh.refreshBoundingInfo(true, true);
    const info = mesh.getBoundingInfo();
    if (!info) return;
    // getRawBoundingInfo()/reConstruct() take LOCAL-space extents; `minimum`
    // and `maximum` are the world-space ones and must not be written to.
    const { minimum, maximum } = info.boundingBox;
    const sx = (maximum.x - minimum.x) * 0.35 + 0.25;
    const sy = (maximum.y - minimum.y) * 0.35 + 0.25;
    const sz = (maximum.z - minimum.z) * 0.35 + 0.25;
    const min = new Vector3(minimum.x - sx, minimum.y - sy * 0.5, minimum.z - sz);
    const max = new Vector3(maximum.x + sx, maximum.y + sy, maximum.z + sz);
    info.reConstruct(min, max, info.boundingBox.getWorldMatrix());
  } catch {
    // A mesh without usable bounds keeps Babylon's default behaviour;
    // never let a culling optimisation break loading.
  }
}
