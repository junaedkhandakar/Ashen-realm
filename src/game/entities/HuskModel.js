/* ============================================================
   HuskModel — procedural Hollow Husk.
   PLACEHOLDER ASSET: assembled from primitives — a hunched,
   tattered silhouette with ember-orange eyes, distinct from
   the knight's steel. Named pivots let the AI animate
   wind-up telegraphs (raised arms, glowing ember core).
   ============================================================ */

import { TransformNode, MeshBuilder, Mesh, Engine } from '@babylonjs/core';
import { standardMat, setEmissive, getEmissiveHex } from '../core/babylonKit.js';

/**
 * Give a procedural Babylon material Three-style accessors
 * (m.emissive.setHex() / m.emissiveIntensity / m.opacity /
 * m.transparent) so entity code that was written against
 * MeshStandardMaterial keeps working unchanged — the same idea
 * as the GlbActor material compat facade.
 */
function withThreeStyleMaterial(mat) {
  if (mat.emissive) return mat; // already facaded
  if (!mat.userData) mat.userData = {}; // Babylon materials lack userData
  mat.emissive = {
    getHex: () => getEmissiveHex(mat),
    setHex: (h) => setEmissive(mat, h, mat._emI ?? 1),
    clone() {
      const h = getEmissiveHex(mat);
      return { getHex: () => h, setHex: (x) => setEmissive(mat, x, mat._emI ?? 1) };
    },
  };
  Object.defineProperty(mat, 'emissiveIntensity', {
    get: () => mat._emI ?? 1,
    set: (v) => setEmissive(mat, mat._emHex ?? getEmissiveHex(mat), v),
    configurable: true,
  });
  Object.defineProperty(mat, 'opacity', {
    get: () => mat.alpha ?? 1,
    set: (v) => { mat.alpha = v; },
    configurable: true,
  });
  Object.defineProperty(mat, 'transparent', {
    get: () => (mat.alpha ?? 1) < 1 || mat._transparent === true,
    set: (v) => { mat._transparent = v; if (v) mat.alphaMode = Engine.ALPHA_COMBINE; },
    configurable: true,
  });
  return mat;
}

/**
 * Build the procedural husk. `scene` is accepted as the last
 * parameter (Babylon nodes are created into a scene directly —
 * there is no scene.add()).
 */
