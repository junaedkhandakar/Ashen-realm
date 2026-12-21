/* ============================================================
   BossModel — THE HOLLOW SOVEREIGN (final boss).
   Procedural dark-fantasy colossus, exactly 3.6m tall:
   a colossal crowned figure in pitted black iron — massive
   armored torso, jagged crown of seven thorns, huge layered
   pauldrons, and a two-handed greatsword slung in its grip.
   Dark-red emissive cracks (0xef4444) split the armor and
   burn brighter in phase 2; four debris shards orbit slowly
   around the shoulders. Named pivots drive the telegraphed
   attacks (no bones needed).
   Babylon port: Group → TransformNode, MeshBuilder primitives
   (flat-shaded where the low-poly facets matter), kit materials.
   ============================================================ */

import {
  MeshBuilder,
  TransformNode,
} from '@babylonjs/core';
import { standardMat, unlitMat } from '../core/babylonKit.js';

/** @param {Scene} scene — Babylon scene (Babylon nodes need an explicit scene). */
export function createBossModel(scene) {
  const root = new TransformNode('boss_root', scene);

  /* ---- Materials: desaturated iron + ONE emissive accent ---- */
  const armor = standardMat(scene, {
    color: 0x1b1d24, metalness: 0.75, roughness: 0.5,
  });
  const armorDark = standardMat(scene, {
    color: 0x101218, metalness: 0.6, roughness: 0.6,
  });
  const trim = standardMat(scene, {
    color: 0x3a3f4c, metalness: 0.7, roughness: 0.45,
  });
  const graveCloth = standardMat(scene, {
    color: 0x241a1c, roughness: 0.95, doubleSided: true,
  });
  const bladeMat = standardMat(scene, {
    color: 0x565d6c, metalness: 0.9, roughness: 0.3,
  });
  const emberMat = standardMat(scene, {
    color: 0x160808,
    emissive: 0xef4444,   // dark-red cracks — phase 1
    emissiveI: 1.0,
    roughness: 0.5,
  });
  const eyeMat = unlitMat(scene, { color: 0xef7a6a });
  const visorMat = standardMat(scene, {
    color: 0x04050a, roughness: 0.3, metalness: 0.8,
  });
  // Babylon caps shader lights per material; scene has ~30 (§5)
  for (const m of [armor, armorDark, trim, graveCloth, bladeMat, emberMat, eyeMat, visorMat]) {
    m.maxSimultaneousLights = 6;
  }

  /* ---- Legs (pivot at the hip so the walk cycle swings) ---- */
  const mkLeg = (side) => {
    const hip = new TransformNode(side < 0 ? 'hip_l' : 'hip_r', scene);
    hip.position.set(side * 0.34, 1.72, 0);
    const thigh = MeshBuilder.CreateBox('thigh', { width: 0.42, height: 1.3, depth: 0.48 }, scene);
    thigh.material = armorDark;
    thigh.position.y = -0.7;
    thigh.parent = hip;
    const greave = MeshBuilder.CreateBox('greave', { width: 0.46, height: 0.7, depth: 0.52 }, scene);
    greave.material = armor;
    greave.position.y = -1.3;
    greave.parent = hip;
    const boot = MeshBuilder.CreateBox('boot', { width: 0.5, height: 0.22, depth: 0.66 }, scene);
    boot.material = armor;
    boot.position.set(0, -1.62, 0.08);
    boot.parent = hip;
    hip.parent = root;
    return hip;
  };
  const legL = mkLeg(-1);
  const legR = mkLeg(1);

  /* ---- Torso group: rotating this leans the whole upper body ---- */
  const torso = new TransformNode('torso', scene);
  torso.position.y = 1.72;
  torso.parent = root;

  // Massive chest + sunken belly plate
  const chest = MeshBuilder.CreateBox('chest', { width: 1.55, height: 1.15, depth: 0.95 }, scene);
  chest.material = armor;
  chest.position.y = 0.62;
  chest.parent = torso;
  const belly = MeshBuilder.CreateBox('belly', { width: 1.0, height: 0.75, depth: 0.78 }, scene);
  belly.material = armorDark;
  belly.position.y = -0.18;
  belly.parent = torso;

  // Dark-red emissive crack strips across the armor
  const crackDefs = [
    { w: 0.09, h: 0.8, x: -0.34, y: 0.72, z: 0.49, rz: 0.28 },
    { w: 0.07, h: 0.62, x: 0.4, y: 0.55, z: 0.49, rz: -0.36 },
    { w: 0.7, h: 0.07, x: 0.02, y: 0.98, z: 0.49, rz: 0.06 },
    { w: 0.06, h: 0.5, x: 0.0, y: -0.15, z: 0.4, rz: 0.5 },
    { w: 0.07, h: 0.55, x: -0.5, y: 0.4, z: 0.0, rz: 0.9 },   // side seam
    { w: 0.07, h: 0.55, x: 0.5, y: 0.4, z: 0.0, rz: -0.9 },   // side seam
  ];
  for (const c of crackDefs) {
    const crack = MeshBuilder.CreateBox('crack', { width: c.w, height: c.h, depth: 0.05 }, scene);
    crack.material = emberMat;
    crack.position.set(c.x, c.y, c.z);
    crack.rotation.z = c.rz; // z rotations keep their sign (§2)
    crack.parent = torso;
  }

  /* ---- Huge layered pauldrons ---- */
  for (const side of [-1, 1]) {
    const plate1 = MeshBuilder.CreateBox('pauldron_a', { width: 0.72, height: 0.5, depth: 0.86 }, scene);
    plate1.material = armor;
    plate1.position.set(side * 0.98, 1.18, 0);
    plate1.rotation.z = -side * 0.28;
    plate1.parent = torso;
    const plate2 = MeshBuilder.CreateBox('pauldron_b', { width: 0.6, height: 0.34, depth: 0.72 }, scene);
    plate2.material = armorDark;
    plate2.position.set(side * 1.12, 0.86, 0);
    plate2.rotation.z = -side * 0.42;
    plate2.parent = torso;
    // Upward pauldron spikes
    for (let s = 0; s < 2; s += 1) {
      const spike = MeshBuilder.CreateCylinder('pauldron_spike', {
        diameterTop: 0, diameterBottom: 0.18, height: 0.5, tessellation: 5,
      }, scene);
      spike.material = trim;
      spike.convertToFlatShadedMesh();
      spike.position.set(side * (0.86 + s * 0.28), 1.52 - s * 0.12, 0);
      spike.rotation.z = -side * (0.2 + s * 0.3);
      spike.parent = torso;
    }
  }

  /* ---- Great helm + jagged crown of thorns (7 cones ring) ---- */
  const head = new TransformNode('head', scene);
  head.position.y = 1.44;
  head.parent = torso;

  const helm = MeshBuilder.CreateCylinder('helm', {
    diameterTop: 0.68, diameterBottom: 0.8, height: 0.62, tessellation: 8,
  }, scene);
  helm.material = armor;
  helm.convertToFlatShadedMesh();
  helm.parent = head;
  const visor = MeshBuilder.CreateBox('visor', { width: 0.44, height: 0.08, depth: 0.1 }, scene);
  visor.material = visorMat;
  visor.position.set(0, 0.0, 0.35);
  visor.parent = head;
  // Burning eyes
  const eyeL = MeshBuilder.CreateSphere('eye_l', { diameter: 0.11, segments: 6 }, scene);
  eyeL.material = eyeMat;
  eyeL.convertToFlatShadedMesh();
  eyeL.position.set(-0.12, 0.02, 0.36);
  eyeL.parent = head;
  const eyeR = MeshBuilder.CreateSphere('eye_r', { diameter: 0.11, segments: 6 }, scene);
  eyeR.material = eyeMat;
  eyeR.convertToFlatShadedMesh();
  eyeR.position.set(0.12, 0.02, 0.36);
  eyeR.parent = head;
  // Jagged crown ring
  const crownCount = 7;
  for (let i = 0; i < crownCount; i += 1) {
    const a = (i / crownCount) * Math.PI * 2;
    const thorn = MeshBuilder.CreateCylinder('crown_thorn', {
      diameterTop: 0, diameterBottom: 0.14, height: 0.42 + (i % 2) * 0.16, tessellation: 4,
    }, scene);
    thorn.material = trim;
    thorn.convertToFlatShadedMesh();
    thorn.position.set(Math.cos(a) * 0.32, 0.42, Math.sin(a) * 0.32);
    thorn.rotation.x = -Math.sin(a) * 0.4; // x rotations negate (§2)
    thorn.rotation.z = -Math.cos(a) * 0.4; // z stays
    thorn.parent = head;
  }
  // Crack down the helm face
  const helmCrack = MeshBuilder.CreateBox('helm_crack', { width: 0.06, height: 0.4, depth: 0.05 }, scene);
  helmCrack.material = emberMat;
  helmCrack.position.set(0.16, 0.1, 0.33);
  helmCrack.rotation.z = -0.35;
  helmCrack.parent = head;

  /* ---- Right arm + two-handed greatsword ---- */
  const armR = new TransformNode('arm_r', scene);
  armR.position.set(0.98, 1.12, 0);
  armR.parent = torso;
  const upperR = MeshBuilder.CreateBox('upper_arm_r', { width: 0.34, height: 0.9, depth: 0.38 }, scene);
  upperR.material = armor;
  upperR.position.y = -0.45;
  upperR.parent = armR;
  const foreR = MeshBuilder.CreateBox('forearm_r', { width: 0.3, height: 0.7, depth: 0.34 }, scene);
  foreR.material = armorDark;
  foreR.position.y = -1.15;
  foreR.parent = armR;
  // Ember crack on the arm
  const armCrack = MeshBuilder.CreateBox('arm_crack', { width: 0.06, height: 0.6, depth: 0.06 }, scene);
  armCrack.material = emberMat;
  armCrack.position.set(0.18, -0.55, 0);
  armCrack.parent = armR;

  const hand = new TransformNode('hand_r', scene);
  hand.position.y = -1.55;
  hand.parent = armR;
  const grip = MeshBuilder.CreateCylinder('grip', {
    diameterTop: 0.12, diameterBottom: 0.12, height: 0.85, tessellation: 6,
  }, scene);
  grip.material = armorDark;
  grip.convertToFlatShadedMesh();
  grip.position.y = 0.28;
  grip.parent = hand;
  const pommel = MeshBuilder.CreateSphere('pommel', { diameter: 0.2, segments: 6 }, scene);
  pommel.material = trim;
  pommel.convertToFlatShadedMesh();
  pommel.position.y = 0.75;
  pommel.parent = hand;
  const guard = MeshBuilder.CreateBox('guard', { width: 0.8, height: 0.1, depth: 0.16 }, scene);
  guard.material = trim;
  guard.position.y = -0.16;
  guard.parent = hand;
  // The greatsword — a slab of a blade
  const blade = MeshBuilder.CreateBox('blade', { width: 0.26, height: 2.9, depth: 0.07 }, scene);
  blade.material = bladeMat;
  blade.position.y = -1.72;
  blade.parent = hand;
  const bladeTip = MeshBuilder.CreateCylinder('blade_tip', {
    diameterTop: 0, diameterBottom: 0.36, height: 0.5, tessellation: 4,
  }, scene);
  bladeTip.material = bladeMat;
  bladeTip.convertToFlatShadedMesh();
  bladeTip.position.y = -3.35;
  bladeTip.rotation.y = -Math.PI / 4; // y rotations negate (§2)
  bladeTip.parent = hand;
  // Ember rune down the blade fullers
  const rune = MeshBuilder.CreateBox('rune', { width: 0.07, height: 2.3, depth: 0.03 }, scene);
  rune.material = emberMat;
  rune.position.set(0, -1.72, 0.05);
  rune.parent = hand;
  const runeBack = rune.clone('rune_back');
  runeBack.position.z = -0.05;
  runeBack.parent = hand;
  armR.rotation.x = 0.15;  // was -0.15 (x rotations negate, §2)
  armR.rotation.z = -0.12; // z stays

  /* ---- Left arm (reaches to the grip — two-handed read) ---- */
  const armL = new TransformNode('arm_l', scene);
  armL.position.set(-0.98, 1.12, 0);
  armL.parent = torso;
  const upperL = MeshBuilder.CreateBox('upper_arm_l', { width: 0.34, height: 0.9, depth: 0.38 }, scene);
  upperL.material = armor;
  upperL.position.y = -0.45;
  upperL.parent = armL;
  const foreL = MeshBuilder.CreateBox('forearm_l', { width: 0.3, height: 0.7, depth: 0.34 }, scene);
  foreL.material = armorDark;
  foreL.position.y = -1.15;
  foreL.parent = armL;
  const gauntletL = MeshBuilder.CreateBox('gauntlet_l', { width: 0.28, height: 0.26, depth: 0.3 }, scene);
  gauntletL.material = trim;
  gauntletL.position.y = -1.6;
  gauntletL.parent = armL;
  armL.rotation.x = -0.2; // was 0.2 (x rotations negate, §2)
  armL.rotation.z = 0.35; // z stays

  /* ---- Tattered royal shroud ---- */
  // (Three: cone geometry translated -0.9 in Y, then mesh at y=0.1 → net y=-0.8)
  const shroud = MeshBuilder.CreateCylinder('shroud', {
    diameterTop: 0, diameterBottom: 2.1, height: 1.9, tessellation: 8,
  }, scene);
  shroud.material = graveCloth;
  shroud.convertToFlatShadedMesh();
  shroud.position.set(0, -0.8, -0.5);
  shroud.parent = torso;

  /* ---- 4 floating debris shards orbiting the shoulders ---- */
  const debris = new TransformNode('debris', scene);
  debris.position.y = 2.6;
  debris.parent = torso;
  const shards = [];
  for (let i = 0; i < 4; i += 1) {
    const shard = MeshBuilder.CreateBox('shard', { width: 0.16, height: 0.3, depth: 0.12 }, scene);
    shard.material = i % 2 ? armorDark : trim;
    shard.parent = debris;
    shards.push({
      mesh: shard,
      angle: (i / 4) * Math.PI * 2,
      radius: 1.35 + i * 0.12,
      bob: i * 1.7,
    });
  }

  return {
    root,
    parts: {
      torso, head, armR, armL, legL, legR, shroud, debris, eyeL, eyeR,
    },
    shards,
    emberMaterial: emberMat,
    eyeMaterial: eyeMat,
  };
}
