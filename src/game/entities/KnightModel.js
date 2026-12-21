/* ============================================================
   KnightModel — articulated Gothic Knight with heater shield,
   zweihänder broadsword, fluted plate armor, and joints.
   (Babylon.js port: primitives via MeshBuilder, materials via
   babylonKit. Rotation note — Babylon is left-handed, so every
   .x/.y rotation from the old Three code is negated; .z is kept.)
   ============================================================ */

import { Matrix, MeshBuilder, TransformNode } from '@babylonjs/core';
import { setEmissive, standardMat } from '../core/babylonKit.js';

export function createKnightModel(scene) {
  const root = new TransformNode('knight', scene);

  const steel = standardMat(scene, {
    color: 0x8898b8, metalness: 0.65, roughness: 0.28,
  });
  const steelDark = standardMat(scene, {
    color: 0x485268, metalness: 0.6, roughness: 0.38,
  });
  const goldTrim = standardMat(scene, {
    color: 0xe0a838, metalness: 0.75, roughness: 0.25,
  });
  setEmissive(goldTrim, 0x553508, 0.45); // was emissive + emissiveIntensity
  const leather = standardMat(scene, { color: 0x3a2818, roughness: 0.85 });
  const capeMat = standardMat(scene, {
    color: 0x991b2e, roughness: 0.85, doubleSided: true, // was side: DoubleSide
  });
  const bladeMat = standardMat(scene, {
    color: 0xe8f0ff, metalness: 0.95, roughness: 0.15,
  });
  // Babylon caps shader lights per material; scene has ~30.
  steel.maxSimultaneousLights = 6;
  steelDark.maxSimultaneousLights = 6;
  goldTrim.maxSimultaneousLights = 6;
  leather.maxSimultaneousLights = 6;
  capeMat.maxSimultaneousLights = 6;
  bladeMat.maxSimultaneousLights = 6;

  /* ---- Hips / Pelvis ---- */
  const hips = MeshBuilder.CreateBox('hips', { width: 0.56, height: 0.24, depth: 0.38 }, scene);
  hips.material = steelDark;
  hips.position.y = 0.96;
  hips.parent = root;

  /* ---- Fluted Gothic Cuirass (Breastplate) ---- */
  const torso = new TransformNode('torso', scene);
  torso.position.y = 1.08;

  const chest = MeshBuilder.CreateBox('chest', { width: 0.66, height: 0.52, depth: 0.44 }, scene);
  chest.material = steel;
  chest.position.y = 0.24;
  chest.parent = torso;

  // Raised breastplate fluting ridge
  const ridge = MeshBuilder.CreateBox('ridge', { width: 0.08, height: 0.46, depth: 0.06 }, scene);
  ridge.material = goldTrim;
  ridge.position.set(0, 0.24, 0.23);
  ridge.parent = torso;

  const belt = MeshBuilder.CreateBox('belt', { width: 0.6, height: 0.09, depth: 0.42 }, scene);
  belt.material = leather;
  belt.position.y = 0.02;
  belt.parent = torso;

  const buckle = MeshBuilder.CreateBox('buckle', { width: 0.12, height: 0.11, depth: 0.06 }, scene);
  buckle.material = goldTrim;
  buckle.position.set(0, 0.02, 0.22);
  buckle.parent = torso;
  torso.parent = root;

  /* ---- Great Helm with Visor & Plume ---- */
  const head = new TransformNode('head', scene);
  head.position.y = 1.68;

  const helm = MeshBuilder.CreateSphere('helm', { diameter: 0.44, segments: 12 }, scene);
  helm.material = steel;
  helm.convertToFlatShadedMesh(); // low-poly faceted look (Babylon primitives are smooth)
  helm.scaling.set(1.0, 1.1, 1.05);
  helm.parent = head;

  const visor = MeshBuilder.CreateBox('visor', { width: 0.28, height: 0.06, depth: 0.08 }, scene);
  visor.material = standardMat(scene, { color: 0x05070c, roughness: 0.2, metalness: 0.9 });
  visor.material.maxSimultaneousLights = 6;
  visor.position.set(0, 0.01, 0.18);
  visor.parent = head;

  // Glowing sapphire eye slit
  const eyes = MeshBuilder.CreateBox('eyes', { width: 0.22, height: 0.025, depth: 0.02 }, scene);
  eyes.material = standardMat(scene, { color: 0x93c5fd, unlit: true }); // was MeshBasicMaterial
  eyes.material.maxSimultaneousLights = 6;
  eyes.position.set(0, 0.035, 0.21);
  eyes.parent = head;

  // Flowing knight plume
  const crest = MeshBuilder.CreateBox('crest', { width: 0.06, height: 0.2, depth: 0.36 }, scene);
  crest.material = capeMat;
  crest.position.set(0, 0.25, -0.04);
  crest.rotation.x = 0.12; // was -0.12
  crest.parent = head;
  head.parent = root;

  /* ---- Curved Layered Pauldrons (Shoulders) ---- */
  const pauldronL = new TransformNode('pauldronL', scene);
  pauldronL.position.set(-0.42, 1.5, 0);
  const pMeshL = MeshBuilder.CreateSphere('pMeshL', { diameter: 0.38, segments: 10 }, scene);
  pMeshL.material = steel;
  pMeshL.convertToFlatShadedMesh();
  pMeshL.scaling.set(1.1, 0.85, 1.1);
  pMeshL.parent = pauldronL;
  const pTrimL = MeshBuilder.CreateCylinder('pTrimL', { diameterTop: 0.4, diameterBottom: 0.4, height: 0.04, tessellation: 10 }, scene);
  pTrimL.material = goldTrim;
  pTrimL.convertToFlatShadedMesh();
  pTrimL.rotation.z = Math.PI / 4; // Z rotations keep their sign
  pTrimL.parent = pauldronL;
  pauldronL.parent = root;

  const pauldronR = new TransformNode('pauldronR', scene);
  pauldronR.position.set(0.42, 1.5, 0);
  const pMeshR = MeshBuilder.CreateSphere('pMeshR', { diameter: 0.38, segments: 10 }, scene);
  pMeshR.material = steel;
  pMeshR.convertToFlatShadedMesh();
  pMeshR.scaling.set(1.1, 0.85, 1.1);
  pMeshR.parent = pauldronR;
  const pTrimR = MeshBuilder.CreateCylinder('pTrimR', { diameterTop: 0.4, diameterBottom: 0.4, height: 0.04, tessellation: 10 }, scene);
  pTrimR.material = goldTrim;
  pTrimR.convertToFlatShadedMesh();
  pTrimR.rotation.z = -Math.PI / 4;
  pTrimR.parent = pauldronR;
  pauldronR.parent = root;

  /* ---- Articulated Legs (Thigh -> Knee -> Shin/Boot) ---- */
  const mkLeg = (side) => {
    const hip = new TransformNode('hip' + (side < 0 ? 'L' : 'R'), scene);
    hip.position.set(side * 0.16, 0.94, 0);

    // Thigh
    const thigh = MeshBuilder.CreateBox('thigh' + (side < 0 ? 'L' : 'R'), { width: 0.22, height: 0.44, depth: 0.26 }, scene);
    thigh.material = steelDark;
    thigh.position.y = -0.22;
    thigh.parent = hip;

    // Knee joint & Shin/Boot
    const knee = new TransformNode('knee' + (side < 0 ? 'L' : 'R'), scene);
    knee.position.set(0, -0.42, 0);

    const shin = MeshBuilder.CreateBox('shin' + (side < 0 ? 'L' : 'R'), { width: 0.2, height: 0.46, depth: 0.24 }, scene);
    shin.material = steel;
    shin.position.y = -0.23;
    shin.parent = knee;

    const boot = MeshBuilder.CreateBox('boot' + (side < 0 ? 'L' : 'R'), { width: 0.23, height: 0.16, depth: 0.36 }, scene);
    boot.material = leather;
    boot.position.set(0, -0.44, 0.06);
    boot.parent = knee;

    knee.parent = hip;
    hip.parent = root;
    return { hip, knee };
  };
  const legL = mkLeg(-1);
  const legR = mkLeg(1);

  /* ---- Right Arm + Zweihänder Broadsword ---- */
  const armR = new TransformNode('armR', scene);
  armR.position.set(0.42, 1.48, 0);

  const upperArmR = MeshBuilder.CreateBox('upperArmR', { width: 0.18, height: 0.38, depth: 0.2 }, scene);
  upperArmR.material = steel;
  upperArmR.position.y = -0.19;
  upperArmR.parent = armR;

  // Forearm & Hand
  const forearmR = new TransformNode('forearmR', scene);
  forearmR.position.set(0, -0.38, 0);

  const lowerArmR = MeshBuilder.CreateBox('lowerArmR', { width: 0.17, height: 0.34, depth: 0.18 }, scene);
  lowerArmR.material = steelDark;
  lowerArmR.position.y = -0.17;
  lowerArmR.parent = forearmR;

  // Weapon Grip & Guard
  const hilt = new TransformNode('hilt', scene);
  hilt.position.set(0, -0.36, 0.05);

  const grip = MeshBuilder.CreateCylinder('grip', { diameterTop: 0.08, diameterBottom: 0.08, height: 0.26, tessellation: 6 }, scene);
  grip.material = leather;
  grip.convertToFlatShadedMesh();
  grip.position.y = 0.06;
  grip.parent = hilt;

  const pommel = MeshBuilder.CreateSphere('pommel', { diameter: 0.12, segments: 6 }, scene);
  pommel.material = goldTrim;
  pommel.convertToFlatShadedMesh();
  pommel.position.y = 0.2;
  pommel.parent = hilt;

  const crossguard = MeshBuilder.CreateBox('crossguard', { width: 0.44, height: 0.06, depth: 0.09 }, scene);
  crossguard.material = goldTrim;
  crossguard.position.y = -0.08;
  crossguard.parent = hilt;

  // Broadsword Runic Blade
  const blade = MeshBuilder.CreateBox('blade', { width: 0.12, height: 1.45, depth: 0.035 }, scene);
  blade.material = bladeMat;
  blade.position.y = -0.82;
  blade.parent = hilt;

  const tip = MeshBuilder.CreateCylinder('tip', { diameterTop: 0, diameterBottom: 0.17, height: 0.3, tessellation: 4 }, scene);
  tip.material = bladeMat;
  tip.convertToFlatShadedMesh();
  tip.position.y = -1.68;
  tip.rotation.y = -Math.PI / 4; // was +PI/4
  tip.parent = hilt;

  // Glowing blade fuller
  const fuller = MeshBuilder.CreateBox('fuller', { width: 0.03, height: 1.2, depth: 0.04 }, scene);
  fuller.material = standardMat(scene, { color: 0x93c5fd, unlit: true }); // was MeshBasicMaterial
  fuller.material.maxSimultaneousLights = 6;
  fuller.position.y = -0.8;
  fuller.parent = hilt;

  hilt.parent = forearmR;
  forearmR.parent = armR;
  armR.parent = root;

  /* ---- Left Arm + Royal Heater Shield ---- */
  const armL = new TransformNode('armL', scene);
  armL.position.set(-0.42, 1.48, 0);

  const upperArmL = MeshBuilder.CreateBox('upperArmL', { width: 0.18, height: 0.38, depth: 0.2 }, scene);
  upperArmL.material = steel;
  upperArmL.position.y = -0.19;
  upperArmL.parent = armL;

  const forearmL = new TransformNode('forearmL', scene);
  forearmL.position.set(0, -0.38, 0);

  const lowerArmL = MeshBuilder.CreateBox('lowerArmL', { width: 0.17, height: 0.34, depth: 0.18 }, scene);
  lowerArmL.material = steelDark;
  lowerArmL.position.y = -0.17;
  lowerArmL.parent = forearmL;

  // Ornate Heater Shield
  const shield = new TransformNode('shield', scene);
  shield.position.set(-0.14, -0.14, 0.14);

  const shieldBody = MeshBuilder.CreateBox('shieldBody', { width: 0.62, height: 0.95, depth: 0.07 }, scene);
  shieldBody.material = steelDark;
  shieldBody.parent = shield;

  const shieldRim = MeshBuilder.CreateBox('shieldRim', { width: 0.66, height: 0.99, depth: 0.05 }, scene);
  shieldRim.material = goldTrim;
  shieldRim.position.z = -0.01;
  shieldRim.parent = shield;

  const shieldBoss = MeshBuilder.CreateSphere('shieldBoss', { diameter: 0.24, segments: 8 }, scene);
  shieldBoss.material = steel;
  shieldBoss.convertToFlatShadedMesh();
  shieldBoss.position.set(0, 0.12, 0.05);
  shieldBoss.parent = shield;

  // Heraldic golden cross
  const crossV = MeshBuilder.CreateBox('crossV', { width: 0.08, height: 0.62, depth: 0.03 }, scene);
  crossV.material = goldTrim;
  crossV.position.set(0, 0.05, 0.05);
  crossV.parent = shield;

  const crossH = MeshBuilder.CreateBox('crossH', { width: 0.38, height: 0.08, depth: 0.03 }, scene);
  crossH.material = goldTrim;
  crossH.position.set(0, 0.12, 0.05);
  crossH.parent = shield;

  shield.rotation.y = 0.25; // was -0.25
  shield.parent = forearmL;
  forearmL.parent = armL;
  armL.parent = root;

  /* ---- Flowing Dual-Layer Royal Crimson Cape ---- */
  // PlaneGeometry(0.72, 1.15) + geo.translate(0, -0.55, 0): bake the
  // downward offset into the vertices so later rotations pivot at the
  // original (un-translated) origin, exactly like the Three geometry.
  const cape = MeshBuilder.CreatePlane('cape', { width: 0.72, height: 1.15 }, scene);
  cape.bakeTransformIntoVertices(Matrix.Translation(0, -0.55, 0));
  cape.material = capeMat;
  cape.position.set(0, 1.52, -0.24);
  cape.rotation.x = -0.08; // was +0.08
  cape.parent = root;

  return {
    root,
    parts: {
      torso,
      head,
      armR,
      forearmR,
      armL,
      forearmL,
      legL: legL.hip,
      leftLeg: legL.hip,
      kneeL: legL.knee,
      legR: legR.hip,
      rightLeg: legR.hip,
      kneeR: legR.knee,
      cape,
      swordArm: armR,
      shieldArm: armL,
      pauldronL,
      pauldronR,
      fuller,
    },
  };
}