export function createHuskModel(scene) {
  const root = new TransformNode('husk_root', scene);

  const flesh = withThreeStyleMaterial(standardMat(scene, {
    name: 'husk_flesh', color: 0x3a332a, roughness: 0.9, metalness: 0.0,
  }));
  const bone = withThreeStyleMaterial(standardMat(scene, {
    name: 'husk_bone', color: 0x6b6252, roughness: 0.85,
  }));
  const cloth = withThreeStyleMaterial(standardMat(scene, {
    name: 'husk_cloth', color: 0x241d18, roughness: 1.0, doubleSided: true,
  }));
  const ember = withThreeStyleMaterial(standardMat(scene, {
    name: 'husk_ember', color: 0x1a0d06, roughness: 0.6,
  }));
  // emissive 0xff6a1a @ emissiveIntensity 0.8 (the telegraph glow source)
  setEmissive(ember, 0xff6a1a, 0.8);
  flesh.maxSimultaneousLights = 6;
  bone.maxSimultaneousLights = 6;
  cloth.maxSimultaneousLights = 6;
  ember.maxSimultaneousLights = 6;

  /* ---- Hunched torso ---- */
  const torso = MeshBuilder.CreateBox('torso', { width: 0.6, height: 0.55, depth: 0.42 }, scene);
  torso.material = flesh;
  torso.position.y = 1.12;
  torso.rotation.x = -0.22; // permanent hunch (X negates vs Three — left-handed frame)
  torso.parent = root;

  // Ember core in the chest — the telegraph glow source
  const core = MeshBuilder.CreateBox('core', { width: 0.2, height: 0.2, depth: 0.06 }, scene);
  core.material = ember;
  core.position.set(0, 1.2, 0.22);
  core.rotation.x = -0.22;
  core.parent = root;

  /* ---- Head: skull-like, tilted ---- */
  const head = new TransformNode('head', scene);
  head.position.set(0, 1.52, 0.1);
  const skull = MeshBuilder.CreateSphere('skull', { diameter: 0.38, segments: 10 }, scene);
  skull.material = bone;
  skull.convertToFlatShadedMesh(); // low-poly faceted look
  skull.scaling.set(0.9, 1.05, 0.95);
  skull.parent = head;
  const eyeL = MeshBuilder.CreateSphere('eyeL', { diameter: 0.07, segments: 6 }, scene);
  eyeL.material = ember;
  eyeL.convertToFlatShadedMesh();
  eyeL.position.set(-0.07, 0.02, 0.16);
  eyeL.parent = head;
  const eyeR = MeshBuilder.CreateSphere('eyeR', { diameter: 0.07, segments: 6 }, scene);
  eyeR.material = ember;
  eyeR.convertToFlatShadedMesh();
  eyeR.position.set(0.07, 0.02, 0.16);
  eyeR.parent = head;
  head.rotation.x = -0.3;
  head.parent = root;

  /* ---- Tattered cloak ---- */
  // open-ended cone (ConeGeometry(0.5, 1.1, 7, 1, true)); geometry.translate
  // (0, -0.45, 0) folds into the mesh position below.
  const cloak = MeshBuilder.CreateCylinder('cloak', {
    diameterTop: 0, diameterBottom: 1.0, height: 1.1, tessellation: 7, cap: Mesh.NO_CAP,
  }, scene);
  cloak.material = cloth;
  cloak.convertToFlatShadedMesh();
  cloak.position.set(0, 0.7, -0.05); // 1.15 - 0.45
  cloak.parent = root;

  /* ---- Arms (pivot at shoulder) ---- */
  const mkArm = (side) => {
    const shoulder = new TransformNode(side < 0 ? 'armL' : 'armR', scene);
    shoulder.position.set(side * 0.36, 1.32, 0);
    const arm = MeshBuilder.CreateBox('arm', { width: 0.14, height: 0.62, depth: 0.16 }, scene);
    arm.material = flesh;
    arm.position.y = -0.3;
    arm.parent = shoulder;
    // claw hand
    const claw = MeshBuilder.CreateCylinder('claw', {
      diameterTop: 0, diameterBottom: 0.18, height: 0.22, tessellation: 5,
    }, scene);
    claw.material = bone;
    claw.convertToFlatShadedMesh();
    claw.position.y = -0.68;
    claw.rotation.x = -Math.PI;
    claw.parent = shoulder;
    shoulder.rotation.x = -0.25; // dragging pose
    shoulder.parent = root;
    return shoulder;
  };
  const armL = mkArm(-1);
  const armR = mkArm(1);

  /* ---- Legs (pivot at hip) ---- */
  const mkLeg = (side) => {
    const hip = new TransformNode(side < 0 ? 'legL' : 'legR', scene);
    hip.position.set(side * 0.16, 0.82, 0);
    const leg = MeshBuilder.CreateBox('leg', { width: 0.16, height: 0.72, depth: 0.18 }, scene);
    leg.material = cloth;
    leg.position.y = -0.36;
    leg.parent = hip;
    const foot = MeshBuilder.CreateBox('foot', { width: 0.18, height: 0.1, depth: 0.28 }, scene);
    foot.material = bone;
    foot.position.set(0, -0.76, 0.05);
    foot.parent = hip;
    hip.parent = root;
    return hip;
  };
  const legL = mkLeg(-1);
  const legR = mkLeg(1);

  return {
    root,
    parts: { torso, head, core, cloak, armL, armR, legL, legR, eyeL, eyeR },
    emberMaterial: ember,
  };
}
