/* ============================================================
   CommitQuest — the core progression loop of THE LAST COMMIT.
   The Entities' power is anchored to six Orbs sunk into the
   land, each held by a corrupted champion in its own sealed
   arena. Slaying a champion reveals its Orb:

     1. Orb of Withering      (Malikor, SW Crypts)       -> +40 Max HP
     2. Orb of Cinders        (Valkyr, SE Megaliths)     -> Blade awakened with spectral flame
     3. Orb of Chains         (Cursed Executioner, NW)   -> +40 Max Stamina & Master Guard
     4. Orb of the Deep Grave (Grave Warden, NE)         -> +30 Max HP & Stamina
     5. Orb of Winter Steel   (Frostbound Colossus, W)   -> +35 Max Stamina
     6. Orb of Ashen Fire     (Infernal Herald, E)       -> +35 Max HP

   Claiming all 6 unanchors the Entities and opens the Sanctum
   Fog Gate — the Tarnished's path to THE HOLLOW SOVEREIGN.
   ============================================================ */

import {
  MeshBuilder,
  PointLight,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import { CONFIG } from '../config.js';
import { standardMat, unlitMat, hexToColor3, canvasTexture } from '../core/babylonKit.js';
import { Progress } from './Progress.js';

/** Guardian anchor (or a safe default) so orbs follow the world layout. */
function guardianPos(id, fallback) {
  const g = CONFIG.guardians.find((k) => k.id === id);
  return g ? { x: g.x, z: g.z } : fallback;
}

/** Tileable soft-mist canvas for the sanctum fog gate (procedural only). */
function createMistCanvas() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  // Soft blobs drawn 3×3-wrapped so the mist scrolls without seams.
  for (let i = 0; i < 16; i += 1) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const r = 26 + Math.random() * 52;
    const a = 0.10 + Math.random() * 0.16;
    for (const ox of [-256, 0, 256]) {
      for (const oy of [-256, 0, 256]) {
        const grad = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        grad.addColorStop(0, `rgba(255,255,255,${a})`);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }
  return c;
}

export class CommitQuest {
  constructor(scene, colliders, hooks = {}) {
    this.scene = scene;
    this.colliders = colliders;
    this.hooks = hooks; // { onCollect, onGateUnsealed }

    this.commits = [
      {
        id: 'genesis',
        guardian: 'malikor',
        name: 'Orb of Withering',
        perk: '+40 Max HP',
        pos: { ...guardianPos('malikor', { x: -84, z: 58 }), y: 1.1 },
        color: 0xffaa33,
        collected: false,
        guarded: true,
      },
      {
        id: 'refactor',
        guardian: 'valkyr',
        name: 'Orb of Cinders',
        perk: 'Blade awakened with spectral flame',
        pos: { ...guardianPos('valkyr', { x: 84, z: 58 }), y: 1.1 },
        color: 0x38bdf8,
        collected: false,
        guarded: true,
      },
      {
        id: 'merge',
        guardian: 'executioner',
        name: 'Orb of Chains',
        perk: '+40 Max Stamina & Master Guard',
        pos: { ...guardianPos('executioner', { x: -84, z: -62 }), y: 1.1 },
        color: 0x4ade80,
        collected: false,
        guarded: true,
      },
      {
        id: 'hotfix',
        guardian: 'warden',
        name: 'Orb of the Deep Grave',
        perk: '+30 Max HP & Stamina',
        pos: { ...guardianPos('warden', { x: 84, z: -62 }), y: 1.1 },
        color: 0xf472b6,
        collected: false,
        guarded: true,
      },
      {
        id: 'rebase',
        guardian: 'colossus',
        name: 'Orb of Winter Steel',
        perk: '+35 Max Stamina',
        pos: { ...guardianPos('colossus', { x: -176, z: -8 }), y: 1.1 },
        color: 0x93c5fd,
        collected: false,
        guarded: true,
      },
      {
        id: 'rollback',
        guardian: 'herald',
        name: 'Orb of Ashen Fire',
        perk: '+35 Max HP',
        pos: { ...guardianPos('herald', { x: 176, z: -8 }), y: 1.1 },
        color: 0xff7a45,
        collected: false,
        guarded: true,
      },
    ];

    this.relicMeshes = [];
    this._t = 0;
    this.unsealed = false;

    // Build the 3 glowing floating runic relics
    this.commits.forEach((c) => {
      const group = new TransformNode(`orb_${c.id}`, scene);
      group.position.set(c.pos.x, c.pos.y, c.pos.z);

      const mat = standardMat(scene, {
        name: `orb_${c.id}_mat`,
        color: 0x111624,
        emissive: c.color,
        emissiveI: 1.4,
        roughness: 0.3,
        metalness: 0.8,
      });
      mat.maxSimultaneousLights = 6;

      // Runic Octahedron crystal
      const crystal = MeshBuilder.CreatePolyhedron(`orbCrystal_${c.id}`, { type: 1, size: 0.55 }, scene);
      crystal.material = mat;
      crystal.convertToFlatShadedMesh(); // faceted rune look
      crystal.scaling.set(0.8, 1.3, 0.8);
      crystal.parent = group;

      // Orbital halo ring (torus already lies flat in XZ, like the flattened
      // Three ring; same 0.85..0.98 band via mid-diameter/thickness)
      const ring = MeshBuilder.CreateTorus(`orbHalo_${c.id}`, {
        diameter: 1.83, thickness: 0.13, tessellation: 24,
      }, scene);
      ring.material = unlitMat(scene, {
        name: `orbHalo_${c.id}_mat`,
        color: c.color,
        alpha: 0.75,
        doubleSided: true,
      });
      ring.parent = group;

      // Light (one per orb — fixed budget, unchanged)
      const light = new PointLight(`orbLight_${c.id}`, new Vector3(0, 0, 0), scene);
      light.diffuse = hexToColor3(c.color);
      light.intensity = 8;
      light.range = 14;
      light.position.y = 0.2;
      light.parent = group;

      // Pedestal (scene-level in the original too — stays visible even while
      // the orb itself is hidden)
      const pedestal = MeshBuilder.CreateCylinder('pedestal', {
        diameterTop: 1.4, diameterBottom: 1.8, height: 0.8, tessellation: 8,
      }, scene);
      pedestal.material = standardMat(scene, {
        name: `pedestal_${c.id}_mat`, color: 0x252a36, roughness: 0.9,
      });
      pedestal.material.maxSimultaneousLights = 6;
      pedestal.position.set(c.pos.x, 0.4, c.pos.z);
      colliders.push({ x: c.pos.x, z: c.pos.z, r: 0.9 });

      // Guarded orbs stay hidden until their guardian falls. setEnabled hides
      // the whole subtree (meshes check isEnabled() up the parent chain); the
      // light is toggled explicitly so Babylon re-syncs mesh light sources.
      group.setEnabled(!c.guarded);
      light.setEnabled(!c.guarded);
      this.relicMeshes.push({ group, crystal, ring, light, commit: c });
    });

    // Grand Gothic Ethereal Fog Gate (Archway sealing the final sanctum)
    const gateZ = CONFIG.boss.sanctumGateZ;
    this.fogGateMat = unlitMat(scene, {
      name: 'fogGate',
      color: 0xd8e4f8,
      alpha: 0.38,
      doubleSided: true,
    });
    this.fogGateMat.disableDepthWrite = true;
    // Slowly drifting mist — a tileable swirl canvas scrolled via UVs, so
    // the barrier reads as moving fog instead of a flat alpha sheet.
    this.fogGateMat.diffuseTexture = canvasTexture(createMistCanvas(), { alpha: true });
    this.fogGateMat.diffuseTexture.uScale = 1.7;
    this.fogGateMat.diffuseTexture.vScale = 1.4;
    this.fogGateMesh = MeshBuilder.CreatePlane('fogGate', { width: 16.0, height: 13.0 }, scene);
    this.fogGateMesh.material = this.fogGateMat;
    this.fogGateMesh.position.set(0, 6.5, gateZ);

    // Gate physical barrier collider
    this.gateCollider = { x: 0, z: gateZ, r: 8.5 };
    colliders.push(this.gateCollider);
  }

  get collectedCount() {
    return this.commits.filter((c) => c.collected).length;
  }

  /** Reveal the orb guarded by a fallen guardian, so the player can claim it. */
  revealGuarded(guardianId) {
    const c = this.commits.find((k) => k.guardian === guardianId && k.guarded);
    if (!c) return null;
    c.guarded = false;
    const rm = this.relicMeshes.find((r) => r.commit === c);
    if (rm) {
      rm.group.setEnabled(true);
      rm.light.setEnabled(true);
    }
    return c;
  }

  update(dt, player, vfx, audio) {
    this._t += dt;
    const t = this._t;

    // Animate floating relics (X/Y rotation terms negate vs Three; Z stays)
    this.relicMeshes.forEach((rm, i) => {
      if (rm.commit.collected || rm.commit.guarded) return;

      rm.group.position.y = rm.commit.pos.y + Math.sin(t * 2.2 + i * 1.5) * 0.18;
      rm.crystal.rotation.y -= dt * 1.4;
      rm.crystal.rotation.x = -(Math.sin(t + i) * 0.15);
      // Torus spins about its Y normal (the Three ring's z-spin was around
      // its own normal axis and invisible on the symmetric ring).
      rm.ring.rotation.y += dt * 0.9;
      rm.ring.rotation.x = -Math.sin(t * 1.8 + i) * 0.2; // flat anchor is 0 for a torus

      // Check player proximity collection
      const dx = player.position.x - rm.commit.pos.x;
      const dz = player.position.z - rm.commit.pos.z;
      const dist = Math.hypot(dx, dz);

      if (dist < 2.2) {
        rm.commit.collected = true;
        Progress.collectOrb(rm.commit.id);   // persist across reload
        rm.group.setEnabled(false); // was scene.remove(rm.group)
        rm.light.setEnabled(false);
        vfx?.spawnShieldSparks(player.position, true);
        audio?.commitPickup();

        // Apply commit upgrades to player
        if (rm.commit.id === 'genesis') {
          player.health = Math.min(140, player.health + 40);
        } else if (rm.commit.id === 'refactor') {
          player.hasFlameBlade = true;
        } else if (rm.commit.id === 'merge') {
          player.stamina = Math.min(140, player.stamina + 40);
          player.hasMasterGuard = true;
        } else if (rm.commit.id === 'hotfix') {
          player.health = Math.min(180, player.health + 30);
          player.stamina = Math.min(180, player.stamina + 30);
        } else if (rm.commit.id === 'rebase') {
          player.stamina = Math.min(215, player.stamina + 35);
        } else if (rm.commit.id === 'rollback') {
          player.health = Math.min(215, player.health + 35);
        }

        this.hooks.onCollect?.(rm.commit, this.collectedCount, this.commits.length);

        // Check if all orbs are recovered (dynamic — 6 with the expansion)
        if (this.collectedCount === this.commits.length && !this.unsealed) {
          this.unsealed = true;
          this.unsealGate(vfx, audio);
        }
      }
    });

    // Animate Fog Gate shimmering mist — wisps drift sideways and rise
    // (UV scroll on the tileable swirl) while the barrier breathes.
    if (this.fogGateMat.diffuseTexture) {
      this.fogGateMat.diffuseTexture.uOffset = (t * 0.018) % 1;
      this.fogGateMat.diffuseTexture.vOffset = (t * 0.011) % 1;
    }
    if (!this.unsealed) {
      this.fogGateMat.alpha = 0.32 + Math.sin(t * 2.5) * 0.08;
    }
  }

  unsealGate(vfx, audio) {
    // Remove collider
    const idx = this.colliders.indexOf(this.gateCollider);
    if (idx !== -1) this.colliders.splice(idx, 1);

    // Dissipate fog gate
    this.fogGateMesh.isVisible = false;
    vfx?.spawnShockwave(new Vector3(0, 0, CONFIG.boss.sanctumGateZ), 14, 1.2);
    this.hooks.onGateUnsealed?.();
  }

  /** Close the fog gate behind the player when boss fight starts */
  lockSanctumBehindPlayer() {
    this.fogGateMesh.isVisible = true;
    this.fogGateMat.diffuseColor = hexToColor3(0xb8cced);
    this.fogGateMat.alpha = 0.55;
    if (!this.colliders.includes(this.gateCollider)) {
      this.colliders.push(this.gateCollider);
    }
  }

  /** Re-derive every orb's state from the persistent save on load/respawn:
   *  collected orbs stay collected, orbs whose guardian is slain are revealed
   *  (so you can still claim a boss's orb after dying), the rest stay guarded.
   *  Replaces a full reset so a slain guardian's orb doesn't re-hide. */
  syncProgress() {
    let collected = 0;
    this.commits.forEach((c) => {
      const hasOrb = Progress.hasOrb(c.id);
      const guardianDown = c.guardian ? Progress.isDefeated(c.guardian) : false;
      c.collected = hasOrb;
      c.guarded = !hasOrb && !guardianDown;
      if (hasOrb) collected += 1;
    });
    this.relicMeshes.forEach((rm) => {
      rm.group.setEnabled(!rm.commit.guarded);
      rm.light.setEnabled(!rm.commit.guarded);
    });
    if (collected === this.commits.length) {
      this.unsealed = true;
      this.fogGateMesh.isVisible = false;
      const idx = this.colliders.indexOf(this.gateCollider);
      if (idx !== -1) this.colliders.splice(idx, 1);
    } else {
      this.unsealed = false;
      this.fogGateMesh.isVisible = true;
      if (!this.colliders.includes(this.gateCollider)) this.colliders.push(this.gateCollider);
    }
  }

  reset() {
    this.commits.forEach((c) => {
      c.collected = false;
      c.guarded = true;   // every orb goes back under its fallen-again guardian
    });
    this.relicMeshes.forEach((rm) => {
      // Guarded orbs go back into hiding until their guardian falls again.
      rm.group.setEnabled(!rm.commit.guarded);
      rm.light.setEnabled(!rm.commit.guarded);
    });
    this.unsealed = false;
    this.fogGateMesh.isVisible = true;
    this.fogGateMat.diffuseColor = hexToColor3(0xd8e4f8);
    this.fogGateMat.alpha = 0.38;
    if (!this.colliders.includes(this.gateCollider)) {
      this.colliders.push(this.gateCollider);
    }
  }

  dispose() {
    this.relicMeshes.forEach((rm) => {
      rm.group.dispose(false, true); // meshes + materials + textures
    });
    this.relicMeshes = [];
    this.fogGateMesh.dispose(false, true);
  }
}
